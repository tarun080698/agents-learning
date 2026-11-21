import { costTier } from "./costs";

/**
 * Getting there is not always a flight. For a pair of places this says which ways of travelling are worth researching
 * (by distance, country and a few well-known corridors), what a believable journey time and fare look like for each,
 * and how long before departure a traveler has to be at the station, terminal or airport.
 */
export type TravelMode = "flight" | "train" | "coach" | "drive" | "ferry";
export const TRAVEL_MODES: readonly TravelMode[] = ["flight", "train", "coach", "drive", "ferry"];

/** Countries with a high-speed rail network that joins their main cities. */
export const FAST_RAIL = new Set(["JP", "FR", "ES", "IT", "DE", "CN", "KR", "TW", "GB", "BE", "NL", "CH", "AT"]);
/** Countries where an intercity train is an ordinary choice even without high-speed lines. */
const RAIL = new Set([...FAST_RAIL, "IN", "US", "CA", "PT", "SE", "NO", "DK", "FI", "PL", "CZ", "HU", "IE", "RU", "TH", "VN", "MY", "LK", "TR", "MA", "EG", "AU", "NZ"]);
/** Island or strait crossings where a ferry is how people go (airport pairs, either direction). */
const FERRY_PAIRS: [string, string][] = [["ATH", "JTR"], ["ATH", "JMK"], ["ATH", "HER"], ["DPS", "LOP"], ["HKG", "MFM"], ["NAP", "PMO"], ["BCN", "PMI"], ["HEL", "TLL"], ["CPH", "OSL"], ["SEA", "YYJ"], ["AKL", "WLG"]];
/** Corridors with a fast direct train across a border (the Channel Tunnel and its neighbours). */
const RAIL_PAIRS: [string, string][] = [["LHR", "CDG"], ["LHR", "BRU"], ["LHR", "AMS"], ["CDG", "BRU"], ["CDG", "AMS"], ["BRU", "AMS"], ["CDG", "GVA"], ["CDG", "ZRH"], ["CDG", "BCN"], ["VIE", "BUD"], ["VIE", "PRG"], ["ZRH", "MXP"], ["CPH", "ARN"], ["SIN", "KUL"]];
const pairIn = (list: [string, string][], a: string, b: string): boolean => list.some(([x, y]) => (x === a && y === b) || (x === b && y === a));

export interface ModeContext { km: number; originCountry: string | null; destCountry: string | null; originAirport?: string | null; destAirport?: string | null }

/**
 * The ways worth researching for this pair, most sensible first. Under about 500 km a train, a coach or the car
 * comes before a flight (and under 250 km a flight is not offered at all); between 500 and 900 km the train stays in
 * where the country has fast rail or the corridor is known for it, and an overnight coach or train where those are
 * usual; beyond that it is a flight. A ferry is offered on the crossings where it is the usual way.
 */
export function candidateModes(c: ModeContext): TravelMode[] {
  const a = (c.originAirport ?? "").toUpperCase(), b = (c.destAirport ?? "").toUpperCase();
  const same = !!c.originCountry && c.originCountry === c.destCountry;
  const corridor = pairIn(RAIL_PAIRS, a, b);
  const rail = corridor || (same && RAIL.has(c.originCountry ?? ""));
  const fast = corridor || (same && FAST_RAIL.has(c.originCountry ?? ""));
  const land = same || corridor || (c.km < 700 && !!c.originCountry && !!c.destCountry);
  const out: TravelMode[] = [];
  if (pairIn(FERRY_PAIRS, a, b)) out.push("ferry");
  if (!land && out.length === 0) return ["flight"];
  if (c.km < 250) { if (rail) out.push("train"); out.push("drive", "coach"); }
  else if (c.km <= 500) { if (rail) out.push("train"); out.push("coach", "drive", "flight"); }
  else if (c.km <= 900) { out.push("flight"); if (rail) out.push("train"); if (fast || costTier(c.originCountry) === "low") out.push("coach"); if (c.km <= 700) out.push("drive"); }
  else { out.push("flight"); if (fast && c.km <= 1_400) out.push("train"); }
  return [...new Set(out)];
}

