import type { Brief, FlightData, RouteData } from "@trip/protocol";
import { AIRPORTS, FLIGHT_RULES, ROUTE_CHECK_PREFIX, detourLimitFor, detourRatio, distanceKm, durationBand, flightFacts, maxStopsFor, sameMetro } from "./airports";
import { MODE_WORD, allowedModes, candidateModes, findStation, modeBand, modeOf, nearestAirport, noCar, travelWish, type ModeContext, type TravelMode, type TravelWish } from "@trip/knowledge";
import { isMock } from "./mode";

/**
 * Flight sanity checks. Models (and demo data) can produce itineraries nobody would fly: a 24-hour "short hop",
 * a connection on another continent, the wrong airports. These rules run in code on every candidate before it is
 * ranked; a candidate with any reason is never shown.
 */

type Leg = FlightData["outbound"];
interface Point { lat: number; lng: number }

export interface FlightCheckContext {
  /** The brief's home airport (IATA) and city; either may be missing. */
  originAirport: string | null;
  originCity: string | null;
  /** The route's arrival and departure airports (IATA). */
  entryAirport: string;
  exitAirport: string;
  /** Where the trip starts and ends on the ground, used for distance when an airport is not in the table. */
  entryPoint?: Point | null;
  exitPoint?: Point | null;
  /** adults + children. */
  travelers: number;
  /** First and last day at the destination (ISO dates). When set, flight dates are checked against them. */
  tripStart?: string | null;
  tripEnd?: string | null;
  /** Reject itineraries without departure and arrival times (real research): days cannot be planned around a guess. */
  requireTimes?: boolean;
  /** What the traveler said about how they travel ("no flights", "by train"): a hard rule on every candidate. */
  wish?: TravelWish | null;
  /** The traveler ruled the car out. */
  noCar?: boolean;
}

export interface FlightVerdict { ok: boolean; reasons: string[] }

const up = (code: string | null | undefined): string => (code ?? "").trim().toUpperCase();
const h1 = (n: number): string => (Math.round(n * 10) / 10).toString();
const usable = (p: Point | null | undefined): p is Point => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(p.lat === 0 && p.lng === 0);

/** DST can move either end by an hour; the table holds standard offsets. */
const CLOCK_SLACK_HOURS = 1.25;

function localMs(local: string | null): number | null {
  const m = local ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local) : null;
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return Number.isFinite(ms) ? ms : null;
}

function matchesAirport(code: string, wanted: string): boolean {
  return code === wanted || sameMetro(code, wanted);
}

function matchesOrigin(code: string, ctx: FlightCheckContext): boolean {
  const wanted = up(ctx.originAirport);
  if (wanted) return matchesAirport(code, wanted);
  // Only a city is known: any airport of that city (or its metro) will do; an unknown city cannot be checked.
  const city = (ctx.originCity ?? "").trim().toLowerCase();
  if (!city) return true;
  const ofCity = Object.entries(AIRPORTS).filter(([, a]) => a.city.toLowerCase() === city).map(([iata]) => iata);
  if (ofCity.length === 0) return true;
  return ofCity.some((iata) => matchesAirport(code, iata));
}

