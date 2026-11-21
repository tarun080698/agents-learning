import type { MapFeature } from "@trip/protocol";

export type PinFeature = Extract<MapFeature, { kind: "pin" }>;
export type PathFeature = Extract<MapFeature, { kind: "path" }>;
export interface Bounds { minLat: number; maxLat: number; minLng: number; maxLng: number }
export interface Pt { lat: number; lng: number }

/**
 * The way in is not always a flight. The engine draws it as one "flight" path and one "airport" pin whatever the
 * mode; when the traveler goes by train, coach, car or ferry those two are re-read here: the path becomes a line
 * along the ground (its id says which mode), the pin becomes the station it arrives at, and a drive has no
 * terminal at all. Ids carry the mode so both map renderers and the pin can tell without a wider contract.
 */
const GROUND = /^ground:(train|coach|drive|ferry):/;
export type GroundMode = "train" | "coach" | "drive" | "ferry";
export const groundModeOf = (id: string): GroundMode | null => (GROUND.exec(id)?.[1] as GroundMode | undefined) ?? null;

export function withJourney(features: MapFeature[], journey: { mode: GroundMode; arrives: string } | null | undefined): MapFeature[] {
  if (!journey) return features;
  const out: MapFeature[] = [];
  for (const f of features) {
    if (f.kind === "path" && f.role === "flight") out.push({ ...f, id: `ground:${journey.mode}:${f.id}` });
    else if (f.kind === "pin" && f.role === "airport") { if (journey.mode !== "drive") out.push({ ...f, id: `ground:${journey.mode}:${f.id}`, label: journey.arrives }); }
    else out.push(f);
  }
  return out;
}

export const pinsOf = (features: MapFeature[]): PinFeature[] => features.filter((f): f is PinFeature => f.kind === "pin");
export const pathsOf = (features: MapFeature[]): PathFeature[] => features.filter((f): f is PathFeature => f.kind === "path");

/** Changes only when the set of things on the map changes, so the camera refits on real changes only. */
export function featureSignature(features: MapFeature[]): string {
  return features.map((f) => (f.kind === "pin" ? `${f.id}:${f.role}` : `${f.id}:${f.points.length}`)).join("|");
}

/**
 * What the camera should frame: the destination, not the whole journey. Long-haul flight arcs and the home
 * airport are drawn but do not pull the view out to the whole planet.
 */
export function focusPoints(features: MapFeature[]): Pt[] {
  const pins = pinsOf(features);
  const paths = pathsOf(features);
  const local: Pt[] = [
    ...pins.filter((p) => p.role !== "airport"),
    ...paths.filter((p) => p.role !== "flight").flatMap((p) => p.points),
  ];
  if (local.length > 0) {
    // Airports near the action (the arrival airport) belong in frame; far ones do not. While the map holds only
    // a base or two the airport is most of the story, so the reach is generous; once the days are on it, a
    // city-sized trip stays zoomed on the city instead of shrinking every stop into one blob beside a far airport.
    const b = boundsOf(local);
    const extent = Math.max(b.maxLat - b.minLat, b.maxLng - b.minLng);
    const span = Math.max(extent, local.length <= 3 ? 0.4 : 0.12);
    for (const a of pins.filter((p) => p.role === "airport")) {
      if (a.lat > b.minLat - span && a.lat < b.maxLat + span && a.lng > b.minLng - span && a.lng < b.maxLng + span) local.push(a);
    }
    return local;
  }
  if (pins.length > 0) return pins;
  const last = paths.flatMap((p) => p.points.slice(-1));
  return last;
}

export function boundsOf(points: Pt[]): Bounds {
  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  if (points.length === 0) return { minLat: -20, maxLat: 40, minLng: -30, maxLng: 60 };
  const MIN = 0.04; // never zoom closer than a few kilometres
  if (maxLat - minLat < MIN) { const c = (maxLat + minLat) / 2; minLat = c - MIN / 2; maxLat = c + MIN / 2; }
  if (maxLng - minLng < MIN) { const c = (maxLng + minLng) / 2; minLng = c - MIN / 2; maxLng = c + MIN / 2; }
  return { minLat, maxLat, minLng, maxLng };
}

export interface Projection { x: (lng: number) => number; y: (lat: number) => number; kmPerPx: number }