/** True when the first choice for this pair is not a flight. */
export const groundFirst = (c: ModeContext): boolean => candidateModes(c)[0] !== "flight";

export interface ModeBand { minHours: number; maxHours: number; typicalHours: number; /** Round trip, per traveler (per car for a drive), USD. */ minFare: number; maxFare: number }

/**
 * A believable one-way journey time and round-trip fare for a mode over this distance (straight-line km). Bands are
 * wide on purpose: they exist to throw out the impossible (a 40-minute train over 400 km, a $3 coach, a $2,000 one),
 * not to price the trip. Train speeds follow the country (fast rail or not); a drive is priced per car (fuel and tolls).
 */
export function modeBand(mode: Exclude<TravelMode, "flight">, km: number, country: string | null): ModeBand {
  const tier = costTier(country);
  const k = tier === "high" ? 1 : tier === "medium" ? 0.6 : 0.25;
  const road = km * 1.3;
  const r1 = (n: number): number => Math.round(n * 10) / 10;
  // Typical speeds are slower where roads and lines are (an Indian express averages 60 km/h, an American regional 95).
  const pace = tier === "low" ? 0.65 : 1;
  if (mode === "train") {
    const fast = FAST_RAIL.has((country ?? "").toUpperCase());
    const rail = km * 1.25;
    return { minHours: r1(rail / (fast ? 300 : 160)), maxHours: r1(rail / 38 + 1.5), typicalHours: r1(rail / ((fast ? 170 : 95) * pace) + 0.2), minFare: Math.max(2, Math.round(rail * 2 * 0.012 * k)), maxFare: Math.round(60 + rail * 2 * 1.1 * Math.max(k, 0.35)) };
  }
  if (mode === "coach") return { minHours: r1(road / 100), maxHours: r1(road / 32 + 1.5), typicalHours: r1(road / (85 * pace) + 0.3), minFare: Math.max(2, Math.round(road * 2 * 0.01 * k)), maxFare: Math.round(30 + road * 2 * 0.3 * Math.max(k, 0.35)) };
  if (mode === "drive") return { minHours: r1(road / 110), maxHours: r1(road / 40 + 1), typicalHours: r1(road / (95 * pace) + 0.2), minFare: Math.max(3, Math.round(road * 2 * 0.04 * k)), maxFare: Math.round(120 + road * 2 * 0.9 * Math.max(k, 0.4)) };
  return { minHours: r1(km / 70), maxHours: r1(km / 12 + 2), typicalHours: r1(km / 32 + 0.5), minFare: Math.max(3, Math.round(km * 2 * 0.03 * k)), maxFare: Math.round(60 + km * 2 * 1.2 * Math.max(k, 0.4)) };
}

/**
 * Minutes a traveler needs at each end: how long before departure to be there, and how long from arriving to walking
 * out (immigration and bags for a flight, the platform for a train, nothing for a car).
 */
export const MODE_BUFFER: Record<TravelMode, { before: number; after: number; longBefore?: number }> = {
  flight: { before: 135, after: 60, longBefore: 180 },
  train: { before: 25, after: 10 },
  coach: { before: 20, after: 10 },
  ferry: { before: 40, after: 15 },
  drive: { before: 0, after: 0 },
};

/** Hours added to the ride itself to compare modes door to door (both ends, plus getting to and from the terminal). */
export function doorToDoorOverheadHours(mode: TravelMode): number {
  return mode === "flight" ? 4 : mode === "ferry" ? 1.75 : mode === "train" ? 1.25 : mode === "coach" ? 1.1 : 0.25;
}

export const MODE_WORD: Record<TravelMode, string> = { flight: "flight", train: "train", coach: "coach", drive: "drive", ferry: "ferry" };
export const modeOf = (leg: { mode?: TravelMode | null } | null | undefined): TravelMode => leg?.mode ?? "flight";

/* ------------------------------------------------------------------ */
/* Getting around once there                                            */
/* ------------------------------------------------------------------ */