function checkLeg(leg: Leg, label: "Outbound" | "Return", fromPoint: Point | null, toPoint: Point | null): string[] {
  const reasons: string[] = [];
  const from = up(leg.from);
  const to = up(leg.to);
  const via = leg.via.map(up).filter((c) => c && c !== from && c !== to);
  const stops = Math.max(0, leg.stops, via.length);
  const a = AIRPORTS[from] ?? (usable(fromPoint) ? fromPoint : null);
  const b = AIRPORTS[to] ?? (usable(toPoint) ? toPoint : null);
  const km = a && b ? distanceKm(a, b) : null;
  const route = `${from || "?"} to ${to || "?"}`;

  // (c) stops
  const unknownVia = via.filter((c) => !AIRPORTS[c]);
  const cap = km === null || unknownVia.length > 0 ? Math.min(1, maxStopsFor(km)) : maxStopsFor(km);
  if (stops > FLIGHT_RULES.maxStops) reasons.push(`${label} has ${stops} stops; no route may have more than ${FLIGHT_RULES.maxStops}.`);
  else if (km !== null && km < FLIGHT_RULES.shortHaulKm && stops > FLIGHT_RULES.maxStopsShort) reasons.push(`${label} has ${stops} stops on a ${Math.round(km)} km route; short routes allow at most ${FLIGHT_RULES.maxStopsShort}.`);
  else if (stops > cap) reasons.push(`${label} has ${stops} stops and its routing cannot be verified (${unknownVia.length > 0 ? `unknown airport ${unknownVia.join(", ")}` : "unknown distance"}); at most ${cap} is allowed then.`);

  if (km !== null && km >= 50 && a && b) {
    // (b) detours
    const limit = detourLimitFor(km);
    for (const code of via) {
      const hub = AIRPORTS[code];
      if (!hub) continue;
      const ratio = detourRatio(a, hub, b);
      if (ratio > limit) reasons.push(`${label} connects in ${code}, which makes the journey ${h1(ratio)}x the direct distance (${route} is ${Math.round(km)} km; limit ${limit}x).`);
    }
    // (a) duration
    const band = durationBand(km, stops);
    const hours = leg.durationHours;
    if (hours !== null && Number.isFinite(hours)) {
      if (hours > band.max + 1e-9) reasons.push(`${label} takes ${h1(hours)} h; ${route} is ${Math.round(km)} km, about ${h1(band.nonstop)} h nonstop, so at most ${h1(band.max)} h with ${stops} ${stops === 1 ? "stop" : "stops"}.`);
      else if (hours < band.min - 1e-9) reasons.push(`${label} takes ${h1(hours)} h, faster than any flight over ${Math.round(km)} km (about ${h1(band.nonstop)} h nonstop).`);
    }
    // (e) clock times, corrected for the time difference between the two airports
    const dep = localMs(leg.departLocal);
    const arr = localMs(leg.arriveLocal);
    const tzFrom = AIRPORTS[from]?.tz;
    const tzTo = AIRPORTS[to]?.tz;
    if (dep !== null && arr !== null && tzFrom !== undefined && tzTo !== undefined) {
      const elapsed = (arr - dep) / 3_600_000 - (tzTo - tzFrom);
      if (elapsed + CLOCK_SLACK_HOURS < band.min) reasons.push(`${label} arrives ${elapsed <= 0 ? "before it departs" : `only ${h1(elapsed)} h after it departs`} once the time difference is counted (${route} needs about ${h1(band.nonstop)} h).`);
      else if (elapsed - CLOCK_SLACK_HOURS > band.max) reasons.push(`${label} departure and arrival times are ${h1(elapsed)} h apart; at most ${h1(band.max)} h is believable for ${route}.`);
    }
  }
  // (e) without time zones: only the physically impossible can be caught
  const dep = localMs(leg.departLocal);
  const arr = localMs(leg.arriveLocal);
  if (dep !== null && arr !== null && (AIRPORTS[from]?.tz === undefined || AIRPORTS[to]?.tz === undefined || km === null) && arr < dep - 26 * 3_600_000) {
    reasons.push(`${label} arrives more than a day before it departs.`);
  }
  if (leg.durationHours !== null && leg.durationHours <= 0) reasons.push(`${label} has no positive duration.`);
  return reasons;
}

const dayOf = (local: string | null): string | null => (local && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(local) ? local.slice(0, 10) : null);
const minuteOf = (local: string): number => Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
const dayDiff = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * (f) dates. The trip's dates are the nights at the destination: the outbound flight must land on the first day
 * (a landing just after midnight still counts as that night) and the flight home must leave on the last day
 * (or just after midnight). A flight that lands a day late costs a paid night; one that leaves a day early loses a day.
 */
