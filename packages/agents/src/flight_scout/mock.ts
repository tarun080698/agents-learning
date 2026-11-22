import { AIRPORTS, candidateModes, modeBand, type TravelMode, ROUTE_CHECK_PREFIX, detourLimitFor, detourRatio, distanceKm, durationBand, nonstopHours, resolveOrigin, sameMetro } from "@trip/knowledge";
import type { FlightData, Source } from "@trip/protocol";
import { addDays, isIsoDate } from "../shared/dates";
import { DEMO, demoPlaceName, demoSource } from "../shared/demo";
import { mockNow } from "../shared/mock";
import { source } from "../shared/text";
import type { MockFn } from "../shared/types";
import { AgentInputError } from "../errors";
import { mainStation, onlyAllowed } from "./stations";

type Candidate = { id: string; title: string; data: FlightData; sources: Source[] };
type Leg = FlightData["outbound"];

const pad = (n: number): string => String(n).padStart(2, "0");
const r1 = (n: number): number => Math.round(n * 10) / 10;
/** "2027-02-22T10:40" shifted by a number of hours. */
function shiftLocal(local: string, hours: number): string {
  const d = new Date(`${local}:00Z`);
  d.setTime(d.getTime() + Math.round(hours * 60) * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/* ------------------------------------------------------------------ */
/* The Vietnam walkthrough: New York to Da Nang                          */
/* ------------------------------------------------------------------ */

interface Template {
  key: string; via: string; airline: string; fare: number; summary: string; label: string;
  /** Local times; durations are door to door and agree with the 12-hour time difference. */
  out: { departOffset: number; depart: string; arrive: string; hours: number };
  back: { depart: string; arriveOffset: number; arrive: string; hours: number };
  baggage: string; site: [string, string];
}

/** Illustrative one-stop itineraries from New York to Da Nang. Fares are per adult, round trip. */
const STORY: Template[] = [
  { key: "icn", via: "ICN", airline: "Korean Air", fare: 1120, summary: "1 stop via ICN", label: "lands 10:40",
    out: { departOffset: -1, depart: "00:50", arrive: "10:40", hours: 21.8 }, back: { depart: "12:10", arriveOffset: 0, arrive: "20:50", hours: 20.7 },
    baggage: "Two checked bags of 23 kg included on the long-haul legs.", site: ["https://www.koreanair.com/", "Korean Air (routes and schedules)"] },
  { key: "tpe", via: "TPE", airline: "EVA Air", fare: 940, summary: "1 stop via TPE", label: "lands 22:15",
    out: { departOffset: -1, depart: "12:20", arrive: "22:15", hours: 21.9 }, back: { depart: "19:05", arriveOffset: 1, arrive: "05:15", hours: 22.2 },
    baggage: "Two checked bags of 23 kg included.", site: ["https://www.evaair.com/", "EVA Air (routes and schedules)"] },
  { key: "hkg", via: "HKG", airline: "Cathay Pacific", fare: 1290, summary: "1 stop via HKG", label: "lands 19:35",
    out: { departOffset: -1, depart: "09:25", arrive: "19:35", hours: 22.2 }, back: { depart: "15:10", arriveOffset: 1, arrive: "00:40", hours: 21.5 },
    baggage: "One checked bag of 23 kg included in the lowest fare.", site: ["https://www.cathaypacific.com/", "Cathay Pacific (routes and schedules)"] },
];

function storyCandidates(origin: string, entry: string, exit: string, start: string | null, end: string | null, paying: number, checkedAt: string): Candidate[] {
  return STORY.map((t) => ({
    id: `flight-${origin}-${entry}-${t.key}`.toLowerCase(),
    title: `${t.summary} · ${t.label}`,
    data: {
      kind: "flights", summary: t.summary,
      outbound: {
        from: origin, to: entry, stops: 1, via: [t.via], airline: t.airline, durationHours: t.out.hours,
        departLocal: start ? `${addDays(start, t.out.departOffset)}T${t.out.depart}` : null, arriveLocal: start ? `${start}T${t.out.arrive}` : null,
      },
      inbound: {
        from: exit, to: origin, stops: 1, via: [t.via], airline: t.airline, durationHours: t.back.hours,
        departLocal: end ? `${end}T${t.back.depart}` : null, arriveLocal: end ? `${addDays(end, t.back.arriveOffset)}T${t.back.arrive}` : null,
      },
      price: { amount: Math.round(t.fare * paying), currency: "USD", basis: "total", freshness: "estimate", checkedAt },
      baggageNote: t.baggage,
    },
    sources: [source(t.site[0], t.site[1], checkedAt), source("https://www.google.com/travel/flights", "Google Flights (typical fares for the route)", checkedAt)],
  }));
}

/* ------------------------------------------------------------------ */
/* Every other trip: demo flights computed from the brief's own airports */
/* ------------------------------------------------------------------ */

const HUBS = ["ATL", "ORD", "DFW", "DEN", "JFK", "LAX", "SFO", "SEA", "YYZ", "MEX", "PTY", "BOG", "GRU", "KEF", "LHR", "CDG", "AMS", "FRA", "MAD", "LIS", "IST", "DXB", "DOH", "ADD", "JNB", "DEL", "BOM", "SIN", "BKK", "HKG", "TPE", "ICN", "NRT", "PEK", "SYD", "AKL"];
const LAYOVER_HOURS = 1.6;
/** A nonstop in the air and on the taxiways: the nonstop estimate plus a little, well inside the believable band. */
const blockHours = (km: number): number => km / 800 + 1;

interface Hop { stops: number; via: string[]; hours: number }
type Pt = { lat: number; lng: number; tz?: number };

/** The best-placed hub for one direction, or null when every hub would be a detour or take too long. */
function oneStop(a: Pt, b: Pt, km: number, exclude: string[], skip = 0): Hop | null {
  const limit = Math.min(detourLimitFor(km), 1.25);
  const options = HUBS
    .filter((code) => !exclude.some((x) => sameMetro(x, code)))
    .map((code) => {
      const hub = AIRPORTS[code]!;
      const k1 = distanceKm(a, hub), k2 = distanceKm(hub, b);
      return { code, ratio: detourRatio(a, hub, b), hours: nonstopHours(k1) + nonstopHours(k2) + LAYOVER_HOURS, k1, k2 };
    })
    .filter((o) => o.k1 > 400 && o.k2 > 400 && o.ratio <= limit && o.hours <= durationBand(km, 1).max - 0.2)
    .sort((x, y) => x.ratio - y.ratio || x.code.localeCompare(y.code));
  const pick = options[skip];
  return pick ? { stops: 1, via: [pick.code], hours: r1(pick.hours) } : null;
}

interface Plan { key: string; label: string; out: Hop; back: Hop; fareFactor: number; depart: string; returnDepart: string }

function demoCandidates(origin: string, entry: string, exit: string, start: string | null, end: string | null, paying: number, checkedAt: string, place: string): Candidate[] {
  const home = AIRPORTS[origin], there = AIRPORTS[entry], away = AIRPORTS[exit];
  const sources = [demoSource(place, checkedAt)];
  const from = origin || "XXX";
  if (!home || !there || !away) {
    // An airport outside the demo table: no distance, so no duration or clock time is claimed.
    const leg = (a: string, b: string): Leg => ({ from: a, to: b, stops: 0, via: [], departLocal: null, arriveLocal: null, durationHours: null, airline: null });
    return [["standard", 1], ["flexible", 1.25]].map(([key, factor]) => ({
      id: `flight-${from}-${entry}-demo-${key}`.toLowerCase(),
      title: `${from} to ${entry} · ${key} fare · ${DEMO}`,
      data: {
        kind: "flights" as const, summary: `${DEMO}: route and times not estimated`, outbound: leg(from, entry), inbound: leg(exit, from),
        price: { amount: Math.round(600 * Number(factor) * paying), currency: "USD", basis: "total" as const, freshness: "estimate" as const, checkedAt },
        baggageNote: `${DEMO}: baggage rules were not looked up.`,
      },
      sources,
    }));
  }

  const kmOut = distanceKm(home, there), kmBack = distanceKm(away, home);
  const tzOut = there.tz - home.tz, tzBack = home.tz - away.tz;
  const direct = (km: number, extra = 0): Hop => ({ stops: 0, via: [], hours: r1(blockHours(km) + extra) });
  const baseFare = kmOut < 3000 ? 90 + 0.11 * kmOut : 250 + 0.07 * kmOut;
  const plans: Plan[] = [];
  const hubOut = (skip: number) => oneStop(home, there, kmOut, [origin, entry], skip);
  const hubBack = (skip: number) => oneStop(away, home, kmBack, [origin, exit], skip);

  if (kmOut < 3000) {
    // Short haul: nonstop only, at three times of day.
    plans.push({ key: "nonstop-morning", label: "morning", out: direct(kmOut), back: direct(kmBack, -0.1), fareFactor: 1.06, depart: "08:00", returnDepart: "17:30" });
    plans.push({ key: "nonstop-midday", label: "midday", out: direct(kmOut, 0.1), back: direct(kmBack), fareFactor: 1, depart: "12:30", returnDepart: "13:15" });
    plans.push({ key: "nonstop-evening", label: "evening", out: direct(kmOut), back: direct(kmBack, 0.1), fareFactor: 0.93, depart: "18:15", returnDepart: "20:05" });
  } else if (kmOut < 9000) {
    // Medium haul: two nonstops at ordinary departure times, and a cheaper connection when a hub is on the way.
    plans.push({ key: "nonstop-evening", label: "evening departure", out: direct(kmOut), back: direct(kmBack, 0.6), fareFactor: 1, depart: "18:30", returnDepart: "11:20" });
    plans.push({ key: "nonstop-morning", label: "morning departure", out: direct(kmOut, 0.2), back: direct(kmBack, 0.5), fareFactor: 1.04, depart: "09:40", returnDepart: "16:40" });
    const o = hubOut(0), b = hubBack(0);
    if (o && b) plans.push({ key: `one-stop-${o.via[0]}`, label: "one stop, lower fare", out: o, back: b, fareFactor: 0.84, depart: "15:15", returnDepart: "09:05" });
  } else {
    const o1 = hubOut(0), b1 = hubBack(0), o2 = hubOut(1), b2 = hubBack(1);
    if (o1 && b1) plans.push({ key: `one-stop-${o1.via[0]}`, label: "one stop", out: o1, back: b1, fareFactor: 1, depart: "12:30", returnDepart: "12:10" });
    if (o2 && b2) plans.push({ key: `one-stop-${o2.via[0]}`, label: "one stop, lower fare", out: o2, back: b2, fareFactor: 0.87, depart: "21:15", returnDepart: "19:05" });
    if (kmOut <= 15_500 || plans.length === 0) plans.push({ key: "nonstop", label: "nonstop", out: direct(kmOut), back: direct(kmBack, 0.8), fareFactor: 1.25, depart: "11:00", returnDepart: "10:15" });
  }

  return plans.map((p) => {
    const hhmm = (local: string | null): string => (local ? local.slice(11, 16) : "");
    let departLocal: string | null = null, arriveLocal: string | null = null;
    if (start) {
      // An ordinary departure time at home; the departure day is whichever one lands the traveler on the trip's first day.
      departLocal = `${start}T${p.depart}`;
      arriveLocal = shiftLocal(departLocal, p.out.hours + tzOut);
      const daysLate = Math.round((Date.parse(`${arriveLocal.slice(0, 10)}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
      if (daysLate !== 0) {
        departLocal = shiftLocal(departLocal, -24 * daysLate);
        arriveLocal = shiftLocal(arriveLocal, -24 * daysLate);
      }
    }
    const backDepart = end ? `${end}T${p.returnDepart}` : null;
    const stops = p.out.stops === 0 ? "Nonstop" : `1 stop via ${p.out.via[0]}`;
    const lands = arriveLocal ? ` · lands ${hhmm(arriveLocal)}` : "";
    const data: FlightData = {
      kind: "flights", summary: `${stops} · about ${p.out.hours} h · ${DEMO}, not a real fare`,
      outbound: { from: origin, to: entry, stops: p.out.stops, via: p.out.via, departLocal, arriveLocal, durationHours: p.out.hours, airline: null },
      inbound: { from: exit, to: origin, stops: p.back.stops, via: p.back.via, departLocal: backDepart, arriveLocal: backDepart ? shiftLocal(backDepart, p.back.hours + tzBack) : null, durationHours: p.back.hours, airline: null },
      price: { amount: Math.round((baseFare * p.fareFactor * paying) / 5) * 5, currency: "USD", basis: "total", freshness: "estimate", checkedAt },
      baggageNote: `${DEMO}: baggage rules were not looked up.`,
    };
    return { id: `flight-${origin}-${entry}-demo-${p.key}`.toLowerCase(), title: `${stops}${lands} · ${DEMO}`, data, sources };
  });
}

/**
 * Demo ways of getting there other than flying, derived from the pair of places: a believable journey time and fare
 * for the mode over that distance, an ordinary departure, and names that say plainly that nothing was looked up.
 */
function groundCandidates(modes: TravelMode[], origin: string, entry: string, exit: string, start: string | null, end: string | null, people: number, checkedAt: string, fromCity: string, toCity: string, sources: Candidate["sources"], ends: { first: Pt | null; last: Pt | null } = { first: null, last: null }): Candidate[] {
  const home = AIRPORTS[origin], there = AIRPORTS[entry];
  if (!home || !there) return [];
  const km = distanceKm(home, there);
  const out: Candidate[] = [];
  for (const mode of modes) {
    if (mode === "flight") continue;
    const band = modeBand(mode, km, there.country);
    const hours = band.typicalHours;
    const overnight = mode !== "drive" && hours >= 7;
    // Daytime: leave at 08:00 (a car at 09:00). Overnight: arrive at 07:00 on the first day.
    const arrive = start ? (overnight ? `${start}T07:00` : shiftLocal(`${start}T${mode === "drive" ? "09:00" : "08:00"}`, hours)) : null;
    const depart = arrive ? shiftLocal(arrive, -hours) : null;
    const backDepart = end ? `${end}T${overnight ? "21:00" : mode === "drive" ? "16:00" : "17:00"}` : null;
    const each = Math.max(band.minFare, Math.round(Math.sqrt(band.minFare * band.maxFare)));
    const total = mode === "drive" ? each : Math.round(each * people);
    const station = (city: string): string | null => (mode === "drive" ? null : `${city} ${mode === "train" ? "station" : mode === "coach" ? "coach station" : "ferry terminal"} (${DEMO.toLowerCase()})`);
    const operator = mode === "drive" ? null : `${DEMO} ${mode} operator`;
    // Real terminals where the table knows them (Thivim for Candolim, South Station for Boston), with their positions.
    const homeSt = mainStation(home, mode), outSt = mainStation(ends.first ?? there, mode), backSt = mainStation(ends.last ?? AIRPORTS[exit] ?? there, mode);
    const pt = (st: typeof homeSt) => (st ? { lat: st.lat, lng: st.lng } : null);
    const leg = (from: string, to: string, a: string, b: string, dep: string | null, arr: string | null, sa: typeof homeSt, sb: typeof homeSt): Leg => ({
      from, to, stops: 0, via: [], departLocal: dep, arriveLocal: arr, durationHours: hours, airline: operator, mode, operator, fromStation: sa?.name ?? station(a), toStation: sb?.name ?? station(b),
      ...(mode === "drive" ? {} : { fromPoint: pt(sa), toPoint: pt(sb) }),
      frequencyNote: mode === "drive" ? null : `${DEMO}: the timetable was not looked up.`, overnight,
    });
    const Mode = `${mode[0]!.toUpperCase()}${mode.slice(1)}`;
    out.push({
      id: `${mode}-${origin}-${entry}-demo`.toLowerCase(), title: `${Mode}${overnight ? ", overnight" : ""} · about ${hours} h · ${DEMO}`,
      data: {
        kind: "flights", summary: `${Mode} · about ${hours} h${mode === "drive" ? " · fuel and tolls for one car" : ""} · ${DEMO}, not a real fare`,
        outbound: leg(origin, entry, fromCity, toCity, depart, arrive, homeSt, outSt), inbound: leg(exit, origin, toCity, fromCity, backDepart, backDepart ? shiftLocal(backDepart, hours) : null, backSt, homeSt),
        price: { amount: total, currency: "USD", basis: "total", freshness: "estimate", checkedAt }, baggageNote: null,
      },
      sources,
    });
  }
  return out;
}

export const mock: MockFn<"flight_scout"> = (input) => {
  const { brief, route } = input;
  const origin = (brief.origin?.airport ?? (brief.origin?.city ? resolveOrigin(brief.origin.city).airport : null) ?? "").toUpperCase();
  const entry = route.entryAirport.toUpperCase();
  const exit = route.exitAirport.toUpperCase();
  const start = isIsoDate(brief.dates.start) ? brief.dates.start : null;
  const end = isIsoDate(brief.dates.end) ? brief.dates.end : start && brief.nights ? addDays(start, brief.nights) : null;
  const paying = Math.max(1, brief.travelers.adults) + brief.travelers.children * 0.75;
  const checkedAt = mockNow();
  // The walkthrough's fixtures are New York to Da Nang. Any other pair of airports gets flights computed for it.
  const story = sameMetro(origin, "JFK") && entry === "DAD" && exit === "DAD";

  let candidates: Candidate[] = story
    ? storyCandidates(origin, entry, exit, start, end, paying, checkedAt)
    : demoCandidates(origin, entry, exit, start, end, paying, checkedAt, demoPlaceName(brief, route));
  // Not every trip is by air: where a train, a coach, the car or a ferry is a sensible way, those lead (or follow) the flights.
  const a = AIRPORTS[origin], b = AIRPORTS[entry];
  // A list from the engine is hard: only those ways are offered, in that order ("we would rather not fly" has no "flight").
  const only: TravelMode[] | null = input.modes && input.modes.length > 0 ? input.modes : null;
  const ways: TravelMode[] = only ?? (!story && a && b ? candidateModes({ km: distanceKm(a, b), originCountry: a.country, destCountry: b.country, originAirport: origin, destAirport: entry }) : ["flight"]);
  const firstBase = route.bases[0], lastBase = route.bases[route.bases.length - 1];
  if (ways.some((m) => m !== "flight")) {
    const ground = groundCandidates(ways, origin, entry, exit, start, end, paying, checkedAt, brief.origin?.city ?? a?.city ?? origin, demoPlaceName(brief, route), candidates[0]?.sources ?? [], { first: firstBase ? { lat: firstBase.lat, lng: firstBase.lng } : null, last: lastBase ? { lat: lastBase.lat, lng: lastBase.lng } : null });
    const flights = ways.includes("flight") ? candidates.slice(0, ways[0] === "flight" ? 3 : 1) : [];
    candidates = ways[0] === "flight" ? [...flights, ...ground] : [...ground, ...flights];
  }
  candidates = onlyAllowed(candidates, only);
  if (candidates.length === 0) throw new AgentInputError("flight_scout", `nothing can be offered by ${ways.join(", ")} between ${origin || "home"} and ${entry}`);

  // Route facts the engine adds are not traveler wishes.
  const wants = input.constraints.filter((c) => !c.startsWith(ROUTE_CHECK_PREFIX)).join(" ").toLowerCase();
  const byPrice = (a: Candidate, b: Candidate) => a.data.price.amount - b.data.price.amount;
  const byTime = (a: Candidate, b: Candidate) => (a.data.outbound.durationHours ?? 99) - (b.data.outbound.durationHours ?? 99);
  const byArrival = (a: Candidate, b: Candidate) => (a.data.outbound.arriveLocal ?? "").slice(11).localeCompare((b.data.outbound.arriveLocal ?? "").slice(11));
  if (/\b(cheap|cheaper|cheapest|budget|value|less)\b/.test(wants)) candidates.sort(byPrice);
  else if (/\b(fast|faster|fastest|short|shorter|shortest|quick)\b/.test(wants)) candidates.sort(byTime);
  else if (/\b(morning|early|before noon|daytime)\b/.test(wants)) candidates.sort(byArrival);
  const maxPrice = wants.match(/(?:under|below|max|<=?)\s*\$?\s*(\d[\d,]*)/);
  if (maxPrice) {
    const cap = Number(maxPrice[1]!.replace(/,/g, ""));
    const within = candidates.filter((c) => c.data.price.amount <= cap);
    if (within.length > 0) candidates = within;
  }

  const vias = [...new Set(candidates.flatMap((c) => c.data.outbound.via))];
  return {
    output: { candidates },
    notes: [`searching ${origin || brief.origin?.city || "home"} to ${entry}${start ? ` around ${start}` : ""}`, vias.length > 0 ? `comparing one-stop routes via ${vias.join(", ")}` : "comparing nonstop departures", story ? "checking arrival times and baggage rules" : "preparing demo flights for this route"],
  };
};