/** Equirectangular fit of `bounds` into a w x h box with padding. Plenty for a region-sized schematic. */
export function fitProjection(bounds: Bounds, w: number, h: number, pad: { top: number; right: number; bottom: number; left: number }): Projection {
  const midLat = (bounds.minLat + bounds.maxLat) / 2;
  const k = Math.cos((midLat * Math.PI) / 180);
  const dLng = (bounds.maxLng - bounds.minLng) * k;
  const dLat = bounds.maxLat - bounds.minLat;
  const innerW = Math.max(40, w - pad.left - pad.right);
  const innerH = Math.max(40, h - pad.top - pad.bottom);
  const scale = Math.min(innerW / dLng, innerH / dLat);
  const offX = pad.left + (innerW - dLng * scale) / 2;
  const offY = pad.top + (innerH - dLat * scale) / 2;
  return {
    x: (lng) => offX + (lng - bounds.minLng) * k * scale,
    y: (lat) => offY + (bounds.maxLat - lat) * scale,
    kmPerPx: 111.32 / scale,
  };
}

/** A soft curve through screen points (Catmull-Rom to cubic Bézier). */
export function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return "";
  const first = pts[0]!;
  if (pts.length === 1) return `M${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  let d = `M${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    const t = 0.18;
    const c1 = { x: p1.x + (p2.x - p0.x) * t, y: p1.y + (p2.y - p0.y) * t };
    const c2 = { x: p2.x - (p3.x - p1.x) * t, y: p2.y - (p3.y - p1.y) * t };
    d += ` C${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export function niceScaleKm(kmPerPx: number, maxPx: number): { km: number; px: number } {
  const target = kmPerPx * maxPx;
  const steps = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000];
  let km = steps[0]!;
  for (const s of steps) if (s <= target) km = s;
  return { km, px: km / kmPerPx };
}

export type LabelSide = "right" | "left" | "top" | "bottom" | "hidden";
interface Rect { x0: number; y0: number; x1: number; y1: number }
const hit = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const ROLE_PRIORITY: Record<PinFeature["role"], number> = { stay: 0, base: 1, airport: 2, candidate: 3, dining: 5, activity: 6 };

/**
 * Greedy label placement: important pins claim a side first; a label that would cover another pin or label
 * tries the other sides and, failing that, stays hidden until hovered.
 */
export function layoutLabels(pins: { pin: PinFeature; x: number; y: number }[], box?: { w: number; h: number }): Record<string, LabelSide> {
  const out: Record<string, LabelSide> = {};
  const taken: Rect[] = pins.map(({ x, y }) => ({ x0: x - 12, y0: y - 12, x1: x + 12, y1: y + 12 }));
  const ordered = [...pins].filter((p) => ROLE_PRIORITY[p.pin.role] < 5).sort((a, b) => ROLE_PRIORITY[a.pin.role] - ROLE_PRIORITY[b.pin.role]);
  for (const { pin, x, y } of ordered) {
    const lw = Math.min(150, pin.label.length * 6.4 + 14);
    const lh = 19;
    const rects: Record<Exclude<LabelSide, "hidden">, Rect> = {
      right: { x0: x + 17, y0: y - lh / 2, x1: x + 17 + lw, y1: y + lh / 2 },
      left: { x0: x - 17 - lw, y0: y - lh / 2, x1: x - 17, y1: y + lh / 2 },
      bottom: { x0: x - lw / 2, y0: y + 16, x1: x + lw / 2, y1: y + 16 + lh },
      top: { x0: x - lw / 2, y0: y - 16 - lh, x1: x + lw / 2, y1: y - 16 },
    };
    const order: Exclude<LabelSide, "hidden">[] = box && x > box.w * 0.66 ? ["left", "right", "bottom", "top"] : ["right", "left", "bottom", "top"];
    let placed: LabelSide = "hidden";
    for (const side of order) {
      const r = rects[side];
      if (box && (r.x0 < 4 || r.x1 > box.w - 4 || r.y0 < 4 || r.y1 > box.h - 4)) continue;
      // ignore this pin's own body when testing
      if (taken.some((t) => hit(t, r) && !(Math.abs((t.x0 + t.x1) / 2 - x) < 0.5 && Math.abs((t.y0 + t.y1) / 2 - y) < 0.5 && t.x1 - t.x0 === 24))) continue;
      placed = side;
      taken.push(r);
      break;
    }
    out[pin.id] = placed;
  }
  return out;
}