function checkDates(data: FlightData, ctx: FlightCheckContext): string[] {
  const reasons: string[] = [];
  const out = data.outbound;
  const back = data.inbound;
  if (ctx.requireTimes) {
    const missing = [!dayOf(out.departLocal) && "outbound departure", !dayOf(out.arriveLocal) && "outbound arrival", !dayOf(back.departLocal) && "return departure", !dayOf(back.arriveLocal) && "return arrival"].filter((x): x is string => !!x);
    if (missing.length > 0) reasons.push(`No time given for the ${missing.join(", ")}; every flight needs local departure and arrival times so the first and last day can be planned.`);
  }
  const start = ctx.tripStart ?? null;
  const end = ctx.tripEnd ?? null;
  const arr = dayOf(out.arriveLocal);
  if (start && arr && out.arriveLocal) {
    const late = dayDiff(start, arr);
    const afterMidnight = late === 1 && minuteOf(out.arriveLocal) <= 120;
    if (late > 0 && !afterMidnight) reasons.push(`Outbound lands on ${arr}, after the trip's first day (${start}); it must land on ${start}, so leave a day earlier.`);
    else if (late < 0) reasons.push(`Outbound lands on ${arr}, before the trip's first day (${start}), which leaves a night with no stay; it must land on ${start}.`);
    const dep = dayOf(out.departLocal);
    if (dep && (dep > arr || dayDiff(dep, arr) > 2)) reasons.push(`Outbound departs ${dep} and lands ${arr}, which cannot be right.`);
  }
  const leave = dayOf(back.departLocal);
  if (end && leave && back.departLocal) {
    const diff = dayDiff(end, leave);
    const afterMidnight = diff === 1 && minuteOf(back.departLocal) <= 180;
    if (diff > 0 && !afterMidnight) reasons.push(`Return departs on ${leave}, after the trip's last day (${end}); it must leave on ${end}.`);
    else if (diff < 0) reasons.push(`Return departs on ${leave}, before the trip's last day (${end}); it must leave on ${end}.`);
    const home = dayOf(back.arriveLocal);
    if (home && (home < leave || dayDiff(leave, home) > 2)) reasons.push(`Return departs ${leave} and lands ${home}, which cannot be right.`);
  }
  return reasons;
}

const VAGUE_AIRLINE = /^(varies|various|mixed|multiple|several|any|tbd|n\/?a|unknown|cheapest|budget airlines?|low[- ]cost carriers?)\b/i;
const SAYS_STOPS = /\b(no direct|no non-?stop|one[- ]stop|two[- ]stop|\d\+? ?stops?|1\+ stop|with a (stop|connection|layover)|connect(ing|ion)s? (in|via|through)|layover in)\b/i;
/** Longest scheduled nonstop in service is a little over 15,300 km. */
const LONGEST_NONSTOP_KM = 15_500;

/**
 * (g) a concrete itinerary. Real research must name an airline and a duration for each direction, its stops must
 * agree with what its own text says, and a "nonstop" must be physically possible.
 */
function checkConcrete(data: FlightData): string[] {
  const reasons: string[] = [];
  for (const [label, leg] of [["Outbound", data.outbound], ["Return", data.inbound]] as const) {
    if (leg.durationHours === null) reasons.push(`${label} has no duration.`);
    const airline = (leg.airline ?? "").trim();
    if (!airline || VAGUE_AIRLINE.test(airline)) reasons.push(`${label} names no airline ("${airline || "none"}"); a real itinerary names the carrier.`);
    const stops = Math.max(leg.stops, leg.via.length);
    if (leg.stops !== leg.via.length) reasons.push(`${label} says ${leg.stops} stops but lists ${leg.via.length} connection airports.`);
    const a = AIRPORTS[up(leg.from)];
    const b = AIRPORTS[up(leg.to)];
    if (stops === 0 && a && b && distanceKm(a, b) > LONGEST_NONSTOP_KM) reasons.push(`${label} is listed as nonstop over ${Math.round(distanceKm(a, b)).toLocaleString("en-US")} km; no nonstop flies that far.`);
  }
  const text = `${data.summary}`;
  if (data.outbound.stops === 0 && data.inbound.stops === 0 && SAYS_STOPS.test(text)) reasons.push(`The itinerary is listed as nonstop but its description says otherwise ("${text.slice(0, 80)}").`);
  return reasons;
}

/** What the mode rules need to know about a pair of endpoints: how far apart, and in which countries. */
export function modeContext(ctx: FlightCheckContext, which: "out" | "back" = "out"): ModeContext | null {
  const home = AIRPORTS[up(ctx.originAirport)] ?? null;
  const code = which === "out" ? up(ctx.entryAirport) : up(ctx.exitAirport);
  const far = AIRPORTS[code] ?? null;
  const point = far ?? (which === "out" ? (usable(ctx.entryPoint) ? ctx.entryPoint : null) : usable(ctx.exitPoint) ? ctx.exitPoint : null);
  if (!home || !point) return null;
  // The country of an end whose code is not an airport we know (a station code, a typo) is the country of the place
  // itself: the other end of the same trip, else the nearest airport. A return leg is judged like the outbound one.
  const other = AIRPORTS[which === "out" ? up(ctx.exitAirport) : up(ctx.entryAirport)] ?? null;
  const country = far?.country ?? (other && distanceKm(other, point) <= 400 ? other.country : null) ?? AIRPORTS[nearestAirport(point, 400)?.iata ?? ""]?.country ?? null;
  return { km: distanceKm(home, point), originCountry: home.country, destCountry: country, originAirport: up(ctx.originAirport), destAirport: code };
}

