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

/**
 * Door-to-door minutes between two points by how people really move: on foot under 1.2 km (5 km/h); otherwise by
 * car or transit at 22 km/h inside a town and 35 km/h on longer legs, plus 10 minutes to get going and arrive.
 */
export function modeTravelMinutes(a: Point, b: Point): number {
  const km = haversineKm(a, b);
  if (km < WALK_MAX_KM) return Math.max(3, Math.round((km / 5) * 60));
  return Math.round((km / (km <= TOWN_LEG_KM ? 22 : 35)) * 60 + 10);
}

/** Door-to-door estimate when no routing data is available (see modeTravelMinutes). */
export function defaultTravelMinutes(a: Point, b: Point): number {
  return modeTravelMinutes(a, b);
}

/** Walking estimate at 4.8 km/h, used when a stay has no walkMinToCenter. */
export function walkMinutes(a: Point, b: Point): number {
  return Math.round((haversineKm(a, b) / 4.8) * 60);
}
