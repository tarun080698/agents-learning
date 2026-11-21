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

/** Door-to-door estimate when no routing data is available: 25 km/h average plus 10 min overhead, never under 10 min. */
export function defaultTravelMinutes(a: Point, b: Point): number {
  return Math.max(10, Math.round((haversineKm(a, b) / 25) * 60 + 10));
}

/** Walking estimate at 4.8 km/h, used when a stay has no walkMinToCenter. */
export function walkMinutes(a: Point, b: Point): number {
  return Math.round((haversineKm(a, b) / 4.8) * 60);
}