export type LocalMode = "walk" | "transit" | "ride" | "bike";
export interface LocalTransport { title: string; detail: string; /** How legs too long to walk are labelled on the day plan. */ rideMode: Exclude<LocalMode, "walk">; apps: string[] }

const METRO_CITIES = /\b(new york|boston|chicago|washington|san francisco|london|paris|berlin|madrid|barcelona|rome|milan|lisbon|amsterdam|vienna|prague|budapest|stockholm|copenhagen|tokyo|osaka|kyoto|seoul|singapore|hong kong|taipei|bangkok|delhi|mumbai|shanghai|beijing|sydney|melbourne|toronto|montreal|mexico city|istanbul|dubai|kuala lumpur)\b/i;
const RIDE_APPS: Record<string, string[]> = {
  US: ["Uber", "Lyft"], CA: ["Uber", "Lyft"], GB: ["Uber", "Bolt", "FREE NOW"], FR: ["Uber", "Bolt", "G7"], ES: ["Cabify", "Uber", "FREE NOW"], PT: ["Bolt", "Uber"], IT: ["FREE NOW", "itTaxi"], DE: ["FREE NOW", "Uber", "Bolt"],
  IN: ["Uber", "Ola"], VN: ["Grab", "Xanh SM"], TH: ["Grab", "Bolt"], ID: ["Grab", "Gojek"], MY: ["Grab"], SG: ["Grab", "Gojek"], PH: ["Grab"], JP: ["GO", "Uber"], KR: ["Kakao T"], AU: ["Uber", "DiDi"], MX: ["Uber", "DiDi"], BR: ["Uber", "99"],
  AE: ["Careem", "Uber"], TR: ["BiTaksi", "Uber"], EG: ["Uber", "Careem"], ZA: ["Uber", "Bolt"],
};
const TWO_WHEELS = new Set(["VN", "TH", "ID", "IN", "LK", "KH", "LA", "PH", "GR", "IT"]);

/**
 * A short, honest recommendation for getting around one base, sized to the party: two adults ride transit where
 * there is a network worth using and hail a car elsewhere; four or more, or anyone with children, pre-book a car or
 * a van for the longer hops. Written from the kind of place it is, never from a venue.
 */
export function localTransport(base: { name: string }, country: string | null, party: { adults: number; children: number }, o: { transportApps?: string[]; beach?: boolean } = {}): LocalTransport {
  const iso = (country ?? "").toUpperCase();
  const apps = o.transportApps && o.transportApps.length > 0 ? o.transportApps : RIDE_APPS[iso] ?? [];
  const big = party.adults + party.children >= 4 || party.children > 0;
  const metro = METRO_CITIES.test(base.name);
  const hail = apps.length > 0 ? `${apps.slice(0, 2).join(" or ")}` : "a metered taxi from a rank or your stay";
  const twoWheels = !big && TWO_WHEELS.has(iso) && !metro;
  let detail: string;
  let rideMode: LocalTransport["rideMode"];
  if (big) {
    rideMode = "ride";
    detail = `With ${party.adults + party.children} of you${party.children > 0 ? ", children included" : ""}, one car is simpler than seats each: pre-book a car or van with a driver for the longer hops and the airport or station run (ask your stay; fix the price first), and use ${hail} for short rides.${metro ? " The metro is fine for one or two central hops outside rush hour." : ""} The centre itself is best on foot.`;
  } else if (metro) {
    rideMode = "transit";
    detail = `${base.name} has a transit network worth using: get the reloadable card or tap a contactless bank card on the metro and buses, and keep ${hail} for late nights and awkward corners. Most of the centre is walkable between stops.`;
  } else {
    rideMode = twoWheels ? "bike" : "ride";
    detail = `${base.name} is small enough to walk in the centre. For anything further, use ${hail}${twoWheels ? "; a bicycle from your stay (often free) covers the flat stretches, and a scooter only if you hold a licence that covers it and your insurance says so" : ""}. Agree the fare before you get in when there is no meter.`;
  }
  return { title: `Getting around ${base.name}`, detail, rideMode, apps };
}