/** Every way this pair can sensibly be travelled, before the traveler's own wishes: the outbound and the return count alike. */
function possibleModes(ctx: FlightCheckContext): TravelMode[] {
  const out = modeContext(ctx, "out");
  const back = modeContext(ctx, "back");
  const all = [...(out ? candidateModes(out) : []), ...(back ? candidateModes(back) : [])];
  return all.length > 0 ? [...new Set(all)] : ["flight"];
}

/**
 * The ways of getting there that may be researched and offered for this trip, most sensible first (a flight when
 * nothing is known). What the traveler ruled out is not in the list: "no flights" removes the flight for good.
 */
export function modesFor(ctx: FlightCheckContext): TravelMode[] {
  const c = modeContext(ctx);
  const base = c ? candidateModes(c) : (["flight"] as TravelMode[]);
  return ctx.wish || ctx.noCar ? allowedModes(base, ctx.wish ?? { noFly: false, wanted: null }, { noCar: !!ctx.noCar }) : base;
}

/** The reason a candidate is thrown out for travelling a way the traveler ruled out; null when it is allowed. */
export function wishViolation(data: FlightData, ctx: FlightCheckContext): string | null {
  const modes = [modeOf(data.outbound), modeOf(data.inbound)];
  if (ctx.wish?.noFly && modes.includes("flight")) return "You asked not to fly, and this option is a flight.";
  if (ctx.noCar && modes.includes("drive")) return "You asked for no car, and this option is a drive.";
  return null;
}

/**
 * One direction by train, coach, car or ferry, held to what is believable for that mode over that distance: it is a
 * mode that serves this pair at all, it names who runs it and where it leaves from and arrives, it takes neither
 * less time than the fastest such journey nor far more than the slowest, and its clock times agree with its duration.
 */
function checkGroundLeg(leg: Leg, label: "Outbound" | "Return", mc: ModeContext | null, requireTimes: boolean, possible: TravelMode[] | null = null): string[] {
  const reasons: string[] = [];
  const mode = modeOf(leg);
  if (mode === "flight" || !mc) return reasons;
  const word = MODE_WORD[mode];
  if (!(possible ?? candidateModes(mc)).includes(mode)) reasons.push(`${label} is by ${word}, which is not a way anyone travels the ${Math.round(mc.km).toLocaleString("en-US")} km between ${mc.originAirport} and ${mc.destAirport}.`);
  const band = modeBand(mode, mc.km, mc.destCountry ?? mc.originCountry);
  const hours = leg.durationHours;
  if (hours !== null && Number.isFinite(hours)) {
    if (hours <= 0) reasons.push(`${label} has no positive duration.`);
    else if (hours < band.minHours * 0.9) reasons.push(`${label} by ${word} takes ${h1(hours)} h, faster than any ${word} over ${Math.round(mc.km)} km (at least ${h1(band.minHours)} h).`);
    else if (hours > band.maxHours * 1.1) reasons.push(`${label} by ${word} takes ${h1(hours)} h; ${Math.round(mc.km)} km by ${word} is about ${h1(band.typicalHours)} h and at most ${h1(band.maxHours)} h.`);
  } else if (requireTimes) reasons.push(`${label} by ${word} has no duration.`);
  if (requireTimes && mode !== "drive") {
    const who = (leg.operator ?? leg.airline ?? "").trim();
    if (!who || VAGUE_AIRLINE.test(who)) reasons.push(`${label} by ${word} names no operator ("${who || "none"}"); a real option names who runs it.`);
    if (!(leg.fromStation ?? "").trim() || !(leg.toStation ?? "").trim()) reasons.push(`${label} by ${word} does not say which station or terminal it leaves from and arrives at.`);
  }
  const dep = localMs(leg.departLocal);
  const arr = localMs(leg.arriveLocal);
  if (dep !== null && arr !== null && hours !== null) {
    const tzFrom = AIRPORTS[up(leg.from)]?.tz;
    const tzTo = AIRPORTS[up(leg.to)]?.tz;
    const elapsed = (arr - dep) / 3_600_000 - (tzFrom !== undefined && tzTo !== undefined ? tzTo - tzFrom : 0);
    if (Math.abs(elapsed - hours) > Math.max(CLOCK_SLACK_HOURS, hours * 0.25)) reasons.push(`${label} departure and arrival times are ${h1(elapsed)} h apart, but the journey is given as ${h1(hours)} h.`);
  }
  return reasons;
}

