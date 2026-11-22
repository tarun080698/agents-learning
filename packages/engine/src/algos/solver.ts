import type { Activity, Base, DayItem, DayPlan, StayData } from "@trip/protocol";
import { AIRPORTS, LONG_STOP_MIN, MIN_WAYPOINTS, airportTransferMinutes, MODE_BUFFER, MODE_WORD, cleanWaypoints, costTier, describeStop, isFixedFormat, isOpenEnded, modeOf, type TravelMode } from "@trip/knowledge";
import type { Algos } from "../contracts";
import { WALK_MAX_KM, defaultTravelMinutes, haversineKm, type Point } from "./geo";
import { addDays, ceilTo, diffDays, fmtMin, MIN_PER_DAY, parseLocal, toMin, weekdayOf } from "./time";

/**
 * Itinerary solver. Three passes, all deterministic:
 *   1. Greedy assignment: anchors and pins first, then activities by priority, each to the day of its base where it
 *      adds the least travel (with a small penalty for already-full days).
 *   2. Local search: swap activities between days of the same base while total travel drops.
 *   3. Refill: one more greedy pass for anything the swaps made room for.
 * Every candidate day is checked by `sequenceDay`, a bounded depth-first search that orders the day's stops and
 * meals so that opening hours, best-time windows, travel legs and the day's start/end all hold.
 */

type Pace = "relaxed" | "moderate" | "packed";
type BestTime = Exclude<Activity["bestTime"], "any">;
type TravelFn = (a: Point, b: Point) => number;

/** Summed `activity.energy` a day may hold. */
export const PACE_ENERGY: Record<Pace, number> = { relaxed: 1.2, moderate: 1.8, packed: 2.5 };
/**
 * `energyBudgetByDay` overrides use the Composer's 0..1 scale, where 1 is a fully packed day whatever the trip's pace:
 * 0.35 is lighter than a relaxed day (0.88), 0.72 is a moderate day, 0.9 is nearly packed. Values above 1 are absolute.
 */
export const FULL_DAY_ENERGY = PACE_ENERGY.packed;
/** Day 0 keeps this share of the pace budget after a long flight (jet lag); a short hop costs little. */
export const ARRIVAL_DAY_ENERGY_FACTOR = 0.5;
export const SHORT_HOP_ARRIVAL_FACTOR = 0.85;
const LONG_FLIGHT_HOURS = 7;
/** However energetic the traveler, the day they land off a long flight is two stops and four hours of them at most. */
export const LONG_HAUL_ARRIVAL_CAP = { stops: 2, minutes: 240 } as const;
export const LIGHTER_ARRIVAL_CAP = { stops: 1, minutes: 180 } as const;
/** With children along, or at a relaxed pace, the day of arriving holds check-in, a meal nearby and one short, easy stop at most. */
export const GENTLE_ARRIVAL_CAP = { stops: 1, minutes: 60 } as const;
/** What counts as short and easy on that day: little effort, an hour at most, close to the stay. */
export const GENTLE_STOP = { energy: 0.35, minutes: 60, fromStayMin: 20 } as const;
/** The journey from which that rule applies (hours in the air or on the train); a short hop is an ordinary arrival. */
const GENTLE_FROM_HOURS = 4;
/** The most stops the planner itself puts on one day, by pace (what the traveler adds by name is never refused). */
export const PACE_MAX_STOPS: Record<Pace, number> = { relaxed: 4, moderate: 5, packed: 7 };
/** A traveler who keeps slow mornings does nothing optional within this long of landing. */
const SLOW_ARRIVAL_REST_MIN = 150;
/** A ride this long that runs through a meal hour has the meal on the way. */
const LONG_RIDE_MIN = 120;
/** A day the traveler asked to make lighter: three stops and five hours of them at most. */
export const LIGHT_DAY_CAP = { stops: 3, minutes: 300 } as const;

const hm = (h: number, m = 0): number => h * 60 + m;

/** Minute-of-day windows an activity must start in (at least half of it, capped at half the window, falls inside). */
export const BEST_TIME_WINDOWS: Record<BestTime, readonly [number, number]> = {
  sunrise: [hm(5, 30), hm(7, 30)],
  morning: [hm(8), hm(11, 30)],
  midday: [hm(11, 30), hm(14)],
  afternoon: [hm(14), hm(17)],
  sunset: [hm(17), hm(18, 30)],
  evening: [hm(18, 30), hm(21, 30)],
};

interface MealSpec { key: "lunch" | "dinner"; title: string; windowStart: number; windowEnd: number; durationMin: number }
/**
 * Meal placeholders sit entirely inside their window. The windows are how people actually eat on a trip: lunch any
 * time from noon and finished by 14:30, dinner from 18:30 and finished by 21:00. A narrow window throws out good
 * mornings (a two-and-a-half-hour sight that ends at 12:40 is fine; lunch is simply at 12:45).
 */
export const MEALS: readonly MealSpec[] = [
  { key: "lunch", title: "Lunch", windowStart: hm(12), windowEnd: hm(14, 30), durationMin: 60 },
  { key: "dinner", title: "Dinner", windowStart: hm(18, 30), windowEnd: hm(21), durationMin: 60 },
];
/** Getting from the last stop to a table. */
const MEAL_BUFFER_MIN = 15;
/** After a morning landing, lunch can run this late on the arrival day. */
const ARRIVAL_LUNCH_END = hm(17, 15);
/** After a lunch that started this late, dinner waits (three hours from when lunch began). */
const LATE_LUNCH_FROM = hm(15);
/** Hotels usually give rooms from mid-afternoon and want them back before noon. */
const USUAL_CHECK_IN = hm(14);

export const SOLVER = {
  assumedArrival: hm(10),
  arrivalBufferMin: 60, // immigration + bags
  airportTransferMin: 45, // airport <-> stay when the airport is not in the table and nothing was measured
  assumedDeparture: hm(18),
  airportCheckInMin: 135, // at the airport this long before a short flight; the transfer comes on top
  longHaulCheckInMin: 180, // and this long before a long-haul one
  dayEnd: hm(21, 30),
  earliestLeave: hm(7), // leaving the stay on an ordinary morning
  earliestStart: hm(8), // first non-sunrise stop
  sunriseLeave: hm(4, 30),
  baseChangeStart: hm(8, 30), // check out after breakfast, then move to the next base
  stepMin: 5,
  /** Search budget per day ordering; keeps worst-case days bounded and the result reproducible. */
  nodeLimit: 6000,
  /** Minutes of "virtual travel" a completely full day costs when choosing between days. */
  loadPenaltyMin: 40,
} as const;

const EPS = 1e-9;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/* ------------------------------------------------------------------ */
/* Day contexts                                                         */
/* ------------------------------------------------------------------ */

interface Home extends Point { name: string; placeId: string | null }
interface DayCtx {
  index: number;
  date: string;
  weekday: number;
  base: Base;
  home: Home;
  /** Fixed items before / after the flexible part of the day. */
  before: DayItem[];
  after: DayItem[];
  /** Earliest minute the traveller is free to leave `home`. */
  leave: number;
  /** Ordinary morning: sunrise activities may leave earlier than `leave`. */
  flexibleMorning: boolean;
  /** Earliest start of a stop that is not a sunrise outing. */
  earliestStart: number;
  /** Latest minute a stop or meal may end. */
  end: number;
  last: boolean;
  meals: MealSpec[];
  energyBudget: number;
  /** A fixed breakfast (the morning of the flight home) that comes before anything else that day. */
  breakfast: DayItem | null;
  /** The traveler set this day's load themselves (fuller or lighter): it is not rebalanced. */
  setByTraveler: boolean;
  /** A lightened day: nothing the planner chose itself ends after this minute. */
  quietBy: number | null;
  /** The day of landing after a long flight: the most stops and minutes of sightseeing it may hold (asked-for stops count, and are never refused). */
  cap: { stops: number; minutes: number } | null;
  /** The most stops the planner chooses for this day at this pace. */
  maxStops: number;
  /** The day of arriving for a family or a relaxed traveler: only a short, easy stop near the stay. */
  easyOnly: boolean;
}

function item(partial: Pick<DayItem, "id" | "type" | "title" | "start" | "end"> & Partial<DayItem>): DayItem {
  return { activityId: null, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null, ...partial };
}

function homeOf(base: Base, stays: StayData[]): Home {
  const stay = stays.find((s) => s.baseId === base.id);
  return stay
    ? { lat: stay.lat, lng: stay.lng, name: stay.name, placeId: stay.placeId }
    : { lat: base.lat, lng: base.lng, name: base.name, placeId: null };
}

/** The contract's arguments, plus the size of the party (for per-seat transfer costs) when the caller knows it. */
type SolveArgs = Parameters<Algos["solveDays"]>[0] & {
  /** The most stops a day may hold, set when the traveler asked for that day to be lighter. */
  maxStopsByDay?: Record<number, number>;
  partySize?: number;
  /** First stop of an ordinary day, minutes from midnight (slow mornings start later). Default 08:00. */
  dayStartMin?: number;
  /** When people sit down to eat where the trip is (Madrid dines at 20:30, a family with children at 18:30). */
  lunchStartMin?: number;
  dinnerStartMin?: number;
  /** "Earlier nights": nothing the planner chose itself ends after this minute, on any day. */
  quietByMin?: number;
  /** How a leg too long to walk is made in each base (transit where there is a network, a car otherwise), for the label between stops. */
  rideModeByBase?: Record<string, "transit" | "ride" | "bike">;
  /** The station, coach stop or pier the journey arrives at and leaves from: its name, the real minutes to the stay, and how far it is. */
  terminals?: { in?: Terminal | null; out?: Terminal | null };
  /** Nothing is chosen for getting there and a flight may not be assumed: the first and last day name no airport. */
  wayOpen?: boolean;
  /** Children along, or a relaxed pace: the day of arriving after a real journey is kept to one short, easy stop. */
  gentleArrival?: boolean;
  /** Stops that exist on one date only (a concert, a parade): placed on their day or left out, never moved. */
  fixedDays?: string[];
  /** Minutes the route's own notes give for the ride between two bases, keyed "fromBaseId>toBaseId". */
  hopMinutes?: Record<string, number>;
};
export interface Terminal { name: string; transferMin: number; confirmed: boolean; km: number | null }

