export interface Point { lat: number; lng: number }

const EARTH_RADIUS_KM = 6371;

/** Great-circle distance in kilometres. */
export function haversineKm(a: Point, b: Point): number {
  const toRad = (d: number): number => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Under this distance people walk. */
export const WALK_MAX_KM = 1.2;
/** A leg this short is inside a town (slow streets); a longer one is mostly open road. */
const TOWN_LEG_KM = 8;

/** Roads are longer than the straight line: about 1.4 times in a town, 1.6 on longer legs (ring roads, rivers, bays to go round). */
export const DETOUR = { urban: 1.4, far: 1.6 } as const;
/** Door-to-door road speeds: slow streets in town, open road beyond. */
const TOWN_KMH = 30.8;
const ROAD_KMH = 50;

/**
 * Door-to-door minutes between two points by how people really move, when nothing was measured: on foot under
 * `walkMaxKm` (5 km/h); otherwise by car or transit over the road distance (the straight line times a detour factor:
 * 1.4 in town, 1.6 beyond 8 km), at town or open-road speed, plus 10 minutes to get going and arrive.
 */
export function modeTravelMinutes(a: Point, b: Point, walkMaxKm: number = WALK_MAX_KM): number {
  const km = haversineKm(a, b);
  if (km < walkMaxKm) return Math.max(3, Math.round((km / 5) * 60));
  const far = km > TOWN_LEG_KM;
  return Math.round(((km * (far ? DETOUR.far : DETOUR.urban)) / (far ? ROAD_KMH : TOWN_KMH)) * 60 + 10);
}

/**
 * Road minutes the host measured between pairs of points (a routing service, in real mode), keyed by `pairKey`.
 * Facts about the map, not about a trip: each trip stores its own pairs and they are remembered here when it is loaded,
 * so the solver, the meal settling and the view all read the same minutes. Empty in demo mode and in tests.
 */
const MEASURED = new Map<string, number>();
const MAX_REMEMBERED = 40_000;
export const pairKey = (a: Point, b: Point): string => `${a.lat.toFixed(4)},${a.lng.toFixed(4)}|${b.lat.toFixed(4)},${b.lng.toFixed(4)}`;
export function rememberTravel(pairs: Record<string, number> | null | undefined): void {
  if (!pairs) return;
  for (const [k, v] of Object.entries(pairs)) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) continue;
    if (MEASURED.size >= MAX_REMEMBERED && !MEASURED.has(k)) MEASURED.delete(MEASURED.keys().next().value as string);
    MEASURED.set(k, v);
  }
}
export const forgetTravel = (): void => MEASURED.clear();
/** A measured drive is kerb to kerb: add finding the car or the stop at each end. */
const measuredDoorToDoor = (minutes: number): number => Math.round(minutes * 1.1 + 6);

/**
 * Door-to-door minutes between two stops: a walk under `walkMaxKm`; otherwise the measured road time when the host
 * measured this pair, else the estimate from the straight line and a detour factor (see modeTravelMinutes).
 */
export function travelMinutes(a: Point, b: Point, walkMaxKm: number = WALK_MAX_KM): number {
  if (haversineKm(a, b) < walkMaxKm) return modeTravelMinutes(a, b, walkMaxKm);
  const measured = MEASURED.get(pairKey(a, b)) ?? MEASURED.get(pairKey(b, a));
  return measured !== undefined ? measuredDoorToDoor(measured) : modeTravelMinutes(a, b, walkMaxKm);
}

/** The travel model every part of the day plan uses when the caller gives none. */
export function defaultTravelMinutes(a: Point, b: Point): number {
  return travelMinutes(a, b);
}

/** How a leg of this length is made, for the label between two stops. */
export function legMode(km: number, walkMaxKm: number = WALK_MAX_KM): "walk" | "ride" {
  return km < walkMaxKm ? "walk" : "ride";
}

/** Walking estimate at 4.8 km/h, used when a stay has no walkMinToCenter. */
export function walkMinutes(a: Point, b: Point): number {
  return Math.round((haversineKm(a, b) / 4.8) * 60);
}