/** Train, coach, car or ferry in at least one direction: the same endpoints and dates as a flight, each leg by its own mode's rules. */
function checkGround(data: FlightData, ctx: FlightCheckContext): FlightVerdict {
  const reasons: string[] = [];
  const entry = up(ctx.entryAirport);
  const exit = up(ctx.exitAirport);
  const out = data.outbound;
  const back = data.inbound;
  // Endpoints are the same places whatever the mode: the codes stand for the city left and the city reached.
  if (!matchesOrigin(up(out.from), ctx)) reasons.push(`Outbound leaves from ${up(out.from) || "an unnamed place"}, but the trip starts at ${up(ctx.originAirport) || ctx.originCity}.`);
  // A train or a coach ends at a station, not at the route's airport: its end is right when the station it names (or
  // the place its code stands for) is in the same area as the trip's first or last base.
  const nearBy = (leg: Leg, end: "to" | "from", place: Point | null | undefined): boolean => {
    if (modeOf(leg) === "flight" || !usable(place)) return false;
    const at = (end === "to" ? leg.toPoint : leg.fromPoint) ?? findStation(end === "to" ? leg.toStation : leg.fromStation, place) ?? AIRPORTS[up(end === "to" ? leg.to : leg.from)] ?? null;
    return at ? distanceKm(at, place) <= 150 : !AIRPORTS[up(end === "to" ? leg.to : leg.from)];
  };
  if (entry && !matchesAirport(up(out.to), entry) && !nearBy(out, "to", ctx.entryPoint)) reasons.push(`Outbound arrives at ${up(out.to) || "an unnamed place"}, but the route arrives at ${entry}.`);
  if (exit && !matchesAirport(up(back.from), exit) && !nearBy(back, "from", ctx.exitPoint)) reasons.push(`Return leaves from ${up(back.from) || "an unnamed place"}, but the route departs from ${exit}.`);
  const originPoint = AIRPORTS[up(ctx.originAirport)] ?? null;
  const possible = possibleModes(ctx);
  reasons.push(...(modeOf(out) === "flight" ? checkLeg(out, "Outbound", originPoint, ctx.entryPoint ?? null) : checkGroundLeg(out, "Outbound", modeContext(ctx, "out"), !!ctx.requireTimes, possible)));
  reasons.push(...(modeOf(back) === "flight" ? checkLeg(back, "Return", ctx.exitPoint ?? null, originPoint) : checkGroundLeg(back, "Return", modeContext(ctx, "back"), !!ctx.requireTimes, possible)));
  // A drive leaves when the traveler likes: its times are optional. Everything else is dated like a flight.
  const driving = modeOf(out) === "drive" && modeOf(back) === "drive";
  reasons.push(...checkDates(data, driving ? { ...ctx, requireTimes: false } : ctx));
  const people = Math.max(1, Math.round(ctx.travelers));
  const amount = data.price.amount;
  const mc = modeContext(ctx, "out");
  const mode = modeOf(out);
  if (!Number.isFinite(amount) || amount <= 0) reasons.push("The fare is missing or not positive.");
  else if (mc && mode === modeOf(back) && mode !== "flight") {
    const band = modeBand(mode, mc.km, mc.destCountry ?? mc.originCountry);
    // A car is priced once for everyone in it; a seat is priced each.
    const each = mode === "drive" ? amount : data.price.basis === "per_person" ? amount : amount / people;
    const unit = mode === "drive" ? "for the car" : "per traveler";
    if (each < band.minFare * 0.6) reasons.push(`The ${MODE_WORD[mode]} fare works out at $${Math.round(each)} ${unit} for the round trip, below anything real over ${Math.round(mc.km)} km.`);
    else if (each > band.maxFare * 1.4) reasons.push(`The ${MODE_WORD[mode]} fare works out at $${Math.round(each).toLocaleString("en-US")} ${unit} for the round trip, which is not believable over ${Math.round(mc.km)} km.`);
  }
  return { ok: reasons.length === 0, reasons };
}