/** Where a leg by train, coach or ferry arrives or leaves from, in words: the station it names, else the town's own. */
function terminalName(station: string | null | undefined, mode: TravelMode, town: string): string {
  const named = (station ?? "").trim();
  if (named) return named;
  return mode === "train" ? `${town} station` : mode === "coach" ? `${town} coach station` : mode === "ferry" ? `${town} ferry terminal` : town;
}
/** Minutes between a station in town and the stay: stations are central, so it is the ride across the middle of the base. */
function stationTransfer(base: Point, home: Point, tm: TravelFn): number {
  const located = (p: Point): boolean => !(p.lat === 0 && p.lng === 0);
  return located(base) && located(home) ? Math.max(10, Math.min(40, tm(base, home) + 10)) : 20;
}

/** Road minutes between an airport and a stay: the measured value when given, else from the distance, else a flat default. */
export function transferMinutes(measured: number | null | undefined, airportCode: string, stay: Point): number {
  // A measured drive is kerb to kerb in clear traffic: add the walk out, the wait for a car or train and ordinary traffic.
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) return Math.max(15, Math.min(360, Math.ceil((measured * 1.2 + 10) / 5) * 5));
  const airport = AIRPORTS[airportCode.trim().toUpperCase()];
  if (airport && !(stay.lat === 0 && stay.lng === 0)) return Math.min(360, airportTransferMinutes(airport, stay));
  return SOLVER.airportTransferMin;
}

/**
 * What a transfer roughly costs the party, so the budget is not silent about getting around. Short hops are priced
 * as a taxi (per car), long ones as a train or coach seat each; rates follow the destination's cost level.
 */
function legCost(km: number, args: SolveArgs): number | null {
  if (!Number.isFinite(km) || km <= 0) return null;
  const tier = costTier(AIRPORTS[args.route.entryAirport.trim().toUpperCase()]?.country ?? null);
  const road = km * 1.3;
  if (road <= 70) {
    const [flag, perKm] = tier === "high" ? [4, 1.9] : tier === "medium" ? [3, 1.1] : [1, 0.55];
    return Math.round(flag + road * perKm);
  }
  const perKm = tier === "high" ? 0.35 : tier === "medium" ? 0.18 : 0.08;
  return Math.round(road * perKm * Math.max(1, args.partySize ?? 1));
}
/**
 * An airport ride. Where taxis are cheap, or the party fills a car, it is priced as a taxi; one or two travelers in a
 * dearer country are priced on the airport train or bus, with the taxi fare alongside so they can choose.
 */
function airportRide(airportCode: string, stay: Point, args: SolveArgs): { cost: number; how: string } | null {
  const airport = AIRPORTS[airportCode.trim().toUpperCase()];
  if (!airport || (stay.lat === 0 && stay.lng === 0)) return null;
  const km = haversineKm(airport, stay);
  const taxi = legCost(km, args);
  if (taxi === null) return null;
  const tier = costTier(airport.country);
  const party = Math.max(1, args.partySize ?? 1);
  if (km * 1.3 > 70) return { cost: taxi, how: "priced on the train or coach, a seat each" };
  if (tier === "low" || party >= 3) return { cost: taxi, how: "priced as a taxi" };
  const seat = tier === "high" ? 5 + km * 1.3 * 0.2 : 3 + km * 1.3 * 0.1;
  const transit = Math.round(seat * party);
  return transit < taxi ? { cost: transit, how: `priced on the airport train or bus; a taxi is about $${taxi}` } : { cost: taxi, how: "priced as a taxi" };
}
/** Countries with a high-speed rail network that joins their main cities. */
const FAST_RAIL = new Set(["JP", "FR", "ES", "IT", "DE", "CN", "KR", "TW"]);

/**
 * Getting from one base to the next, door to door, by what a traveler would take: a high-speed train between 150 and
 * 800 km where the country has them (200 km/h over 1.35 times the straight line), a train or coach at 80 km/h
 * otherwise, and a flight beyond 800 km (400 km where there is no fast rail): flight time plus two and a half hours.
 * The fare is per kilometre by the country's cost level, for the whole party.
 */
export function intercity(km: number, country: string | null, people = 1): { mode: "fast train" | "train or coach" | "flight"; minutes: number; cost: number } {
  const tier = costTier(country);
  const fast = FAST_RAIL.has((country ?? "").toUpperCase());
  const round5 = (m: number): number => Math.round(m / 5) * 5;
  if (km > (fast ? 800 : 400)) {
    const each = (tier === "high" ? 60 : tier === "medium" ? 45 : 30) + km * (tier === "high" ? 0.1 : tier === "medium" ? 0.08 : 0.06);
    return { mode: "flight", minutes: round5((km / 750) * 60 + 150), cost: Math.round(each * people) };
  }
  if (fast && km >= 150) {
    const each = km * (tier === "high" ? 0.26 : tier === "medium" ? 0.16 : 0.1);
    return { mode: "fast train", minutes: round5(((km * 1.35) / 200) * 60), cost: Math.round(each * people) };
  }
  const each = km * 1.3 * (tier === "high" ? 0.2 : tier === "medium" ? 0.1 : 0.04);
  return { mode: "train or coach", minutes: round5(((km * 1.3) / 80) * 60 + 20), cost: Math.round(each * people) };
}

/**
 * What you do at a stop, specifically: the curator's own description when it says something (what to see or try, how
 * long, a tip), else its blurb when that does, else a line built from what kind of place it is. Never blank.
 */
export function whatYouDo(a: { name: string; blurb: string; durationMin: number; indoor?: boolean; description?: string | null; needsBooking?: boolean }): string {
  return describeStop({ name: a.name, description: a.description ?? null, blurb: a.blurb, durationMin: a.durationMin, needsBooking: a.needsBooking });
}

