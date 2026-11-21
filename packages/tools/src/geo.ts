import type { LatLng } from "@trip/protocol";

const R_KM = 6371.0088;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in kilometres. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type TravelMode = "DRIVE" | "WALK" | "BICYCLE" | "TWO_WHEELER" | "TRANSIT";

/** Speed in km/h, a factor for real roads being longer than the straight line, and fixed minutes for starting and stopping. */
const ESTIMATE: Record<TravelMode, { kmh: number; detour: number; overheadMin: number }> = {
  DRIVE: { kmh: 32, detour: 1.3, overheadMin: 5 },
  TWO_WHEELER: { kmh: 28, detour: 1.3, overheadMin: 3 },
  TRANSIT: { kmh: 20, detour: 1.35, overheadMin: 10 },
  BICYCLE: { kmh: 14, detour: 1.25, overheadMin: 2 },
  WALK: { kmh: 4.8, detour: 1.25, overheadMin: 0 },
};

/** Travel-time estimate from distance alone, used when the Routes API is unavailable. */
export function estimateMinutes(a: LatLng, b: LatLng, mode: TravelMode = "DRIVE"): number {
  const km = haversineKm(a, b);
  if (km < 0.02) return 0;
  const e = ESTIMATE[mode];
  return Math.max(1, Math.round(((km * e.detour) / e.kmh) * 60 + e.overheadMin));
}

export const isLatLng = (p: unknown): p is LatLng =>
  !!p && typeof p === "object" && Number.isFinite((p as LatLng).lat) && Number.isFinite((p as LatLng).lng) && Math.abs((p as LatLng).lat) <= 90 && Math.abs((p as LatLng).lng) <= 180;
