import type { DestinationPack } from "@trip/protocol";
import { DUEL_BANK, type DuelSpec } from "./duels";
import { VIETNAM_PHOTOS, vietnam } from "./packs/vietnam";
import { registerPlaceNames } from "./places";

export { DUEL_BANK, type DuelSpec };
export { VIETNAM_PHOTOS };

interface PackEntry { pack: DestinationPack; aliases: string[] }

const PACKS: PackEntry[] = [
  { pack: vietnam, aliases: ["viet nam", "vietnamese", "saigon", "hcmc", "ha noi", "halong", "ha long", "danang", "hoian", "mekong", "sa pa", "can tho", "phu quoc"] },
];

/** Lowercase, strip diacritics and punctuation, collapse whitespace. */
export function normalizeQuery(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function terms(entry: PackEntry): string[] {
  const { pack } = entry;
  const names = [pack.id, pack.destination, pack.country, ...entry.aliases, ...pack.bases.map((b) => b.name), ...pack.bases.map((b) => b.id)];
  const out = new Set<string>();
  for (const n of names) {
    const norm = normalizeQuery(n);
    if (norm.length >= 3) out.add(norm);
    // "Mekong Delta (Can Tho)" should also match on its plain first part.
    const head = normalizeQuery(n.replace(/\(.*\)/, ""));
    if (head.length >= 3) out.add(head);
  }
  return [...out];
}

const INDEX = PACKS.map((entry) => ({ pack: entry.pack, terms: terms(entry) }));
// Pack destinations and bases are place names in their own right ("Hoi An", "Ha Long Bay").
for (const { pack } of PACKS) registerPlaceNames([pack.destination, pack.country, ...pack.bases.map((b) => b.name), ...pack.bases.map((b) => b.name.replace(/\s*\(.*\)/, ""))]);

/** Synchronous lookup in bundled packs by free-text destination ("Vietnam", "vietnam trip", "Hoi An"). */
export function findPack(query: string): DestinationPack | null {
  const q = ` ${normalizeQuery(query)} `;
  if (q.trim().length === 0) return null;
  for (const { pack, terms: ts } of INDEX) {
    if (ts.some((t) => q.includes(` ${t} `))) return pack;
  }
  return null;
}

export function getPack(id: string): DestinationPack | null {
  return PACKS.find((p) => p.pack.id === id)?.pack ?? null;
}

export function listPacks(): { id: string; destination: string; country: string; version: number }[] {
  return PACKS.map(({ pack }) => ({ id: pack.id, destination: pack.destination, country: pack.country, version: pack.version }));
}

export {
  AIRPORTS, FLIGHT_RULES, METRO_AIRPORTS, ROUTE_CHECK_PREFIX, airportOf, airportTransferMinutes, detourLimitFor, detourRatio, distanceKm, durationBand, flightFacts,
  maxStopsFor, metroAirports, nearestAirport, nonstopHours, sameMetro, type Airport, type Point,
} from "./airports";
export { cleanPlaceName, findPlaceMentions, locatePlace, normalizePlace, reconcileOrigin, resolveOrigin, type LocatedPlace, type OriginRef, type PlaceMention } from "./places";
export { budgetSteps, costTier, currencyOf, fareAllowance, levelForCap, nightlyBand, nightlyBandForCap, tripCostEstimate, type CostTier, type TripWhere } from "./costs";
export { coverSignatures, matchAllMeals, matchMeals, mealSlotsOf, cuisineOf, reasonAgrees, shutAt, suitsDiet, headCost, type Table, type MealSlot, type Match, type MatchOptions, type SignatureDish } from "./dining";
export { LONG_STOP_MIN, MAX_WAYPOINTS, MIN_WAYPOINTS, cleanWaypoints, describeStop, descriptionOk, fallbackDescription, isFixedFormat, isGenericStop, isNamedThing, isOpenEnded, lacksWaypoints, needsWaypoints, type Waypoint } from "./quality";
export { FAST_RAIL, MODE_BUFFER, MODE_WORD, TRAVEL_MODES, candidateModes, doorToDoorOverheadHours, groundFirst, localTransport, modeBand, modeOf, type LocalMode, type LocalTransport, type ModeBand, type ModeContext, type TravelMode } from "./modes";
export { STATIONS, findStation, stationsNear, type Station } from "./stations";
export { airWording, allowedModes, fitToWay, noCar, travelWish, travelWishOf, wayMismatches, type TravelWish, type WayFacts } from "./way";