/** Both ends of a ride between two bases: stay to station, the wait, station to stay. */
const DOOR_TO_DOOR_MIN = 30;
/** Checking out and collecting bags, and the slack kept before it. */
const CHECK_OUT_MIN = 15;
/** After a long flight, the time kept free once the traveler reaches the stay. */
const ARRIVAL_REST_MIN = 150;
const BREAKFAST_MIN = 45;
/** A day the traveler asked to lighten winds down by this hour (their own additions excepted). */
const QUIET_BY = hm(21);
/** The least time a visit to one of these takes, entry queue included, whatever a listing says. */
const MIN_VISIT: [RegExp, number][] = [
  [/vatican museums?|sistine/i, 180], [/colosseum|colosseo/i, 120], [/louvre/i, 180], [/versailles/i, 240], [/uffizi/i, 150], [/prado/i, 150],
  [/british museum/i, 150], [/alhambra/i, 180], [/acropolis/i, 120], [/sagrada fam[ií]lia/i, 105], [/angkor wat/i, 180], [/forbidden city/i, 180],
  [/metropolitan museum|\bthe met\b/i, 180], [/art institute of chicago/i, 150], [/rijksmuseum/i, 150], [/hermitage/i, 180], [/pompeii/i, 180],
];
export const minVisit = (name: string): number => MIN_VISIT.find(([re]) => re.test(name))?.[1] ?? 0;
const aheadText = (min: number): string => (min >= 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}` : `${Math.max(0, min)} min`);
/** Dinner is over by 23:00, and may be taken up to 75 minutes before the local habit when an evening show needs the later hour. */
const LAST_TABLE_ENDS = hm(23);
const EARLY_DINNER_MIN = 75;
/** On the day of the flight home, an early dinner must start at least this long after lunch ended to be worth having. */
const EARLY_DINNER_GAP_MIN = 120;
/** A ride this long is kept whole after a meal. */
const FULL_RIDE_MIN = 30;
/** A stop this far from where the traveler is (as the crow flies) is a ride, not a walk or a short hop. */
const FAR_RIDE_KM = 8;
/** Kinds of place that keep opening days: when none are known, the plan says to check. */
const HAS_HOURS = /\b(museum|museo|mus[eé]e|palace|pal[aá]cio|palazzo|gallery|galleria|castle|castelo|cathedral|basilica|tower|fort|zoo|aquarium|safari|theat(re|er)|observatory|monastery|mosteiro)\b/i;
/**
 * The ride to a stop out of town. Where cars are cheap it is a car; elsewhere the cheaper of a train or bus seat for
 * each traveler and a taxi, as a traveler would choose. Null when the stop is near enough not to count.
 */
function dayRide(km: number, args: SolveArgs): { cost: number; how: "car" | "train or bus" } | null {
  if (!Number.isFinite(km) || km < FAR_RIDE_KM) return null;
  const taxi = legCost(km, args);
  if (taxi === null) return null;
  const tier = costTier(AIRPORTS[args.route.entryAirport.trim().toUpperCase()]?.country ?? null);
  const road = km * 1.3;
  if (road > 70) return { cost: taxi, how: "train or bus" };
  if (tier === "low") return { cost: taxi, how: "car" };
  const seat = tier === "high" ? 5 + road * 0.2 : 3 + road * 0.1;
  const transit = Math.round(seat * Math.max(1, args.partySize ?? 1));
  return transit < taxi ? { cost: transit, how: "train or bus" } : { cost: taxi, how: "car" };
}
function rideCost(airportCode: string, stay: Point, args: SolveArgs): number | null {
  return airportRide(airportCode, stay, args)?.cost ?? null;
}

function buildDays(args: SolveArgs, tm: TravelFn): DayCtx[] {
  const bases = args.route.bases;
  const lastBase = bases[bases.length - 1];
  if (!lastBase) return [];
  const baseByDay: Base[] = [];
  for (const b of bases) for (let n = 0; n < Math.max(0, b.nights); n++) baseByDay.push(b);
  baseByDay.push(lastBase); // departure day
  const count = baseByDay.length;
  const paceBudget = PACE_ENERGY[args.pace];
  const out: DayCtx[] = [];
  let lateArrival = false;
  let landingAt: number | null = null;
  const flown = args.flights?.outbound.durationHours ?? null;
  const landed = parseLocal(args.flights?.outbound.arriveLocal ?? null);
  // An overnight flight that lands at dawn is a tired day however short the flight was.
  const redEye = landed !== null && landed.min !== null && landed.min < hm(9) && (flown ?? 0) >= 4.5;
  const shortHop = flown !== null && flown < LONG_FLIGHT_HOURS && !redEye;
  const dayStart = Math.max(hm(7), Math.min(hm(11), args.dayStartMin ?? SOLVER.earliestStart));
  const dinnerStart = Math.max(hm(17, 30), Math.min(hm(21), args.dinnerStartMin ?? hm(18, 30)));
  const lunchStart = Math.max(hm(11, 30), Math.min(hm(14), args.lunchStartMin ?? hm(12)));
  // Where dinner is late the evening is long: a sunset at 20:00 and a table at 21:30 is an ordinary night in Lisbon.
  const lateTable = dinnerStart >= hm(19);
  const dayEnd = Math.max(SOLVER.dayEnd, dinnerStart + (lateTable ? 180 : 150));
  const mealSpecs: MealSpec[] = MEALS.map((m) => (m.key === "lunch" ? { ...m, windowStart: lunchStart, windowEnd: lunchStart + 150 } : { ...m, windowStart: dinnerStart, windowEnd: Math.min(dinnerStart + (lateTable ? 180 : 150), dayEnd + (lateTable ? 0 : 30), LAST_TABLE_ENDS) }));

  for (let i = 0; i < count; i++) {
    const base = baseByDay[i] ?? lastBase;
    const prevBase = i > 0 ? baseByDay[i - 1] ?? base : base;
    const date = addDays(args.startDate, i);
    const home = homeOf(base, args.stays);
    const before: DayItem[] = [];
    const after: DayItem[] = [];
    let mealOnTheWay = false;
    let leave: number = Math.max(SOLVER.earliestLeave, dayStart - (dayStart >= hm(10) ? 30 : 60));
    let flexibleMorning = true;
    let end: number = dayEnd;
    if (i === 1 && lateArrival) {
      // In bed after midnight: no early start the next morning.
      leave = hm(10);
      flexibleMorning = false;
    }

    if (i === 0) {
      const arr = parseLocal(args.flights?.outbound.arriveLocal ?? null);
      const landedEarlier = arr !== null && diffDays(args.startDate, arr.date) < 0; // slept there already: a normal morning
      if (!landedEarlier) {
        // A landing just after midnight belongs to the first night: day 0 is all travel and the next morning starts late.
        const overnight = arr !== null && arr.min !== null && diffDays(args.startDate, arr.date) === 1;
        const at = overnight ? MIN_PER_DAY + (arr.min ?? 0) : arr?.min ?? SOLVER.assumedArrival;
        // How the traveler gets here decides the first hour: a flight has immigration, bags and the ride from the airport;
        // a train or coach arrives at a station in town; a car arrives at the door.
        const open = !args.flights && !!args.wayOpen;
        const inMode = open ? "drive" : modeOf(args.flights?.outbound);
        const byAir = inMode === "flight";
        const term = byAir || inMode === "drive" ? null : args.terminals?.in ?? null;
        landingAt = at;
        const cleared = Math.min(MIN_PER_DAY - 1, at + (byAir ? SOLVER.arrivalBufferMin : MODE_BUFFER[inMode].after));
        const airport = args.flights?.outbound.to ?? args.route.entryAirport;
        const station = term?.name ?? terminalName(args.flights?.outbound.toStation, inMode, base.name);
        const transfer = byAir ? transferMinutes(args.airportTransferMin?.arrival, airport, home) : open ? 30 : inMode === "drive" ? 15 : term ? term.transferMin : stationTransfer(base, home, tm);
        const fromStation = term && !term.confirmed ? `Transfer time from ${station} not confirmed: ${transfer} min is allowed here, so check how far it is from your stay before you book.`
          : transfer <= 20 ? `About ${transfer} min from ${station}, on foot or a short ride.` : `About ${transfer} min from ${station} by taxi or a pre-booked car.`;
        const atStay = Math.min(MIN_PER_DAY - 1, cleared + transfer);
        const early = atStay < USUAL_CHECK_IN ? " Rooms are usually ready from mid-afternoon: leave your bags at the stay and head out." : "";
        before.push(item({
          id: "d0-arrival", type: "arrival", title: byAir ? `Arrive at ${airport}` : open ? `Arrive in ${base.name}` : inMode === "drive" ? `Arrive in ${base.name} by car` : `Arrive at ${station}`, start: fmtMin(at), end: fmtMin(cleared),
          note: open ? "How you get here is not chosen yet: planned around a late-morning arrival. Choose it and this day adjusts." : arr?.min == null ? (byAir ? "Arrival time not confirmed: planned around a late-morning landing. Set your flight and this day adjusts." : `Arrival time not confirmed: planned around a late-morning arrival. Set your ${MODE_WORD[inMode]} and this day adjusts.`) : null,
        }));
        before.push(item({
          id: "d0-transfer", type: "transfer", title: open ? `Transfer to ${home.name}` : inMode === "drive" ? `Park and check in at ${home.name}` : `Transfer to ${home.name}`, start: fmtMin(cleared), end: fmtMin(atStay),
          lat: home.lat, lng: home.lng, placeId: home.placeId,
          note: byAir ? `About ${transfer} min from the airport, door to door${airportRide(airport, home, args) ? ` (${airportRide(airport, home, args)?.how})` : ""}.${early}`
            : open ? `The ride depends on how you arrive: ${transfer} min is allowed here.${early}` : inMode === "drive" ? `Ask the stay where to leave the car before you arrive.${early}` : `${fromStation}${early}`,
          cost: byAir ? rideCost(airport, home, args) : inMode === "drive" ? null : legCost(term?.km ?? Math.max(1, haversineKm(base, home)), args),
        }));
        // Off a dawn landing nobody sightsees at seven: breakfast and the bags come first.
        leave = redEye ? Math.max(atStay, hm(9, 30)) : atStay;
        flexibleMorning = false;
        lateArrival = atStay >= hm(23);
      }
    } else if (prevBase.id !== base.id) {
      const from = homeOf(prevBase, args.stays);
      const start = Math.max(SOLVER.baseChangeStart, dayStart + 30);
      // Between towns the local-road estimate is meaningless: it is a fast train where the country has them, a slower
      // train or coach elsewhere, and a flight when it is far.
      const km = haversineKm(from, home);
      const hop = km <= 60 ? null : intercity(km, AIRPORTS[args.route.entryAirport.trim().toUpperCase()]?.country ?? null, Math.max(1, args.partySize ?? 1));
      // When the route's own notes say how long this ride is, the plan agrees with them: that ride plus both ends.
      const stated = args.hopMinutes?.[`${prevBase.id}>${base.id}`];
      const said = typeof stated === "number" && Number.isFinite(stated) && stated > 0 ? Math.round(stated) : null;
      const minutes = said !== null ? Math.max(hop ? hop.minutes : tm(from, home), Math.ceil((said + DOOR_TO_DOOR_MIN) / 5) * 5) : hop ? hop.minutes : tm(from, home);
      const ride = said !== null ? ` (the ride itself is about ${aheadText(said)})` : "";
      const how = !hop && said === null ? "" : hop?.mode === "flight" ? ` This is a flight (book it separately): about ${aheadText(minutes)} door to door.` : ` By ${hop?.mode === "fast train" ? "fast train" : "train or coach"}: about ${aheadText(minutes)} door to door${ride}.`;
      const arrive = Math.min(MIN_PER_DAY - 1, start + minutes);
      before.push(item({
        id: `d${i}-transfer`, type: "transfer", title: `Transfer to ${base.name}`, start: fmtMin(start), end: fmtMin(arrive),
        lat: home.lat, lng: home.lng, placeId: home.placeId, note: `${from.name} to ${home.name}.${how} Check out after breakfast and drop your bags at the next stay.`,
        cost: hop ? hop.cost : legCost(haversineKm(from, home), args),
      }));
      // A ride that runs right through lunch has lunch on the way: it is on the plan, not left to chance.
      if (minutes >= LONG_RIDE_MIN && start <= hm(12) && arrive > hm(14, 30)) {
        const at = Math.max(start + 20, lunchStart);
        before.push(item({ id: `d${i}-lunch-on-the-way`, type: "meal", title: "Lunch on the way", start: fmtMin(at), end: fmtMin(Math.min(arrive, at + 40)), note: "Eaten on the journey: buy something at the station before you board, or eat on board." }));
        mealOnTheWay = true;
      }
      leave = arrive;
      flexibleMorning = false;
    }

    const last = i === count - 1;
    let noStops = false;
    let breakfast: DayItem | null = null;
    if (last) {
      const dep = parseLocal(args.flights?.inbound.departLocal ?? null);
      let depAbs: number = dep?.min ?? SOLVER.assumedDeparture;
      if (dep !== null && dep.min !== null && diffDays(date, dep.date) === 1) depAbs += MIN_PER_DAY; // leaves after midnight
      const airport = args.flights?.inbound.from ?? args.route.exitAirport;
      // The way home sets how early the day ends: two to three hours at an airport, twenty to thirty minutes at a
      // station, none at all for a car at the door.
      const outOpen = !args.flights && !!args.wayOpen;
      const outMode = outOpen ? "drive" : modeOf(args.flights?.inbound);
      const outAir = outMode === "flight";
      const outTerm = outAir || outMode === "drive" ? null : args.terminals?.out ?? null;
      const outStation = outTerm?.name ?? terminalName(args.flights?.inbound.fromStation, outMode, base.name);
      const outWord = MODE_WORD[outMode];
      const transfer = outAir ? transferMinutes(args.airportTransferMin?.departure, airport, home) : outMode === "drive" ? 0 : outTerm ? outTerm.transferMin : stationTransfer(base, home, tm);
      // Leave the stay early enough to get there and still be well ahead of the departure.
      const flownHome = args.flights?.inbound.durationHours ?? null;
      const checkIn = !outAir ? MODE_BUFFER[outMode].before : flownHome !== null && flownHome >= LONG_FLIGHT_HOURS ? SOLVER.longHaulCheckInMin : SOLVER.airportCheckInMin;
      const cutoff = Math.floor((depAbs - checkIn - transfer) / SOLVER.stepMin) * SOLVER.stepMin;
      // Nothing ends later than a quarter of an hour before checking out, and checking out takes a quarter of an hour.
      end = Math.min(dayEnd, cutoff - 2 * CHECK_OUT_MIN);
      noStops = cutoff < hm(11, 30);
      const fixedEnd = before.length > 0 ? leave : 0;
      const start = Math.max(Math.min(cutoff, MIN_PER_DAY - 1), fixedEnd, 0);
      const bags = start >= hm(17)
        ? ` A late ${outAir ? "flight" : "departure"}: ask the stay for a late check-out or a day room, or have them hold your bags (a luggage locker near your last stop works too), and be back for them by then.`
        : start > hm(12) ? " Check out in the morning and have the stay hold your bags (or use a luggage locker near your last stop); be back for them by then." : "";
      const rideOut = outAir ? airportRide(airport, home, args) : null;
      const rideHow = rideOut ? `, ${rideOut.how}` : "";
      const clamp = (m: number): number => Math.max(0, Math.min(MIN_PER_DAY - 1, m));
      const atAirport = clamp(start + transfer);
      const Word = outAir ? "Flight" : outMode === "drive" ? "You set off" : `${outWord[0]?.toUpperCase()}${outWord.slice(1)}`;
      const leaves = outMode === "drive" ? "at" : "leaves at";
      const flies = outOpen ? "How you travel home is not chosen yet: planned around an early-evening departure." : dep?.min == null ? `Departure time not confirmed: planned around an early-evening ${outAir ? "flight" : "departure"}.` : `${depAbs >= MIN_PER_DAY ? `${Word} ${leaves} ${fmtMin(depAbs - MIN_PER_DAY)} the next day` : `${Word} ${leaves} ${fmtMin(depAbs)}`}.`;
      // The morning of a flight still has a meal with a name: breakfast before checking out when the day allows no
      // lunch, or at the airport when the ride leaves before anywhere is open.
      const outFrom = Math.max(start - CHECK_OUT_MIN, fixedEnd, 0);
      const lunchFits = end >= hm(12, 30);
      let airportMealEnd = atAirport;
      if (!lunchFits && before.length === 0) {
        const bfStart = Math.min(hm(8), outFrom - CHECK_OUT_MIN - BREAKFAST_MIN);
        if (bfStart >= hm(6, 30)) {
          breakfast = item({ id: `d${i}-breakfast`, type: "meal", title: "Breakfast", start: fmtMin(bfStart), end: fmtMin(bfStart + BREAKFAST_MIN), lat: home.lat, lng: home.lng, note: "At the stay or a cafe next door, before you check out." });
        } else if (outAir && depAbs - atAirport >= 90) {
          const at = clamp(atAirport + 30);
          airportMealEnd = clamp(at + 30);
          after.push(item({ id: `d${i}-airport-meal`, type: "meal", title: at < hm(10, 30) ? "Breakfast at the airport" : "A meal at the airport", start: fmtMin(at), end: fmtMin(airportMealEnd), note: "After bag drop and security: the ride left too early to eat before it." }));
        }
      }
      const airportMeal = after.pop();
      after.push(item({
        id: `d${i}-checkout`, type: "transfer", title: "Check out and collect your bags", start: fmtMin(outFrom), end: fmtMin(start), lat: home.lat, lng: home.lng, placeId: home.placeId,
        note: bags.trim() || "Settle the bill and have everything by the door.",
      }));
      if (outAir) after.push(item({
        id: `d${i}-to-airport`, type: "transfer", title: `Transfer to ${airport} airport`, start: fmtMin(start), end: fmtMin(atAirport), travelMinFromPrev: null,
        note: `About ${transfer} min door to door${rideHow}. You are at the airport ${aheadText(depAbs - (start + transfer))} before the flight.`,
        cost: rideCost(airport, home, args),
      }));
      // (The id stays "to-airport" whatever the terminal is: it is the ride to where the journey home starts.)
      else if (outMode !== "drive") after.push(item({
        id: `d${i}-to-airport`, type: "transfer", title: `Go to ${outStation}`, start: fmtMin(start), end: fmtMin(atAirport), travelMinFromPrev: null,
        note: outTerm && !outTerm.confirmed ? `Transfer time to ${outStation} not confirmed: ${transfer} min is allowed here, so check how far it is from your stay. You are there ${aheadText(depAbs - (start + transfer))} before the ${outWord} leaves.` : `About ${transfer} min door to door${transfer > 20 ? " by taxi or a pre-booked car" : ""}. You are there ${aheadText(depAbs - (start + transfer))} before the ${outWord} leaves.`,
        cost: legCost(outTerm?.km ?? Math.max(1, haversineKm(base, home)), args),
      }));
      // A long ride to the airport or station that runs through lunch (or dinner) has that meal on the way; a wait of
      // an hour and a half or more at the terminal over a meal hour has it there. Neither is left to chance.
      if (!airportMeal && !lunchFits) {
        const rideMin = atAirport - start;
        for (const [word, from, to] of [["Lunch", lunchStart, lunchStart + 150], ["Dinner", dinnerStart, dinnerStart + 150]] as const) {
          if (after.some((x) => x.type === "meal")) break;
          if (word === "Dinner" && end >= hm(17)) continue; // an early dinner before leaving is planned below
          if (rideMin >= LONG_RIDE_MIN && start <= from + 30 && atAirport >= from + 90) {
            const at = Math.max(start + 20, from);
            after.push(item({ id: `d${i}-${word.toLowerCase()}-on-the-way`, type: "meal", title: `${word} on the way`, start: fmtMin(at), end: fmtMin(Math.min(atAirport, at + 40)), note: `Eaten on the journey: buy something before you set off, or stop on the way. The ride takes about ${aheadText(rideMin)}.` }));
          } else if (outMode !== "drive" && atAirport >= from - 45 && atAirport <= to - 30 && depAbs - atAirport >= 100) {
            const at = clamp(Math.max(atAirport + (outAir ? 30 : 5), from - 30));
            airportMealEnd = clamp(at + 40);
            after.push(item({ id: `d${i}-airport-meal`, type: "meal", title: `${word} at the ${outAir ? "airport" : "station"}`, start: fmtMin(at), end: fmtMin(airportMealEnd), note: outAir ? "After bag drop and security: the ride left before lunch could be had in town." : "Before you board: the ride left before lunch could be had in town." }));
          }
        }
      }
      if (airportMeal) after.push(airportMeal);
      after.push(item({
        id: `d${i}-departure`, type: "departure", title: outAir ? `Depart from ${airport}` : outOpen ? `Leave ${base.name}` : outMode === "drive" ? `Leave ${base.name} by car` : `Depart from ${outStation}`, start: fmtMin(airportMealEnd), end: fmtMin(Math.max(airportMealEnd, Math.min(depAbs, MIN_PER_DAY - 1))),
        note: outAir ? `Bag drop and security, then the gate. ${flies}` : outMode === "drive" ? `Load the car and go. ${flies}` : `Find your ${outMode === "train" ? "platform" : outMode === "ferry" ? "gate" : "bay"} and board. ${flies}`,
      }));
    }

    // Landing around midday still deserves a lunch once the bags are down.
    let specs = before.length > 0 ? mealSpecs.map((m) => (m.key === "lunch" ? { ...m, windowEnd: Math.max(m.windowEnd, Math.min(ARRIVAL_LUNCH_END, ceilTo(leave + MEAL_BUFFER_MIN, SOLVER.stepMin) + m.durationMin)) } : m)) : mealSpecs;
    if (mealOnTheWay) specs = specs.filter((m) => m.key !== "lunch");
    if (before.length > 0) {
      const lunch = specs.find((m) => m.key === "lunch");
      const lunchAt = lunch ? ceilTo(Math.max(leave + MEAL_BUFFER_MIN, lunch.windowStart), SOLVER.stepMin) : 0;
      if (lunch && lunchAt >= LATE_LUNCH_FROM && lunchAt + lunch.durationMin <= lunch.windowEnd) {
        specs = specs.map((m) => (m.key === "dinner" ? { ...m, windowStart: Math.max(m.windowStart, lunchAt + 180), windowEnd: Math.max(m.windowEnd, lunchAt + 180 + m.durationMin + 30) } : m));
      }
    }
    // An afternoon flight home: lunch moves earlier (from 11:30) so it is eaten before leaving for the airport, not skipped.
    if (last && end >= hm(12, 30) && end < lunchStart + 60) specs = specs.map((m) => (m.key === "lunch" ? { ...m, windowStart: Math.max(hm(11, 30), Math.min(m.windowStart, end - 75)) } : m));
    // An evening flight home: dinner moves earlier so it is eaten before leaving for the airport, not skipped.
    if (last && end >= hm(17) && end < dinnerStart + 60) specs = specs.map((m) => (m.key === "dinner" ? { ...m, windowStart: Math.max(hm(16, 30), end - 75) } : m));
    const settle = before.length > 0 ? MEAL_BUFFER_MIN : 0; // bags down after a transfer, exactly as the sequencer allows for
    const meals = specs.filter((m) => {
      const start = ceilTo(Math.max(leave + settle, m.windowStart), SOLVER.stepMin);
      return start + m.durationMin <= Math.min(m.windowEnd, end);
    });

    const override = args.energyBudgetByDay?.[i];
    const energyBudget = typeof override === "number" && Number.isFinite(override)
      ? (override <= 1 ? FULL_DAY_ENERGY * Math.max(0, override) : override) // 0..1 = share of a fully packed day; above 1 = absolute
      : noStops ? 0 : i === 0 ? paceBudget * (shortHop ? SHORT_HOP_ARRIVAL_FACTOR : ARRIVAL_DAY_ENERGY_FACTOR) : paceBudget;

    // A traveler who asked for that day to be fuller has set its load themselves. One who asked for a lighter day gets
    // a limit too: "lighter" means fewer hours on their feet, which an energy figure alone does not guarantee (a three-hour
    // beach and a two-hour ride are both "easy").
    const asked = typeof override === "number" && Number.isFinite(override) ? override : null;
    const landedLong = i === 0 && flown !== null && flown >= LONG_FLIGHT_HOURS;
    // Asked to lighten the landing day itself, which is already held to two stops: it goes down to one, three hours at most.
    const cap = landedLong && asked !== null && asked <= 0.5 ? LIGHTER_ARRIVAL_CAP
      : landedLong && !(asked !== null && asked >= 0.75) ? LONG_HAUL_ARRIVAL_CAP
      : asked !== null && asked <= 0.5 ? LIGHT_DAY_CAP : null;
    // Off an overnight flight the morning is for the bags, a shower and some sleep: the first sight comes after lunch.
    // A traveler who keeps slow mornings does nothing optional within two and a half hours of landing either.
    const slowStart = i === 0 && before.length > 0 && dayStart >= hm(10) && landingAt !== null ? landingAt + SLOW_ARRIVAL_REST_MIN : 0;
    const firstStop = Math.max(i === 0 && redEye && before.length > 0 ? Math.max(dayStart, lunchStart + 60) : dayStart, slowStart);
    // A refine that lightened this day set how many stops it may hold (one fewer than it had).
    const most = args.maxStopsByDay?.[i];
    const limit = typeof most === "number" && Number.isFinite(most) ? { stops: Math.max(0, Math.min(most, cap?.stops ?? most)), minutes: cap?.minutes ?? LIGHT_DAY_CAP.minutes } : cap;
    const lightened = typeof most === "number" || (asked !== null && asked <= 0.5);
    const bfEnd = breakfast ? toMin(breakfast.end) + 15 : 0;
    // The day of landing. After eight hours or more in the air nothing is timed within two and a half hours of reaching
    // the stay, and nothing the planner chose runs past 21:00. Reaching the stay after 16:00 leaves the evening for
    // checking in and dinner, with at most one short stop close by.
    const landed = i === 0 && before.length > 0 && args.flights != null;
    const longFlight = landed && flown !== null && flown >= 8;
    const settleBy = longFlight ? leave + ARRIVAL_REST_MIN : 0;
    const eveningArrival = landed && leave >= hm(16);
    // With children along or at a relaxed pace, the day of arriving after a real journey is check-in, a meal nearby
    // and one short, easy stop at most (what the traveler added by name is still never refused).
    const journey = flown ?? (args.flights ? null : 0);
    const gentle = i === 0 && before.length > 0 && !!args.gentleArrival && (journey === null || journey >= GENTLE_FROM_HOURS) && !(asked !== null && asked >= 0.75);
    const gentleLimit = gentle ? { stops: Math.min(GENTLE_ARRIVAL_CAP.stops, limit?.stops ?? GENTLE_ARRIVAL_CAP.stops), minutes: Math.min(GENTLE_ARRIVAL_CAP.minutes, limit?.minutes ?? GENTLE_ARRIVAL_CAP.minutes) } : limit;
    const arrivalLimit = eveningArrival ? { stops: Math.min(1, gentleLimit?.stops ?? 1), minutes: Math.min(45, gentleLimit?.minutes ?? 45) } : gentleLimit;
    const kids = !!args.gentleArrival && args.pace !== "packed";
    const maxStops = asked !== null && asked >= 0.75 ? PACE_MAX_STOPS.packed : Math.max(3, PACE_MAX_STOPS[args.pace] - (kids && args.pace === "moderate" ? 1 : 0));
    out.push({ index: i, maxStops, easyOnly: gentle, date, weekday: weekdayOf(date), base, home, before, after, leave, flexibleMorning, earliestStart: Math.max(firstStop, bfEnd, settleBy), end, last, meals, energyBudget, cap: arrivalLimit, breakfast, quietBy: typeof args.quietByMin === "number" ? Math.min(args.quietByMin, lightened || longFlight ? QUIET_BY : args.quietByMin) : lightened || longFlight ? QUIET_BY : null, setByTraveler: asked !== null || typeof most === "number" });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* One day: order stops and meals                                       */
/* ------------------------------------------------------------------ */

type SeqNode =
  | { kind: "act"; id: string; act: Activity; relaxed: boolean; late: boolean }
  | { kind: "meal"; id: string; meal: MealSpec };
interface Placed { node: SeqNode; start: number; end: number; travel: number | null }
interface SeqResult { placed: Placed[]; travel: number; finish: number }

function openWindow(a: Activity): { open: number; close: number } | null {
  if (!a.openHours) return null;
  const open = toMin(a.openHours.open);
  let close = toMin(a.openHours.close);
  if (close <= open) close += MIN_PER_DAY; // "18:00"-"02:00", or "00:00" meaning midnight
  return { open, close };
}

/** A meal that starts within this many minutes of the last stop is eaten next to it; later than that, there was time to travel first. */
export const EAT_NEARBY_WITHIN_MIN = 30;

/**
 * A meal has no place of its own yet, so the solver fixes where it will be by a rule the Food Scout follows too:
 * straight after a stop it is eaten by that stop (the whole journey to the next stop comes after the meal); when
 * there was a gap before it, the traveler used the gap to move on and eats near the next stop. `gapBefore` is the
 * free time between leaving `loc` and sitting down (0 when no meal has been placed since the last stop).
 */
function slotFor(day: DayCtx, node: SeqNode, t: number, loc: Point, nothingPlaced: boolean, tm: TravelFn, gapBefore = 0, mealMin = 0, afterAct = false): { start: number; end: number; travel: number | null } | null {
  if (node.kind === "meal") {
    const m = node.meal;
    // Straight after a stop the table is nearby; after a stop far out of town it is on the way back, so allow for the ride.
    // Lunch out of town is eaten out there (40 min at most to find it); dinner waits for the whole ride back to the stay.
    const buffer = afterAct ? Math.min(m.key === "dinner" ? 75 : 40, Math.max(MEAL_BUFFER_MIN, tm(loc, day.home) - 5)) : 0;
    const start = ceilTo(Math.max(t + buffer, m.windowStart), SOLVER.stepMin);
    // (On the day of the flight home a meal eaten out by the last stop still leaves the ride back to the stay.)
    const back = day.last && afterAct ? Math.max(0, tm(loc, day.home) - MEAL_BUFFER_MIN) : 0;
    return start + m.durationMin <= Math.min(m.windowEnd, day.end - back) ? { start, end: start + m.durationMin, travel: null } : null;
  }
  const a = node.act;
  const travel = tm(loc, a);
  const strictWindow = a.bestTime !== "any" && !node.relaxed;
  let earliest: number;
  if (nothingPlaced && day.flexibleMorning && strictWindow && a.bestTime === "sunrise") earliest = SOLVER.sunriseLeave + travel;
  else {
    // After a meal eaten by the last stop the whole journey is still ahead; after one eaten further on, only what the gap did not cover.
    // (A ride of half an hour or more is never eaten into by the meal: the table is near the last stop or the stay,
    // and the whole ride is still ahead. The ride is then a line of its own with all its minutes.)
    const remaining = mealMin === 0 || travel >= FULL_RIDE_MIN ? travel : gapBefore <= EAT_NEARBY_WITHIN_MIN ? travel : Math.max(Math.min(travel, MEAL_BUFFER_MIN), travel - gapBefore);
    earliest = Math.max(t + remaining, day.earliestStart);
  }
  const hours = openWindow(a);
  // A night market or a late show the traveler added by name is not cut off at the usual end of the day: it may run
  // as late as it is open (never past 23:30). Everything the planner chose itself still ends by the day's end.
  // (An evening event with no published hours, a beach party or a silent disco, is treated the same way.)
  const lateBy = hours !== null ? Math.min(hours.close, hm(23, 30)) : a.bestTime === "evening" ? hm(23, 30) : null;
  const quiet = node.late && !day.last && lateBy !== null ? Math.max(day.end, lateBy) : node.late ? day.end : Math.min(day.end, day.quietBy ?? day.end);
  // On the day of the flight home the bags are at the stay: a stop ends early enough to get back to them.
  const lastEnd = day.last ? quiet - tm(a, day.home) : quiet;
  let latest = lastEnd - a.durationMin;
  if (strictWindow && a.bestTime !== "any") {
    const [ws, we] = BEST_TIME_WINDOWS[a.bestTime];
    const windowLatest = we - Math.min(a.durationMin, we - ws) / 2;
    // Opening hours are facts and the time-of-day window is a preference: a "morning" museum that opens at 11:00
    // is simply visited once it is open.
    const clash = hours !== null && (ceilTo(Math.max(ws, hours.open), SOLVER.stepMin) > Math.min(windowLatest, hours.close - a.durationMin));
    if (!clash) {
      earliest = Math.max(earliest, ws);
      latest = Math.min(latest, windowLatest);
    }
  }
  if (hours) {
    earliest = Math.max(earliest, hours.open);
    latest = Math.min(latest, hours.close - a.durationMin);
  }
  const start = ceilTo(earliest, SOLVER.stepMin);
  return start <= latest ? { start, end: start + a.durationMin, travel } : null;
}

/** Best feasible order for one day (least travel, then earliest finish), or null when the set cannot fit. */
function sequenceDay(day: DayCtx, acts: Activity[], relaxed: ReadonlySet<string>, tm: TravelFn, late: ReadonlySet<string> = new Set()): SeqResult | null {
  const nodes: SeqNode[] = [...acts].sort((a, b) => cmp(a.id, b.id)).map((act) => ({ kind: "act", id: act.id, act, relaxed: relaxed.has(act.id), late: late.has(act.id) }));
  for (const meal of day.meals) nodes.push({ kind: "meal", id: meal.key, meal });
  const n = nodes.length;
  const used: boolean[] = new Array<boolean>(n).fill(false);
  const stack: Placed[] = [];
  let best: SeqResult | null = null;
  let visits = 0;

  const dfs = (t: number, loc: Point, travelSum: number, lastActEnd: number | null, gapBefore = 0, mealMin = 0, afterAct = false): void => {
    if (++visits > SOLVER.nodeLimit) return;
    if (stack.length === n) {
      const back = lastActEnd !== null ? tm(loc, day.home) : 0;
      // Departure day: the traveller must be back at the stay for the bags before the airport cut-off.
      if (day.last && lastActEnd !== null && lastActEnd + back > day.end) return;
      const total = travelSum + (day.last ? 0 : back);
      if (best === null || total < best.travel || (total === best.travel && t < best.finish)) best = { placed: stack.slice(), travel: total, finish: t };
      return;
    }
    if (best !== null && travelSum > best.travel) return;
    const options: { i: number; node: SeqNode; start: number; end: number; travel: number | null }[] = [];
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const node = nodes[i];
      if (!node) continue;
      const slot = slotFor(day, node, t, loc, stack.length === 0, tm, gapBefore, mealMin, afterAct);
      if (!slot) return; // time only moves forward: a stop that cannot go next can never go later
      options.push({ i, node, ...slot });
    }
    options.sort((a, b) => a.start - b.start || cmp(a.node.id, b.node.id));
    for (const o of options) {
      used[o.i] = true;
      stack.push({ node: o.node, start: o.start, end: o.end, travel: o.travel });
      if (o.node.kind === "act") dfs(o.end, o.node.act, travelSum + (o.travel ?? 0), o.end, 0, 0, true);
      else dfs(o.end, loc, travelSum, lastActEnd, mealMin === 0 ? o.start - t : gapBefore, mealMin + (o.end - o.start), false);
      stack.pop();
      used[o.i] = false;
    }
  };
  // After a transfer the first thing is not instant either: bags down, then out.
  dfs(day.leave, day.home, 0, null, 0, 0, day.before.length > 0);
  return best;
}

/** Times of day that are the point of the activity (not a preference). */
const INTRINSIC_TIMES: ReadonlySet<Activity["bestTime"]> = new Set<Activity["bestTime"]>(["sunrise", "sunset", "evening"]);

/** Names that are themselves a meal: a food tour, a dinner cruise, a tasting menu. */
const MEAL_INCLUDED = /\b(food tour|street[- ]food tour|tasting tour|dinner cruise|lunch cruise|dinner show|tasting menu|afternoon tea|supper club|breakfast|brunch|lunch|dinner)\b/i;
const IS_A_MEAL = /\b(breakfast|brunch|lunch|dinner)\b/i;
/**
 * A stop feeds the traveler only when its own words say so: "cook a lunch of local dishes", "lunch is included",
 * "ends with dinner". A cooking class or a market tour whose description does not mention eating is not a meal, and
 * neither is a beach or a square whose description happens to mention the cafes beside it.
 */
const MEAL_SAID = /\b(cook(ing|s)?|prepar(e|es|ing)|mak(e|es|ing))\b[^.;]{0,40}\b(breakfast|brunch|lunch|dinner|meal|feast)\b|\b(eat(ing|s)?|sit(ting)? down to|shar(e|es|ing))\s+(what|the (dishes|meal|food)|a meal|lunch|dinner)\b[^.;]{0,30}\b(you|together)\b|\b(includes?|including|ends? with|finish(es)? with|followed by)\s+(a |an |the |your )?([a-z-]+ ){0,3}(breakfast|brunch|lunch|dinner|meal|feast)\b|\b(breakfast|brunch|lunch|dinner|meal)\s+(is |are )?(included|provided|served)\b/i;
/** The kinds of stop that can be a meal at all: something run for you, not a beach or a square that happens to have cafes. */
const RUN_FOR_YOU = /\b(class|school|workshop|lesson|tour|cruise|show|tasting|experience|excursion|safari|trek|farm visit|homestay)\b/i;
export const includesMeal = (a: Pick<Activity, "name" | "blurb"> & { description?: string | null }): boolean => MEAL_INCLUDED.test(a.name) || (RUN_FOR_YOU.test(a.name) && MEAL_SAID.test(`${a.blurb}. ${a.description ?? ""}`));
/** What kind of thing the meal is part of, for "Lunch is part of the class". */
const partOf = (name: string): string => (/\bclass|school|workshop|lesson\b/i.test(name) ? "the class" : /\bcruise\b/i.test(name) ? "the cruise" : /\bshow\b/i.test(name) ? "the show" : /\btour\b/i.test(name) ? "the tour" : "this stop");

/* ------------------------------------------------------------------ */
/* Solve                                                                */
/* ------------------------------------------------------------------ */

export interface SolveOptions {
  /** Pass 2 (swap activities between days of the same base to cut travel). On by default; off is for diagnostics and tests. */
  localSearch?: boolean;
}

export const solveDays: Algos["solveDays"] = (args) => solveDaysWith(args, {});

export function solveDaysWith(given: SolveArgs, options: SolveOptions): { days: DayPlan[]; unusedActivityIds: string[] } {
  // A beach, a park or a neighbourhood with nothing named inside it is not given more than two and a half hours:
  // a longer stop has to say what fills it.
  // (A class, a tour or a show runs as long as it runs, and the great museums keep the time a visit really takes.)
  const held = (a: Activity): Activity => (a.durationMin > LONG_STOP_MIN && (isOpenEnded(a.name) || !isFixedFormat(a.name)) && minVisit(a.name) <= LONG_STOP_MIN && cleanWaypoints(a.waypoints, a.name).length < MIN_WAYPOINTS ? { ...a, durationMin: LONG_STOP_MIN } : a);
  const args: SolveArgs = { ...given, activities: given.activities.map((a) => held(minVisit(a.name) > a.durationMin ? { ...a, durationMin: minVisit(a.name) } : a)) };
  const travelCache = new Map<string, number>();
  const rawTravel = args.travelMinutes ?? defaultTravelMinutes;
  const tm: TravelFn = (a, b) => {
    const key = `${a.lat},${a.lng}|${b.lat},${b.lng}`;
    const hit = travelCache.get(key);
    if (hit !== undefined) return hit;
    const v = rawTravel({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng });
    const minutes = Number.isFinite(v) ? Math.max(0, Math.ceil(v)) : 0;
    travelCache.set(key, minutes);
    return minutes;
  };

  const days = buildDays(args, tm);
  const dropped = new Set(args.drop ?? []);
  const byId = new Map<string, Activity>();
  for (const a of args.activities) if (!byId.has(a.id)) byId.set(a.id, a);
  const order = [...byId.keys()];
  if (days.length === 0) return { days: [], unusedActivityIds: order };

  const baseIds = new Set(args.route.bases.map((b) => b.id));
  const baseOf = (a: Activity): string => {
    if (baseIds.has(a.baseId)) return a.baseId;
    let nearest = args.route.bases[0];
    for (const b of args.route.bases) if (nearest && haversineKm(a, b) < haversineKm(a, nearest)) nearest = b;
    return nearest?.id ?? a.baseId;
  };
  // A pre-dawn start does not belong on the day of the flight home (or the day the traveler lands).
  // One pre-dawn start a trip is a memory; a second is a chore.
  let sunrises = 0;
  const openOn = (a: Activity, d: DayCtx): boolean => (a.openDays === null || a.openDays.includes(d.weekday)) && !(a.bestTime === "sunrise" && (d.last || !d.flexibleMorning || (!wanted.has(a.id) && (d.earliestStart >= hm(9) || sunrises >= 1))));
  // A stop far from the stay costs the day more than its own effort: the ride out and back is part of it. This keeps a
  // day trip from sharing its day with sights at the other end of town.
  // (Two sights in the same far place share the ride: only the first of them carries it.)
  const load = (a: Activity, d: DayCtx): number =>
    a.energy + ((assigned[d.index] ?? []).some((x) => x.id !== a.id && tm(a, x) <= 20) ? 0 : Math.max(0, Math.min(0.4, (tm(d.home, a) - 45) / 150)));
  // An outing far from the stay owns its part of the map for the day: it is not paired with a sight a long ride away from it.
  const FAR_MIN = 45;
  const clashes = (a: Activity, d: DayCtx): boolean => (assigned[d.index] ?? []).some((x) => tm(a, x) >= FAR_MIN && (tm(d.home, a) >= FAR_MIN || tm(d.home, x) >= FAR_MIN));

  // What the traveler asked for by name (accepted finds and pins). A dawn outing is not planned for someone whose days
  // start at nine, unless they asked for that one themselves.
  const wanted = new Set<string>([...(args.pin ?? []).map((p) => p.activityId), ...args.anchors.map((p) => p.activityId)]);
  // Fixed days: pins first, anchors override. `drop` wins over both.
  const fixed = new Map<string, { dayIndex: number; type: "anchor" | "activity" }>();
  const validDay = (i: number): boolean => Number.isInteger(i) && i >= 0 && i < days.length;
  for (const p of args.pin ?? []) if (byId.has(p.activityId) && !dropped.has(p.activityId) && validDay(p.dayIndex)) fixed.set(p.activityId, { dayIndex: p.dayIndex, type: "activity" });
  for (const p of args.anchors) if (byId.has(p.activityId) && !dropped.has(p.activityId) && validDay(p.dayIndex)) fixed.set(p.activityId, { dayIndex: p.dayIndex, type: "anchor" });

  const onlyThatDay = new Set(args.fixedDays ?? []);
  /** Dated things whose date has no room for them: left off every day (and said so by the caller). */
  const unplaceable = new Set<string>();
  /** What the traveler asked for by name (accepted finds and pins): these may run late in the evening. */
  const askedFor: ReadonlySet<string> = new Set(fixed.keys());
  const assigned: Activity[][] = days.map(() => []);
  const energy: number[] = days.map(() => 0);
  const placedIds = new Set<string>();
  const relaxed = new Set<string>();
  const seqCache = new Map<string, SeqResult | null>();
  const seq = (d: DayCtx, acts: Activity[]): SeqResult | null => {
    const ids = acts.map((a) => (relaxed.has(a.id) ? `${a.id}~` : a.id)).sort(cmp);
    const key = `${d.index}|${ids.join("|")}`;
    const hit = seqCache.get(key);
    if (hit !== undefined) return hit;
    let r = sequenceDay(d, acts, relaxed, tm, askedFor);
    // An evening show at the hour the country dines: dinner comes first, a little earlier than the habit, rather than
    // after the show at eleven at night (or the show being left out).
    if (r === null && acts.some((a) => a.bestTime === "evening" || a.bestTime === "sunset") && d.meals.some((m) => m.key === "dinner")) {
      const early = { ...d, meals: d.meals.map((m) => (m.key === "dinner" ? { ...m, windowStart: Math.max(hm(17, 30), m.windowStart - EARLY_DINNER_MIN) } : m)) };
      r = sequenceDay(early, acts, relaxed, tm, askedFor);
    }
    // On the day of leaving, something that happens on that date only comes before the early dinner that was only
    // there to be eaten before the ride: the dinner gives way (it is eaten at the terminal or on the way), not the event.
    if (r === null && d.last && acts.some((a) => onlyThatDay.has(a.id)) && d.meals.some((m) => m.key === "dinner")) {
      r = sequenceDay({ ...d, meals: d.meals.filter((m) => m.key !== "dinner") }, acts, relaxed, tm, askedFor);
    }
    // A day with nothing on it that still cannot be sequenced has a meal that does not fit: the meal goes, not the day.
    for (let drop = d.meals.length - 1; r === null && acts.length === 0 && drop >= 0; drop--) {
      d.meals = d.meals.filter((_, i) => i !== drop);
      seqCache.clear();
      r = sequenceDay(d, acts, relaxed, tm, askedFor);
    }
    seqCache.set(key, r);
    return r;
  };
  const put = (a: Activity, d: DayCtx): void => {
    assigned[d.index]?.push(a);
    if (a.bestTime === "sunrise") sunrises += 1;
    energy[d.index] = (energy[d.index] ?? 0) + load(a, d);
    placedIds.add(a.id);
  };

  // What the planner chooses for a day is held to the day's limits: the most stops for the pace, the cap of a landing
  // or lightened day, and on a gentle arrival day only a short, easy stop near the stay. Asked-for stops do not count against a stop.
  const easy = (a: Activity, d: DayCtx): boolean => a.energy <= GENTLE_STOP.energy + EPS && a.durationMin <= GENTLE_STOP.minutes && tm(d.home, a) <= GENTLE_STOP.fromStayMin;
  const overCap = (d: DayCtx, acts: Activity[]): boolean =>
    acts.filter((x) => !fixed.has(x.id)).length > 0 && acts.length > d.maxStops
    || (d.cap !== null && (acts.length > d.cap.stops || acts.reduce((sum, x) => sum + x.durationMin, 0) > d.cap.minutes))
    || (d.easyOnly && acts.some((x) => !fixed.has(x.id) && !easy(x, d)));
  // 1a. Anchors and pins: the day is fixed and they are never refused for energy. Opening days and hours still hold;
  //     if the preferred time-of-day window cannot be met on that day, it is relaxed for this stop only.
  const fixedOrder = [...fixed.entries()].sort((x, y) => x[1].dayIndex - y[1].dayIndex || (x[1].type === y[1].type ? 0 : x[1].type === "anchor" ? -1 : 1) || cmp(x[0], y[0]));
  for (const [id, f] of fixedOrder) {
    const a = byId.get(id);
    const wanted = days[f.dayIndex];
    if (!a || !wanted) continue;
    const fits = (d: DayCtx): boolean => openOn(a, d) && seq(d, [...(assigned[d.index] ?? []), a]) !== null;
    if (fits(wanted)) { put(a, wanted); continue; }
    // "Morning" or "afternoon" is a preference: on the day the traveler asked for, it gives way.
    if (!INTRINSIC_TIMES.has(a.bestTime) && openOn(a, wanted)) {
      relaxed.add(a.id);
      if (seq(wanted, [...(assigned[wanted.index] ?? []), a])) { put(a, wanted); continue; }
      relaxed.delete(a.id);
    }
    // Something that happens on one date only is on that date or not on the plan: it is never moved to another day.
    if (onlyThatDay.has(id)) { fixed.delete(id); unplaceable.add(id); continue; }
    // Not possible on that day (closed, or its hour is taken by a flight): the nearest other day in the same base.
    // A show, a sunset or a sunrise only exists at its hour, so it is never moved to another time of day.
    const home = baseOf(a);
    const other = days.filter((d) => d.index !== wanted.index && d.base.id === home).sort((x, y) => Math.abs(x.index - wanted.index) - Math.abs(y.index - wanted.index) || x.index - y.index).find(fits);
    if (other) { fixed.set(id, { ...f, dayIndex: other.index }); put(a, other); }
  }

  // 1b / 3. Everything else by priority.
  const greedy = (): void => {
    const pool = [...byId.values()]
      .filter((a) => !dropped.has(a.id) && !placedIds.has(a.id) && !fixed.has(a.id) && !unplaceable.has(a.id))
      .sort((a, b) => b.priority - a.priority || cmp(a.id, b.id));
    for (const a of pool) {
      const home = baseOf(a);
      let pick: { d: DayCtx; score: number } | null = null;
      for (const d of days) {
        if (d.base.id !== home || !openOn(a, d) || d.energyBudget <= 0 || clashes(a, d)) continue;
        const used = energy[d.index] ?? 0;
        if (used + load(a, d) > d.energyBudget + EPS || overCap(d, [...(assigned[d.index] ?? []), a])) continue;
        const current = assigned[d.index] ?? [];
        const withA = seq(d, [...current, a]);
        if (!withA) continue;
        const added = withA.travel - (seq(d, current)?.travel ?? 0);
        const score = added + SOLVER.loadPenaltyMin * ((used + load(a, d)) / d.energyBudget);
        if (pick === null || score < pick.score - EPS) pick = { d, score };
      }
      if (pick) put(a, pick.d);
    }
  };
  greedy();

  // 2. Local search: swap two free activities between days of the same base when total travel drops.
  const totalTravel = (i: number, acts: Activity[]): number | null => {
    const d = days[i];
    const r = d ? seq(d, acts) : null;
    return r ? r.travel : null;
  };
  let improved = options.localSearch !== false;
  for (let round = 0; improved && round < 25; round++) {
    improved = false;
    search: for (let i = 0; i < days.length; i++) {
      for (let j = i + 1; j < days.length; j++) {
        const di = days[i];
        const dj = days[j];
        const actsI = assigned[i];
        const actsJ = assigned[j];
        if (!di || !dj || !actsI || !actsJ || di.base.id !== dj.base.id) continue;
        const before = (totalTravel(i, actsI) ?? 0) + (totalTravel(j, actsJ) ?? 0);
        for (const a of [...actsI].sort((x, y) => cmp(x.id, y.id))) {
          if (fixed.has(a.id) || !openOn(a, dj)) continue;
          for (const b of [...actsJ].sort((x, y) => cmp(x.id, y.id))) {
            if (fixed.has(b.id) || !openOn(b, di)) continue;
            const ei = (energy[i] ?? 0) - load(a, di) + load(b, di);
            const ej = (energy[j] ?? 0) - load(b, dj) + load(a, dj);
            if (ei > Math.max(di.energyBudget, energy[i] ?? 0) + EPS || ej > Math.max(dj.energyBudget, energy[j] ?? 0) + EPS) continue;
            const nextI = actsI.map((x) => (x.id === a.id ? b : x));
            const nextJ = actsJ.map((x) => (x.id === b.id ? a : x));
            if (overCap(di, nextI) || overCap(dj, nextJ)) continue;
            const ti = totalTravel(i, nextI);
            const tj = totalTravel(j, nextJ);
            if (ti === null || tj === null || ti + tj > before - 1 + EPS) continue;
            assigned[i] = nextI;
            assigned[j] = nextJ;
            energy[i] = ei;
            energy[j] = ej;
            improved = true;
            break search;
          }
        }
      }
    }
  }

  greedy();

  // 4. Fill what is still empty. A half-day with nothing in it is worse than a sight seen at its second-best time:
  //    what is left (best first) goes in with its morning/afternoon preference set aside. Shows, sunsets and sunrises
  //    keep their hour, and opening days and hours always hold.
  const leftover = [...byId.values()]
    // (A market breakfast or a dawn walk is tied to its hour as much as a sunset is.)
    .filter((a) => !dropped.has(a.id) && !placedIds.has(a.id) && !fixed.has(a.id) && !unplaceable.has(a.id) && !INTRINSIC_TIMES.has(a.bestTime) && a.bestTime !== "any" && a.priority >= 0.5 && !/\b(breakfast|brunch|dawn|sunrise|early[- ]morning)\b/i.test(a.name))
    .sort((a, b) => b.priority - a.priority || cmp(a.id, b.id));
  for (const a of leftover) {
    const home = baseOf(a);
    relaxed.add(a.id);
    let pick: { d: DayCtx; score: number } | null = null;
    for (const d of days) {
      if (d.base.id !== home || !openOn(a, d) || d.energyBudget <= 0 || clashes(a, d)) continue;
      const used = energy[d.index] ?? 0;
      if (used + load(a, d) > d.energyBudget + EPS || overCap(d, [...(assigned[d.index] ?? []), a])) continue;
      const current = assigned[d.index] ?? [];
      const withA = seq(d, [...current, a]);
      if (!withA) continue;
      const score = withA.travel - (seq(d, current)?.travel ?? 0) + SOLVER.loadPenaltyMin * ((used + load(a, d)) / d.energyBudget);
      if (pick === null || score < pick.score - EPS) pick = { d, score };
    }
    if (pick) put(a, pick.d);
    else relaxed.delete(a.id);
  }

  // No full day is left with nothing (or a single stop) while another day in the same base holds two more than it:
  // the least important stop that can move, moves. A thin pool is spread over the days instead of leaving one blank.
  const fullDay = (d: DayCtx): boolean => !d.last && d.index > 0 && d.before.length === 0 && d.energyBudget > 0 && !d.setByTraveler;
  for (let pass = 0; pass < days.length * 2; pass++) {
    const count = (d: DayCtx): number => (assigned[d.index] ?? []).length;
    const poor = days.filter((d) => fullDay(d) && count(d) < 2).sort((a, b) => count(a) - count(b) || a.index - b.index);
    let moved = false;
    for (const to of poor) {
      const donors = days.filter((d) => d.index !== to.index && d.base.id === to.base.id && !d.setByTraveler && count(d) >= count(to) + 2).sort((a, b) => count(b) - count(a) || a.index - b.index);
      for (const from of donors) {
        const movable = [...(assigned[from.index] ?? [])].filter((a) => !fixed.has(a.id) && openOn(a, to)).sort((a, b) => a.priority - b.priority || cmp(a.id, b.id));
        for (const a of movable) {
          const next = [...(assigned[to.index] ?? []), a];
          if (overCap(to, next) || !seq(to, next)) continue;
          assigned[from.index] = (assigned[from.index] ?? []).filter((x) => x.id !== a.id);
          energy[from.index] = (energy[from.index] ?? 0) - load(a, from);
          assigned[to.index] = next;
          energy[to.index] = (energy[to.index] ?? 0) + load(a, to);
          moved = true;
          break;
        }
        if (moved) break;
      }
      if (moved) break;
    }
    if (!moved) break;
  }

  // Emit.
  const plans: DayPlan[] = days.map((d) => {
    const acts = assigned[d.index] ?? [];
    const r = seq(d, acts) ?? seq(d, []) ?? { placed: [], travel: 0, finish: d.leave };
    const scheduled = new Set(r.placed.filter((p) => p.node.kind === "act").map((p) => p.node.id));
    for (const a of acts) if (!scheduled.has(a.id)) placedIds.delete(a.id); // defensive: never claim an unscheduled stop
    // A cooking class or food tour is the meal: no second lunch straight after it.
    const fed = r.placed.filter((p) => p.node.kind === "act" && includesMeal(p.node.act));
    const covered = (p: Placed): boolean => {
      if (p.node.kind !== "meal") return false;
      const m = p.node.meal;
      return fed.some((f) => (f.end - f.start >= 90 || (f.node.kind === "act" && IS_A_MEAL.test(f.node.act.name))) && f.start < m.windowEnd + 30 && f.end > m.windowStart - 60);
    };
    // An early dinner before the flight home is only worth having when lunch was a while ago: a second meal within
    // two hours of a late lunch is dropped, one later than that is kept (the flight may land near midnight).
    const lunchEnd = r.placed.find((p) => p.node.kind === "meal" && p.node.meal.key === "lunch")?.end ?? null;
    const tooSoon = (p: Placed): boolean => d.last && p.node.kind === "meal" && p.node.meal.key === "dinner" && p.start < hm(18) && lunchEnd !== null && p.start - lunchEnd < EARLY_DINNER_GAP_MIN;
    // A stop out of town needs a ride there, on to the next far stop, and back to the stay. The plan says so and the
    // price of the stop carries it, so the total is never silent about a day that needs a car or a train.
    const rides: { before: string | null; after: string | null; title: string; minutes: number; cost: number; how: string }[] = [];
    const stops = r.placed.flatMap((p) => (p.node.kind === "act" && !covered(p) ? [p.node.act] : []));
    const located = (pt: { lat: number; lng: number }): boolean => Number.isFinite(pt.lat) && Number.isFinite(pt.lng) && !(pt.lat === 0 && pt.lng === 0);
    if (located(d.home)) {
      let from: { lat: number; lng: number } = d.home;
      stops.forEach((a, k) => {
        if (!located(a)) return;
        const there = dayRide(haversineKm(from, a), args);
        if (there) rides.push({ before: a.id, after: null, title: `Ride to ${a.name}`, minutes: tm(from, a), cost: there.cost, how: there.how });
        const back = k === stops.length - 1 && !d.last ? dayRide(haversineKm(a, d.home), args) : null;
        if (back) rides.push({ before: null, after: a.id, title: `Ride back to ${d.home.name}`, minutes: tm(a, d.home), cost: back.cost, how: back.how });
        from = a;
      });
    }
    const flexible: DayItem[] = r.placed.filter((p) => !covered(p) && !tooSoon(p)).map((p) => {
      if (p.node.kind === "meal") return item({ id: `d${d.index}-${p.node.meal.key}`, type: "meal", title: p.node.meal.title, start: fmtMin(p.start), end: fmtMin(p.end) });
      const a = p.node.act;
      return item({
        id: `d${d.index}-${a.id}`,
        type: fixed.get(a.id)?.type === "anchor" ? "anchor" : "activity",
        title: a.name, start: fmtMin(p.start), end: fmtMin(p.end),
        activityId: a.id, placeId: a.placeId, lat: a.lat, lng: a.lng,
        travelMinFromPrev: p.travel,
        description: whatYouDo(a),
        ...(cleanWaypoints(a.waypoints, a.name).length >= MIN_WAYPOINTS ? { waypoints: cleanWaypoints(a.waypoints, a.name) } : {}),
        note: [a.needsBooking ? "Book ahead." : null, a.price ? null : fixed.get(a.id)?.type === "anchor" && (a.bestTime === "evening" || a.openHours !== null) ? "Ticket not included: price not confirmed." : a.indoor || a.needsBooking || HAS_HOURS.test(a.name) ? "Ticket price not confirmed." : null, a.openDays === null && a.openHours === null && (a.indoor || HAS_HOURS.test(a.name)) ? "Opening days not confirmed: check before you go." : null, fed.some((f) => f.node.id === a.id) && r.placed.some((m) => covered(m)) ? r.placed.filter((m) => covered(m)).map((m) => (m.node.kind === "meal" ? `${m.node.meal.title} is part of ${partOf(a.name)}.` : "")).filter(Boolean).join(" ") : null, relaxed.has(a.id) ? (fixed.has(a.id) ? `Outside its usual ${a.bestTime} window to fit this day.` : `Usually best in the ${a.bestTime}; it fits here.`) : null].filter((x) => x !== null).join(" ") || null,
        cost: a.price ? a.price.amount : null,
      });
    });
    // Each ride out of town is a line of its own, with its minutes and its price, set between the things it joins.
    for (const ride of rides) {
      const at = flexible.findIndex((f) => f.activityId === (ride.before ?? ride.after));
      if (at < 0) continue;
      const stop = flexible[at] as DayItem;
      const how = ride.how === "car" ? "by car" : "by train or bus";
      if (ride.before) {
        const prevEnd = at > 0 ? toMin((flexible[at - 1] as DayItem).end) : 0;
        const startAt = Math.max(prevEnd, toMin(stop.start) - ride.minutes);
        if (toMin(stop.start) - startAt < 5) continue;
        // The ride is the travel: the stop itself then follows it directly.
        flexible[at] = { ...stop, travelMinFromPrev: 0 };
        flexible.splice(at, 0, item({ id: `d${d.index}-ride-to-${stop.activityId}`, type: "transfer", title: ride.title, start: fmtMin(startAt), end: stop.start, note: `About ${ride.minutes} min ${how}.`, cost: ride.cost }));
      } else {
        const next = flexible[at + 1] as DayItem | undefined;
        const endAt = Math.min(next ? toMin(next.start) : MIN_PER_DAY - 1, toMin(stop.end) + ride.minutes);
        if (endAt - toMin(stop.end) < 5) continue;
        // The ride back ends at the stay: whatever follows (dinner, most often) is reached from there, not from the far stop.
        flexible.splice(at + 1, 0, item({ id: `d${d.index}-ride-back`, type: "transfer", title: ride.title, start: stop.end, end: fmtMin(endAt), lat: d.home.lat, lng: d.home.lng, note: `About ${ride.minutes} min ${how}.`, cost: ride.cost }));
      }
    }
    // A full day with nothing fixed is a day off, and reads as one.
    if (!d.last && d.index > 0 && d.before.length === 0 && !flexible.some((f) => f.type === "activity" || f.type === "anchor")) {
      const lunch = flexible.find((f) => f.id.endsWith("-lunch"));
      const dinner = flexible.find((f) => f.id.endsWith("-dinner"));
      const morningEnd = lunch ? toMin(lunch.start) : hm(12, 30);
      const afternoonStart = lunch ? toMin(lunch.end) + 30 : hm(14);
      const afternoonEnd = Math.min(dinner ? toMin(dinner.start) - 30 : hm(18), hm(18));
      const free: DayItem[] = [];
      if (afternoonEnd - afternoonStart < 60 && morningEnd - Math.max(d.earliestStart, hm(9, 30)) >= 60) free.push(item({ id: `d${d.index}-free-am`, type: "free", title: "Free morning", start: fmtMin(Math.max(d.earliestStart, hm(9, 30))), end: fmtMin(morningEnd), note: "Nothing fixed: sleep in, swim, wander." }));
      if (afternoonEnd - afternoonStart >= 60) free.push(item({ id: `d${d.index}-free-pm`, type: "free", title: "Free afternoon", start: fmtMin(afternoonStart), end: fmtMin(afternoonEnd), note: "Nothing fixed: the beach, the pool or a walk." }));
      flexible.push(...free);
      flexible.sort((x, y) => toMin(x.start) - toMin(y.start));
    }
    // Landing at dawn leaves hours before anything is planned: the plan says what they are for instead of leaving a hole.
    if (d.index === 0 && d.before.length > 0) {
      const reached = toMin((d.before[d.before.length - 1] as DayItem).end);
      const next = flexible[0];
      const until = next ? toMin(next.start) - 15 : 0;
      if (reached < hm(9) && until - reached >= 150 && !flexible.some((f) => f.type === "free")) {
        flexible.unshift(item({ id: "d0-settle", type: "free", title: "Bags down, breakfast and a slow start", start: fmtMin(reached), end: fmtMin(until), lat: d.home.lat, lng: d.home.lng, note: "Nothing is planned for the morning you land: leave your bags at the stay, have breakfast nearby and rest. Your room is usually ready from mid-afternoon." }));
      }
    }
    // How each stop is reached from the one before it: on foot when it is close, otherwise the way people get around
    // this base (transit where there is a network, a car elsewhere).
    const rideMode = args.rideModeByBase?.[d.base.id] ?? "ride";
    let at: Point | null = d.before.length > 0 || located(d.home) ? d.home : null;
    const labelled = flexible.map((f) => {
      if (f.type === "transfer") { at = null; return f; }
      if (f.lat == null || f.lng == null) return f;
      const here = { lat: f.lat, lng: f.lng };
      const mode = at && (f.travelMinFromPrev ?? 0) > 0 ? (haversineKm(at, here) < WALK_MAX_KM ? "walk" as const : rideMode) : null;
      at = here;
      return mode ? { ...f, travelMode: mode } : f;
    });
    const items = [...d.before, ...(d.breakfast ? [d.breakfast] : []), ...labelled, ...d.after];
    const names = r.placed.filter((p) => p.node.kind === "act").map((p) => (p.node.kind === "act" ? p.node.act.name : ""));
    const title = d.index === 0 && d.before.length > 0 ? `Arrival in ${d.base.name}`
      : d.last ? `Departure from ${d.base.name}`
      : d.before.length > 0 ? `On to ${d.base.name}`
      : `Day ${d.index + 1} in ${d.base.name}`;
    const summary = names.length > 0 ? names.join(", ") : d.last ? "Pack up and head to the airport." : "Free time to settle in and wander.";
    return { index: d.index, date: d.date, baseId: d.base.id, title, summary, items };
  });

  return { days: plans, unusedActivityIds: order.filter((id) => !placedIds.has(id)) };
}