/** Every reason this itinerary is not believable for this trip. Empty = show it. */
export function checkFlight(data: FlightData, ctx: FlightCheckContext): FlightVerdict {
  // What the traveler ruled out is never offered, however sound the itinerary.
  const barred = wishViolation(data, ctx);
  if (barred) return { ok: false, reasons: [barred] };
  if (modeOf(data.outbound) !== "flight" || modeOf(data.inbound) !== "flight") return checkGround(data, ctx);
  const reasons: string[] = [];
  const entry = up(ctx.entryAirport);
  const exit = up(ctx.exitAirport);
  const out = data.outbound;
  const back = data.inbound;

  // (d) airports
  if (!matchesOrigin(up(out.from), ctx)) reasons.push(`Outbound leaves from ${up(out.from) || "an unnamed airport"}, but the trip starts at ${up(ctx.originAirport) || ctx.originCity}.`);
  if (entry && !matchesAirport(up(out.to), entry)) reasons.push(`Outbound lands at ${up(out.to) || "an unnamed airport"}, but the route arrives at ${entry}.`);
  if (exit && !matchesAirport(up(back.from), exit)) reasons.push(`Return leaves from ${up(back.from) || "an unnamed airport"}, but the route departs from ${exit}.`);
  if (!matchesOrigin(up(back.to), ctx)) reasons.push(`Return lands at ${up(back.to) || "an unnamed airport"}, but home is ${up(ctx.originAirport) || ctx.originCity}.`);

  const originPoint = AIRPORTS[up(ctx.originAirport)] ?? null;
  reasons.push(...checkLeg(out, "Outbound", originPoint, ctx.entryPoint ?? null));
  reasons.push(...checkLeg(back, "Return", ctx.exitPoint ?? null, originPoint));

  reasons.push(...checkDates(data, ctx));
  if (ctx.requireTimes) reasons.push(...checkConcrete(data));

  // (e) price
  const people = Math.max(1, Math.round(ctx.travelers));
  const amount = data.price.amount;
  const each = data.price.basis === "per_person" ? amount : amount / people;
  if (!Number.isFinite(amount) || amount <= 0) reasons.push("The fare is missing or not positive.");
  else if (each < FLIGHT_RULES.minFareUsd) reasons.push(`The fare works out at $${Math.round(each)} per traveler, below any real round-trip fare.`);
  else if (each > FLIGHT_RULES.maxFareUsd) reasons.push(`The fare works out at $${Math.round(each).toLocaleString("en-US")} per traveler, which is not believable.`);

  return { ok: reasons.length === 0, reasons };
}

export function flightCheckContext(brief: Brief, route: RouteData, said: string[] = []): FlightCheckContext {
  const first = route.bases[0];
  const last = route.bases[route.bases.length - 1];
  return {
    wish: travelWish(brief, said), noCar: noCar(brief),
    originAirport: brief.origin?.airport ?? null, originCity: brief.origin?.city ?? null, entryAirport: route.entryAirport, exitAirport: route.exitAirport,
    entryPoint: first ? { lat: first.lat, lng: first.lng } : null, exitPoint: last ? { lat: last.lat, lng: last.lng } : null,
    travelers: Math.max(1, brief.travelers.adults + brief.travelers.children),
    tripStart: brief.dates.start, tripEnd: brief.dates.end,
    // Demo data outside the bundled story may not carry a schedule; real research always must.
    requireTimes: !isMock() && !!brief.dates.start && !!brief.dates.end,
  };
}

/** Splits candidates into the ones to rank and the ones to drop, with the reasons for each drop. */
export function screenFlights<C extends { id: string; title: string; data: FlightData }>(cands: C[], ctx: FlightCheckContext): { kept: C[]; rejected: { id: string; title: string; reasons: string[] }[] } {
  const kept: C[] = [];
  const rejected: { id: string; title: string; reasons: string[] }[] = [];
  for (const c of cands) {
    const v = checkFlight(c.data, ctx);
    if (v.ok) kept.push(c);
    else rejected.push({ id: c.id, title: c.title, reasons: v.reasons });
  }
  return { kept, rejected };
}

/**
 * What the Flight Scout is told up front so it can check its own work: the great-circle distance, the expected
 * nonstop time and the limits every candidate must respect.
 */
export function flightBriefing(brief: Brief, route: RouteData, said: string[] = []): string[] {
  const ctx = flightCheckContext(brief, route, said);
  const origin = AIRPORTS[up(ctx.originAirport)] ?? null;
  const lines: string[] = [];
  const describe = (from: string, to: string, a: Point | null, b: Point | null): void => {
    const facts = flightFacts(a, b);
    if (!facts) return;
    const byStops = facts.maxHoursByStops.map((h, stops) => `${stops === 0 ? "nonstop" : `${stops} ${stops === 1 ? "stop" : "stops"}`} at most ${h} h`).join(", ");
    lines.push(`${ROUTE_CHECK_PREFIX} ${from} to ${to} is ${facts.km.toLocaleString("en-US")} km great-circle, about ${facts.nonstopHours} h nonstop. Believable total durations: at least ${facts.minHours} h; ${byStops}. At most ${facts.maxStops} ${facts.maxStops === 1 ? "stop" : "stops"}; a connection may add no more than ${Math.round((facts.detourLimit - 1) * 100)}% to the distance.`);
  };
  const from = up(ctx.originAirport) || ctx.originCity || "home";
  const entry = AIRPORTS[up(ctx.entryAirport)] ?? (usable(ctx.entryPoint) ? ctx.entryPoint : null);
  const exit = AIRPORTS[up(ctx.exitAirport)] ?? (usable(ctx.exitPoint) ? ctx.exitPoint : null);
  describe(from, up(ctx.entryAirport), origin, entry);
  if (up(ctx.exitAirport) !== up(ctx.entryAirport)) describe(up(ctx.exitAirport), from, exit, origin);
  if (brief.dates.start && brief.dates.end) {
    lines.push(`${ROUTE_CHECK_PREFIX} the trip's dates are the nights at the destination. The outbound flight must LAND on ${brief.dates.start} local time (leave home a day or two earlier when the journey crosses midnight or the date line) and the return must DEPART on ${brief.dates.end}. Give local departure and arrival times for both directions; an itinerary without them is rejected.`);
  }
  const modes = modesFor(ctx);
  const mc = modeContext(ctx);
  if (mc && modes.some((m) => m !== "flight")) {
    const people = Math.max(1, Math.round(ctx.travelers));
    const each = modes.filter((m): m is Exclude<TravelMode, "flight"> => m !== "flight").map((m) => {
      const b = modeBand(m, mc.km, mc.destCountry ?? mc.originCountry);
      return `${m}: about ${b.typicalHours} h each way (believable ${b.minHours}-${b.maxHours} h), round trip $${b.minFare}-$${b.maxFare} ${m === "drive" ? "for the car" : "per traveler"}`;
    });
    const lead = modes[0] !== "flight" ? `Lead with ${modes[0]}; ${modes.includes("flight") ? "include a flight only if people really fly this" : "do not offer a flight"}.` : "A flight leads; include one ground option if it is a real alternative.";
    if (ctx.wish?.noFly) lines.push(`${ROUTE_CHECK_PREFIX} the traveler will NOT fly. Offer only ${modes.join(", ")}. A flight in either direction is rejected.`);
    lines.push(`${ROUTE_CHECK_PREFIX} getting there is not only by air on this route (${Math.round(mc.km).toLocaleString("en-US")} km). Research these ways, most sensible first: ${modes.join(", ")}. ${each.join("; ")}. ${lead} The party is ${people}: seats are priced each, a car once for everyone.`);
  }
  lines.push(`${ROUTE_CHECK_PREFIX} outbound must run ${from} to ${up(ctx.entryAirport)} and the return ${up(ctx.exitAirport)} to ${from} (another airport of the same city is fine). Fares outside $${FLIGHT_RULES.minFareUsd}-$${FLIGHT_RULES.maxFareUsd.toLocaleString("en-US")} per traveler are rejected.`);
  return lines;
}
