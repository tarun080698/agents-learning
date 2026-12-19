import type { PostDetail, PostSummary, VerifiedLevel } from "@trip/protocol";
import { AIRPORT_HINTS } from "../../lib/airports";
import { formatMoney } from "../../lib/money";

/*
 * Pure helpers for the share kit: geography, layout maths, text fitting and the words on the cards.
 * Nothing in here touches the DOM, so all of it runs (and is tested) under Node.
 */

export interface LatLng { lat: number; lng: number }
export interface XY { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }

const RAD = Math.PI / 180;
const EARTH_KM = 6371;

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const clamp01 = (v: number): number => clamp(v, 0, 1);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
/** Where `t` sits between `a` and `b`, clamped to 0..1. */
export const span = (t: number, a: number, b: number): number => (b <= a ? (t >= b ? 1 : 0) : clamp01((t - a) / (b - a)));

export const ease = {
  outCubic: (t: number): number => 1 - (1 - clamp01(t)) ** 3,
  inOutCubic: (t: number): number => { const x = clamp01(t); return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2; },
  outQuint: (t: number): number => 1 - (1 - clamp01(t)) ** 5,
  /** Overshoots then settles: pins dropping onto the map. */
  outBack: (t: number, s = 1.7): number => { const x = clamp01(t) - 1; return 1 + (s + 1) * x * x * x + s * x * x; },
};

/* ------------------------------------------------------------------ geography */

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing from `a` to `b`, degrees clockwise from north (0..360). */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const φ1 = a.lat * RAD, φ2 = b.lat * RAD, Δλ = (b.lng - a.lng) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

/** Points along the great circle from `a` to `b` (inclusive), for drawing a flight the way it is flown. */
export function greatCircle(a: LatLng, b: LatLng, n = 48): LatLng[] {
  const φ1 = a.lat * RAD, λ1 = a.lng * RAD, φ2 = b.lat * RAD, λ2 = b.lng * RAD;
  const d = haversineKm(a, b) / EARTH_KM;
  if (d < 1e-9) return [a, b];
  const out: LatLng[] = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
    const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
    const z = A * Math.sin(φ1) + B * Math.sin(φ2);
    out.push({ lat: Math.atan2(z, Math.sqrt(x * x + y * y)) / RAD, lng: Math.atan2(y, x) / RAD });
  }
  return out;
}

/** Web Mercator in radians: x east, y south (screen-down), so north is up once scaled. */
export function mercator(p: LatLng): XY {
  const lat = clamp(p.lat, -85, 85) * RAD;
  return { x: p.lng * RAD, y: -Math.log(Math.tan(Math.PI / 4 + lat / 2)) };
}

export interface Fit {
  project: (p: LatLng) => XY;
  /** Kilometres per pixel at the middle of the fitted area. */
  kmPerPx: number;
  /** The geographic window that ended up on screen (after centring), for drawing a graticule. */
  view: { minLat: number; maxLat: number; minLng: number; maxLng: number };
}

export interface Pad { top: number; right: number; bottom: number; left: number }
const padOf = (p: number | Pad): Pad => (typeof p === "number" ? { top: p, right: p, bottom: p, left: p } : p);

/**
 * Fits points into a box (Mercator, north up), centred, with padding. A trip in one town still gets a sensible
 * zoom: the window never spans less than `minSpanKm` in either direction. Crossing the antimeridian is unwrapped.
 */
export function fitPoints(points: LatLng[], box: Box, opts: { pad?: number | Pad; minSpanKm?: number } = {}): Fit {
  const pad = padOf(opts.pad ?? 0);
  const pts = points.length > 0 ? points : [{ lat: 0, lng: 0 }];
  const lngs = pts.map((p) => p.lng);
  const wrap = Math.max(...lngs) - Math.min(...lngs) > 180;
  const norm = (p: LatLng): LatLng => (wrap && p.lng < 0 ? { lat: p.lat, lng: p.lng + 360 } : p);
  const ms = pts.map((p) => mercator(norm(p)));
  let minX = Math.min(...ms.map((m) => m.x)), maxX = Math.max(...ms.map((m) => m.x));
  let minY = Math.min(...ms.map((m) => m.y)), maxY = Math.max(...ms.map((m) => m.y));
  const midLat = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
  const kmPerUnit = EARTH_KM * Math.max(0.05, Math.cos(midLat * RAD));
  const minSpan = (opts.minSpanKm ?? 40) / kmPerUnit;
  if (maxX - minX < minSpan) { const c = (minX + maxX) / 2; minX = c - minSpan / 2; maxX = c + minSpan / 2; }
  if (maxY - minY < minSpan) { const c = (minY + maxY) / 2; minY = c - minSpan / 2; maxY = c + minSpan / 2; }
  const innerW = Math.max(10, box.w - pad.left - pad.right);
  const innerH = Math.max(10, box.h - pad.top - pad.bottom);
  const scale = Math.min(innerW / (maxX - minX), innerH / (maxY - minY));
  const offX = box.x + pad.left + (innerW - (maxX - minX) * scale) / 2 - minX * scale;
  const offY = box.y + pad.top + (innerH - (maxY - minY) * scale) / 2 - minY * scale;
  const project = (p: LatLng): XY => { const m = mercator(norm(p)); return { x: offX + m.x * scale, y: offY + m.y * scale }; };
  const unproject = (s: XY): LatLng => {
    const mx = (s.x - offX) / scale, my = (s.y - offY) / scale;
    return { lat: (2 * Math.atan(Math.exp(-my)) - Math.PI / 2) / RAD, lng: mx / RAD };
  };
  const tl = unproject({ x: box.x, y: box.y });
  const br = unproject({ x: box.x + box.w, y: box.y + box.h });
  return { project, kmPerPx: kmPerUnit / scale, view: { minLat: br.lat, maxLat: tl.lat, minLng: tl.lng, maxLng: br.lng } };
}

/** A tidy graticule spacing (degrees) that puts roughly 3 to 7 lines across `spanDeg`. */
export function graticuleStep(spanDeg: number): number {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 45];
  for (const s of steps) if (spanDeg / s <= 7) return s;
  return 90;
}

/** A round distance for a scale bar no longer than `maxPx`. */
export function scaleBar(kmPerPx: number, maxPx: number): { km: number; px: number } {
  const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
  let km = steps[0]!;
  for (const s of steps) if (s / kmPerPx <= maxPx) km = s;
  return { km, px: km / kmPerPx };
}

/** Orthographic (globe) projection centred on `center`, radius `r` px, around screen point `c`. `front` is false on the far side. */
export function orthographic(center: LatLng, r: number, c: XY): (p: LatLng) => XY & { front: boolean } {
  const φ0 = center.lat * RAD, λ0 = center.lng * RAD;
  return (p) => {
    const φ = p.lat * RAD, λ = p.lng * RAD;
    const cosc = Math.sin(φ0) * Math.sin(φ) + Math.cos(φ0) * Math.cos(φ) * Math.cos(λ - λ0);
    return {
      x: c.x + r * Math.cos(φ) * Math.sin(λ - λ0),
      y: c.y - r * (Math.cos(φ0) * Math.sin(φ) - Math.sin(φ0) * Math.cos(φ) * Math.cos(λ - λ0)),
      front: cosc >= 0,
    };
  };
}

/** The city an airport code serves, from the app's origin list ("JFK" → "New York"). */
export function airportCity(code: string | null | undefined): string | null {
  const c = code?.trim().toUpperCase();
  return c ? (AIRPORT_HINTS.find((a) => a.code === c)?.city ?? null) : null;
}

/** Screen-space unit vector for a compass bearing on a north-up conformal map. */
export const headingVector = (deg: number): XY => ({ x: Math.sin(deg * RAD), y: -Math.cos(deg * RAD) });

/** Where a ray from `from` (inside `box`) in direction `dir` leaves the box. */
export function rayToBox(from: XY, dir: XY, box: Box): XY {
  const ts: number[] = [];
  if (dir.x > 1e-9) ts.push((box.x + box.w - from.x) / dir.x);
  if (dir.x < -1e-9) ts.push((box.x - from.x) / dir.x);
  if (dir.y > 1e-9) ts.push((box.y + box.h - from.y) / dir.y);
  if (dir.y < -1e-9) ts.push((box.y - from.y) / dir.y);
  const t = Math.max(0, Math.min(...ts.filter((v) => v >= 0)));
  return { x: from.x + dir.x * t, y: from.y + dir.y * t };
}

/* ------------------------------------------------------------------ curves */

/** Control point for a gentle arc from `a` to `b`, bowed sideways by `bend` times the chord (positive bows left). */
export function arcControl(a: XY, b: XY, bend: number): XY {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const dx = b.x - a.x, dy = b.y - a.y;
  return { x: mx + dy * bend, y: my - dx * bend };
}

export function sampleQuad(a: XY, c: XY, b: XY, n = 40): XY[] {
  const out: XY[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push({ x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y });
  }
  return out;
}

export function polylineLength(pts: XY[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  return len;
}

/** The first `fraction` of a polyline (by length), plus where its head is and which way it points. */
export function slicePolyline(pts: XY[], fraction: number): { pts: XY[]; head: XY; angle: number } {
  const first = pts[0] ?? { x: 0, y: 0 };
  if (pts.length < 2) return { pts: [first], head: first, angle: 0 };
  const target = polylineLength(pts) * clamp01(fraction);
  const out: XY[] = [first];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    if (acc + seg >= target) {
      const f = seg > 0 ? (target - acc) / seg : 0;
      const head = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
      out.push(head);
      return { pts: out, head, angle };
    }
    acc += seg;
    out.push(b);
  }
  const a = pts[pts.length - 2]!, b = pts[pts.length - 1]!;
  return { pts: out, head: b, angle: Math.atan2(b.y - a.y, b.x - a.x) };
}

/* ------------------------------------------------------------------ text */

export type Measure = (s: string) => number;

/** Greedy word wrap. A word wider than the line is broken by characters. Overflowing lines end in an ellipsis. */
export function wrapText(text: string, maxWidth: number, measure: Measure, maxLines = Infinity): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  const push = (l: string): void => { if (l) lines.push(l); };
  for (const w of words) {
    const tryLine = line ? `${line} ${w}` : w;
    if (measure(tryLine) <= maxWidth) { line = tryLine; continue; }
    push(line);
    if (measure(w) <= maxWidth) { line = w; continue; }
    let part = "";
    for (const ch of w) {
      if (measure(part + ch) > maxWidth && part) { lines.push(part); part = ch; } else part += ch;
    }
    line = part;
  }
  push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, Math.max(1, maxLines));
  kept[kept.length - 1] = ellipsize(`${kept[kept.length - 1]} ${lines.slice(kept.length).join(" ")}`, maxWidth, measure);
  return kept;
}

/** Trims `text` (at a word when it can) until it fits `maxWidth` with a trailing ellipsis. */
export function ellipsize(text: string, maxWidth: number, measure: Measure): string {
  if (measure(text) <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && measure(`${s}…`) > maxWidth) s = s.slice(0, -1);
  const atBoundary = /\s/.test(text.charAt(s.length));
  const cut = s.lastIndexOf(" ");
  if (!atBoundary && cut > s.length * 0.6) s = s.slice(0, cut);
  return `${s.replace(/[\s,.;:–-]+$/, "")}…`;
}

/** Same line count as a plain wrap, but with the lines as even as they can be (CSS `text-wrap: balance`). */
export function balanceText(text: string, maxWidth: number, measure: Measure, maxLines = Infinity): string[] {
  const base = wrapText(text, maxWidth, measure, maxLines);
  if (base.length < 2 || base[base.length - 1]!.endsWith("…")) return base;
  let lo = maxWidth * 0.4, hi = maxWidth;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const l = wrapText(text, mid, measure);
    if (l.length === base.length) hi = mid; else lo = mid;
  }
  const out = wrapText(text, hi, measure);
  return out.length === base.length ? out : base;
}

/** The largest size (from `sizes`, largest first) at which `text` wraps into `maxLines`; the smallest otherwise, ellipsized. */
export function fitText(text: string, maxWidth: number, maxLines: number, sizes: number[], measureAt: (s: string, size: number) => number): { size: number; lines: string[] } {
  const sorted = [...sizes].sort((a, b) => b - a);
  for (const size of sorted) {
    const m: Measure = (s) => measureAt(s, size);
    const lines = wrapText(text, maxWidth, m);
    if (lines.length <= maxLines) return { size, lines: balanceText(text, maxWidth, m, maxLines) };
  }
  const size = sorted[sorted.length - 1] ?? 16;
  return { size, lines: wrapText(text, maxWidth, (s) => measureAt(s, size), maxLines) };
}

/* ------------------------------------------------------------------ places */

const ascii = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(",")[0]!.trim();

/** Cities (and islands) whose airport code is not in the app's origin list. */
const EXTRA_CODES: Record<string, string> = {
  porto: "OPO", oporto: "OPO", faro: "FAO", algarve: "FAO", funchal: "FNC", madeira: "FNC", azores: "PDL", "ponta delgada": "PDL",
  seville: "SVQ", sevilla: "SVQ", malaga: "AGP", valencia: "VLC", granada: "GRX", bilbao: "BIO", palma: "PMI", mallorca: "PMI", ibiza: "IBZ",
  nice: "NCE", lyon: "LYS", marseille: "MRS", bordeaux: "BOD", florence: "FLR", venice: "VCE", naples: "NAP", bologna: "BLQ", pisa: "PSA",
  catania: "CTA", palermo: "PMO", prague: "PRG", budapest: "BUD", krakow: "KRK", warsaw: "WAW", split: "SPU", dubrovnik: "DBV", zagreb: "ZAG",
  santorini: "JTR", mykonos: "JMK", heraklion: "HER", crete: "HER", brussels: "BRU", geneva: "GVA", marrakech: "RAK", bali: "DPS",
  denpasar: "DPS", ubud: "DPS", phuket: "HKT", "chiang mai": "CNX", "hoi an": "DAD", hue: "HUI", sapporo: "CTS", fukuoka: "FUK",
  queenstown: "ZQN", cairns: "CNS", tulum: "TQO", oaxaca: "OAX", havana: "HAV", "san juan": "SJU", nassau: "NAS", cusco: "CUZ",
};

/** Approximate airport positions for the origin list, so the way in can be drawn even when the summary has no line for it. */
const AIRPORT_AT: Record<string, [number, number]> = {
  JFK: [40.64, -73.78], EWR: [40.69, -74.17], LGA: [40.78, -73.87], BOS: [42.36, -71.01], PHL: [39.87, -75.24], IAD: [38.95, -77.46],
  DCA: [38.85, -77.04], ATL: [33.64, -84.43], MIA: [25.79, -80.29], MCO: [28.43, -81.31], ORD: [41.98, -87.9], MDW: [41.79, -87.75],
  DTW: [42.21, -83.35], MSP: [44.88, -93.22], DFW: [32.9, -97.04], IAH: [29.99, -95.34], AUS: [30.19, -97.67], DEN: [39.86, -104.67],
  PHX: [33.43, -112.01], LAS: [36.08, -115.15], LAX: [33.94, -118.41], SFO: [37.62, -122.38], SJC: [37.36, -121.93], OAK: [37.71, -122.22],
  SEA: [47.45, -122.31], PDX: [45.59, -122.6], SAN: [32.73, -117.19], HNL: [21.32, -157.92], YYZ: [43.68, -79.63], YVR: [49.19, -123.18],
  YUL: [45.47, -73.74], MEX: [19.44, -99.07], CUN: [21.04, -86.87], GRU: [-23.43, -46.47], EZE: [-34.82, -58.54], BOG: [4.7, -74.15],
  LIM: [-12.02, -77.11], SCL: [-33.39, -70.79], LHR: [51.47, -0.45], LGW: [51.15, -0.19], MAN: [53.35, -2.27], EDI: [55.95, -3.37],
  DUB: [53.42, -6.27], CDG: [49.01, 2.55], AMS: [52.31, 4.76], FRA: [50.04, 8.56], MUC: [48.35, 11.79], BER: [52.36, 13.5],
  ZRH: [47.46, 8.55], MAD: [40.49, -3.57], BCN: [41.3, 2.08], LIS: [38.77, -9.13], OPO: [41.25, -8.68], FCO: [41.8, 12.25],
  MXP: [45.63, 8.72], VIE: [48.11, 16.57], CPH: [55.62, 12.66], ARN: [59.65, 17.92], OSL: [60.19, 11.1], HEL: [60.32, 24.96],
  ATH: [37.94, 23.94], IST: [41.26, 28.74], KEF: [63.98, -22.61], DXB: [25.25, 55.36], AUH: [24.43, 54.65], DOH: [25.27, 51.61],
  TLV: [32.01, 34.89], CAI: [30.12, 31.41], JNB: [-26.14, 28.24], CPT: [-33.97, 18.6], NBO: [-1.32, 36.93], LOS: [6.58, 3.32],
  ADD: [8.98, 38.8], DEL: [28.56, 77.1], BOM: [19.09, 72.87], BLR: [13.2, 77.71], MAA: [12.99, 80.17], HYD: [17.24, 78.43],
  CCU: [22.65, 88.45], SIN: [1.36, 103.99], KUL: [2.75, 101.71], BKK: [13.69, 100.75], CGK: [-6.13, 106.66], MNL: [14.51, 121.02],
  SGN: [10.82, 106.66], HAN: [21.22, 105.81], DAD: [16.04, 108.2], HKG: [22.31, 113.91], TPE: [25.08, 121.23], ICN: [37.46, 126.44],
  NRT: [35.77, 140.39], HND: [35.55, 139.78], KIX: [34.43, 135.24], PEK: [40.08, 116.58], PVG: [31.14, 121.81], SYD: [-33.94, 151.18],
  MEL: [-37.67, 144.84], AKL: [-37.01, 174.79],
};

export function airportAt(code: string | null | undefined): LatLng | null {
  const at = code ? AIRPORT_AT[code.trim().toUpperCase()] : undefined;
  return at ? { lat: at[0], lng: at[1] } : null;
}

/** A three-letter code for a place on the ticket line: its airport when known, else its first letters. */
export function placeCode(name: string): string {
  const key = ascii(name);
  if (!key) return "---";
  const hint = AIRPORT_HINTS.find((a) => ascii(a.city) === key);
  if (hint) return hint.code;
  const extra = EXTRA_CODES[key];
  if (extra) return extra;
  const letters = key.replace(/[^a-z]/g, "");
  return (letters.slice(0, 3) || "---").toUpperCase().padEnd(3, "-");
}

/** "JFK → LIS · OPO → JFK": the way in and the way home. Without an origin, the bases in order. */
export function ticketLine(s: Pick<PostSummary, "origin" | "bases">): string {
  const codes = s.bases.map((b) => placeCode(b.name)).filter((c, i, a) => i === 0 || c !== a[i - 1]);
  const origin = s.origin && /^[A-Za-z]{3}$/.test(s.origin) ? s.origin.toUpperCase() : null;
  if (codes.length === 0) return origin ?? "";
  if (!origin) return codes.join(" → ");
  const first = codes[0]!, last = codes[codes.length - 1]!;
  return first === last ? `${origin} → ${first} → ${origin}` : `${origin} → ${first} · ${last} → ${origin}`;
}

/* ------------------------------------------------------------------ dates, people, money */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function day(iso: string | null | undefined): Date | null {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Apr 12 – 21, 2027", "Apr 28 – May 7, 2027", "Dec 28, 2026 – Jan 4, 2027", or "". */
export function dateSpan(start: string | null | undefined, end: string | null | undefined): string {
  const s = day(start), e = day(end);
  const md = (d: Date): string => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  if (s && !e) return `${md(s)}, ${s.getUTCFullYear()}`;
  if (!s && e) return `${md(e)}, ${e.getUTCFullYear()}`;
  if (!s || !e) return "";
  if (s.getUTCFullYear() !== e.getUTCFullYear()) return `${md(s)}, ${s.getUTCFullYear()} – ${md(e)}, ${e.getUTCFullYear()}`;
  if (s.getUTCMonth() === e.getUTCMonth()) return `${md(s)} – ${e.getUTCDate()}, ${e.getUTCFullYear()}`;
  return `${md(s)} – ${md(e)}, ${e.getUTCFullYear()}`;
}

/** "Sat 12" for the day `index` of a trip starting on `start`. */
export function dayStamp(start: string | null | undefined, index: number): string {
  const s = day(start);
  if (!s) return "";
  const d = new Date(s.getTime() + index * 86_400_000);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()}`;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function travelersText(t: { adults: number; children: number }): string {
  if (t.adults + t.children <= 1) return "Solo";
  return [plural(t.adults, "adult"), t.children > 0 ? plural(t.children, "child", "children") : null].filter(Boolean).join(" · ");
}

const NUMBER_WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen"];
/** "Ten days" reads better on a card than "10 days" up to fifteen. */
export const countWords = (n: number, unit: string): string => (n >= 0 && n < NUMBER_WORDS.length ? `${NUMBER_WORDS[n]} ${n === 1 ? unit : `${unit}s`}` : plural(n, unit));

/* ------------------------------------------------------------------ the trip, laid out */

export interface DayGroup { base: string | null; nights: number; days: { index: number; title: string }[] }

/** Days grouped under the base they are spent in. A base covers as many days as it has nights; the last day joins the last base. */
export function dayGroups(s: Pick<PostSummary, "bases" | "days">): DayGroup[] {
  const days = [...s.days].sort((a, b) => a.index - b.index);
  if (s.bases.length === 0) return days.length > 0 ? [{ base: null, nights: Math.max(0, days.length - 1), days }] : [];
  const groups: DayGroup[] = s.bases.map((b) => ({ base: b.name, nights: b.nights, days: [] }));
  const starts: number[] = [];
  let acc = 0;
  for (const b of s.bases) { starts.push(acc); acc += Math.max(0, b.nights); }
  for (const d of days) {
    let g = 0;
    for (let i = 0; i < starts.length; i++) if (d.index >= starts[i]! && s.bases[i]!.nights > 0) g = i;
    groups[g]!.days.push(d);
  }
  return groups.filter((g) => g.days.length > 0);
}

/** The base whose nights cover day `index` (0-based), by the same rule as `dayGroups`. */
export function baseIndexForDay(bases: { nights: number }[], index: number): number {
  let acc = 0, found = 0;
  bases.forEach((b, i) => { if (index >= acc && b.nights > 0) found = i; acc += Math.max(0, b.nights); });
  return found;
}

export type StopKind = "base" | "port" | "home";
export interface RouteStop { kind: StopKind; at: LatLng; name: string | null; nights: number; code: string | null; /** 1-based number of the base, in visiting order. */ n: number | null }
export interface RouteLeg { from: number; to: number; mode: "ground" | "flight" }
export interface RoutePlan {
  stops: RouteStop[];
  legs: RouteLeg[];
  /** The traveler's home airport when it is too far away to sit on the map: drawn as arcs off the edge. */
  away: { code: string; at: LatLng | null; km: number | null } | null;
  /** Total distance traveled, home to home when the home airport is known. */
  km: number;
}

const FLIGHT_KM = 600;

/**
 * Reads the summary's line (way in, each base, way home) into stops and legs for drawing. Path points that sit on a
 * base become that base; others are ports (the airport or station used). Home comes from `summary.home`, else a far
 * point at either end of the line, else the origin code's known position. It joins the map when it is close enough
 * to share a frame with the bases (a train from London to Paris), and otherwise is drawn as arcs off the edge.
 */
export function routePlan(s: Pick<PostSummary, "bases" | "path" | "origin" | "way" | "home">): RoutePlan {
  const bases = s.bases.filter((b) => b.lat != null && b.lng != null).map((b) => ({ name: b.name, nights: b.nights, at: { lat: b.lat!, lng: b.lng! } }));
  const anchor = bases.length > 0 ? bases.map((b) => b.at) : s.path;
  const center = anchor.length > 0 ? { lat: anchor.reduce((a, p) => a + p.lat, 0) / anchor.length, lng: anchor.reduce((a, p) => a + p.lng, 0) / anchor.length } : null;
  const spread = center ? Math.max(40, ...anchor.map((p) => haversineKm(center, p))) : 40;
  const farKm = Math.max(1200, spread * 3);
  const isFar = (p: LatLng): boolean => center != null && haversineKm(center, p) > farKm;

  // Points of the line far from the bases at either end are the home airport, as some summaries carry it.
  const path = [...s.path];
  let farEnd: LatLng | null = null;
  while (path.length > 0 && isFar(path[0]!)) farEnd = path.shift() ?? farEnd;
  while (path.length > 0 && isFar(path[path.length - 1]!)) farEnd = path.pop() ?? farEnd;

  const origin = s.origin && /^[A-Za-z]{3}$/.test(s.origin) ? s.origin.toUpperCase() : null;
  const given = s.home && Number.isFinite(s.home.lat) && Number.isFinite(s.home.lng) ? { lat: s.home.lat, lng: s.home.lng } : null;
  const home = given ?? farEnd ?? airportAt(origin);
  const homeOnMap = home != null && center != null && !isFar(home) && haversineKm(center, home) <= Math.max(800, spread * 2.5);

  const stops: RouteStop[] = [];
  let n = 0;
  const numbered = new Map<string, number>();
  const pushStop = (stop: RouteStop): void => {
    const last = stops[stops.length - 1];
    if (last && haversineKm(last.at, stop.at) < 1) return;
    stops.push(stop);
  };
  const baseStop = (b: (typeof bases)[number]): RouteStop => {
    const key = b.name.toLowerCase();
    if (!numbered.has(key)) numbered.set(key, ++n);
    const nights = bases.filter((x) => x.name.toLowerCase() === key).reduce((a, x) => a + x.nights, 0);
    return { kind: "base", at: b.at, name: b.name, nights, code: placeCode(b.name), n: numbered.get(key)! };
  };

  if (homeOnMap && home) pushStop({ kind: "home", at: home, name: null, nights: 0, code: origin, n: null });
  const used = new Set<number>();
  let cursor = 0;
  for (const p of path) {
    const near = bases.findIndex((b, i) => i >= cursor && haversineKm(b.at, p) < 25);
    if (near >= 0) {
      for (let i = cursor; i < near; i++) if (!used.has(i)) { pushStop(baseStop(bases[i]!)); used.add(i); }
      pushStop(baseStop(bases[near]!)); used.add(near); cursor = near + 1;
      continue;
    }
    const nearBase = bases.find((b) => haversineKm(b.at, p) < 45);
    if (nearBase) continue; // the airport for a base, drawn as the base itself
    if (homeOnMap && home && haversineKm(home, p) < 45) continue;
    const code = Object.entries(AIRPORT_AT).find(([, at]) => haversineKm({ lat: at[0], lng: at[1] }, p) < 40)?.[0] ?? null;
    pushStop({ kind: "port", at: p, name: null, nights: 0, code, n: null });
  }
  for (let i = cursor; i < bases.length; i++) if (!used.has(i)) pushStop(baseStop(bases[i]!));
  if (homeOnMap && home) pushStop({ kind: "home", at: home, name: null, nights: 0, code: origin, n: null });

  const legs: RouteLeg[] = [];
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]!, b = stops[i]!;
    const touchesHome = a.kind === "home" || b.kind === "home";
    const mode = touchesHome && s.way ? (s.way === "flight" ? "flight" : "ground") : haversineKm(a.at, b.at) > FLIGHT_KM ? "flight" : "ground";
    legs.push({ from: i - 1, to: i, mode });
  }

  const awayCode = !homeOnMap ? (origin ?? (farEnd ? "HOME" : null)) : null;
  const awayAt = !homeOnMap ? home : null;
  let km = legs.reduce((a, l) => a + haversineKm(stops[l.from]!.at, stops[l.to]!.at), 0);
  const firstStop = stops[0], lastStop = stops[stops.length - 1];
  const awayKm = awayAt && firstStop ? Math.round(haversineKm(awayAt, firstStop.at)) : null;
  if (awayAt && firstStop && lastStop) km += haversineKm(awayAt, firstStop.at) + haversineKm(lastStop.at, awayAt);
  return { stops, legs, away: awayCode ? { code: awayCode, at: awayAt, km: awayKm } : null, km: Math.round(km) };
}

/* ------------------------------------------------------------------ links and files */

export const shareUrl = (origin: string, token: string): string => `${origin.replace(/\/+$/, "")}/share/${encodeURIComponent(token)}`;
/** The link as printed on a card: no scheme, no "www.". */
export const displayUrl = (url: string): string => url.replace(/^[a-z]+:\/\//i, "").replace(/^www\./i, "");

export function fileSlug(s: string): string {
  return ascii(s).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "trip";
}

/* ------------------------------------------------------------------ the reel's video format */

/** In order of preference: H.264 in MP4 (Safari, newer Chrome; what Instagram and TikTok take), then VP9, then VP8 WebM. */
export const REEL_TYPES = [
  "video/mp4;codecs=avc1",
  "video/mp4;codecs=avc1.42E01F",
  "video/mp4;codecs=avc1.4D401F",
  "video/mp4;codecs=avc1.640028",
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
  "video/mp4",
] as const;

export function pickReelType(isSupported: (type: string) => boolean): { type: string; ext: "mp4" | "webm"; label: "MP4" | "WebM" } | null {
  for (const type of REEL_TYPES) {
    let ok = false;
    try { ok = isSupported(type); } catch { ok = false; }
    if (ok) return type.startsWith("video/mp4") ? { type, ext: "mp4", label: "MP4" } : { type, ext: "webm", label: "WebM" };
  }
  return null;
}

/* ------------------------------------------------------------------ the share model */

export type CardKind = "cover" | "route" | "days" | "cost" | "moments";

export interface ShareModel {
  title: string;
  destination: string;
  country: string | null;
  dates: string;
  nights: number;
  dayCount: number;
  travelers: string;
  party: number;
  ticket: string;
  bases: { name: string; nights: number }[];
  route: RoutePlan;
  groups: DayGroup[];
  start: string | null;
  cost: { planned: string; spent: string | null; total: string; perNight: string | null; delta: { text: string; under: boolean } | null; plannedValue: number; spentValue: number | null; unpriced: number };
  verified: VerifiedLevel;
  author: { handle: string; name: string; tick: boolean; avatar: string | null };
  demo: boolean;
  url: string;
  shortUrl: string;
  token: string;
  cover: string | null;
  photos: string[];
  moments: { title: string; note: string; dayIndex: number | null; base: string | null }[];
  highlights: string[];
  slug: string;
}

export function buildShareModel(post: PostDetail, origin: string): ShareModel {
  const s = post.summary;
  const party = Math.max(1, s.travelers.adults + s.travelers.children);
  const money = (n: number): string => formatMoney(n, s.cost.currency);
  const spent = s.cost.spentPerPerson;
  const diff = spent != null ? Math.round(s.cost.perPerson - spent) : null;
  const url = shareUrl(origin, post.shareToken);
  const imagePhotos = post.media.filter((m) => m.kind === "image" && m.src).map((m) => m.src!);
  const photos = [...imagePhotos, ...s.photos].filter((p, i, a) => p && a.indexOf(p) === i);
  return {
    title: s.title,
    destination: s.destination,
    country: s.country,
    dates: dateSpan(s.start, s.end),
    nights: s.nights,
    dayCount: Math.max(s.days.length, s.nights + 1),
    travelers: travelersText(s.travelers),
    party,
    ticket: ticketLine(s),
    bases: s.bases.map((b) => ({ name: b.name, nights: b.nights })),
    route: routePlan(s),
    groups: dayGroups(s),
    start: s.start,
    cost: {
      planned: money(s.cost.perPerson),
      spent: spent != null ? money(spent) : null,
      total: money(s.cost.total),
      perNight: s.nights > 0 ? money(Math.round((spent ?? s.cost.perPerson) / s.nights)) : null,
      delta: diff == null || diff === 0 ? null : { text: diff > 0 ? `${money(diff)} under plan` : `${money(-diff)} over plan`, under: diff > 0 },
      plannedValue: s.cost.perPerson,
      spentValue: spent,
      unpriced: s.cost.unpriced,
    },
    verified: post.verified,
    author: { handle: post.author.handle, name: post.author.name, tick: post.author.tick != null, avatar: post.author.avatar },
    demo: post.demo || post.author.demo,
    url,
    shortUrl: displayUrl(url),
    token: post.shareToken,
    cover: s.cover ?? photos[0] ?? null,
    photos,
    moments: post.moments.map((m) => ({
      title: m.title, note: m.note, dayIndex: m.dayIndex,
      base: m.dayIndex != null && s.bases.length > 0 ? s.bases[baseIndexForDay(s.bases, m.dayIndex)]?.name ?? null : null,
    })),
    highlights: s.highlights,
    slug: fileSlug(s.destination || s.title),
  };
}

export const VERIFIED_LABEL: Record<VerifiedLevel, { word: string; ring: string; sentence: string }> = {
  verified: { word: "Verified", ring: "BOOKED · TAKEN · CHECKED", sentence: "booked, taken and checked against confirmations" },
  booked: { word: "Booked", ring: "EVERY ITEM BOOKED", sentence: "every item booked" },
  planned: { word: "Planned", ring: "A LOCKED ITINERARY", sentence: "a locked plan, not yet booked" },
};

/** What each card shows, in words, for screen readers and the image's alt text. */
export function cardAlt(kind: CardKind, m: ShareModel): string {
  const where = m.country && m.country !== m.destination ? `${m.destination}, ${m.country}` : m.destination;
  const when = m.dates ? `, ${m.dates.replace(" – ", " to ")}` : "";
  const ticket = m.ticket.replace(/ → /g, " to ").replace(/ · /g, ", then ");
  const demo = m.demo ? " Marked as a demo trip." : "";
  const tail = ` Footer: Trip Studio, Copy this trip at ${m.shortUrl}.${demo}`;
  switch (kind) {
    case "cover":
      return `Cover card: ${m.title}. ${where}${when}. ${plural(m.nights, "night")}, ${m.travelers.toLowerCase()}.${ticket ? ` Route ${ticket}.` : ""}${m.cover ? " Over a photo from the trip." : ""}${tail}`;
    case "route": {
      const stops = m.route.stops.filter((x) => x.kind === "base").map((x) => `${x.name} (${plural(x.nights, "night")})`).join(", then ");
      const away = m.route.away ? ` Flights to and from ${m.route.away.code}.` : "";
      return `Route map card for ${where}: ${stops || "no stops"}.${away} About ${m.route.km.toLocaleString("en-US")} km in all.${tail}`;
    }
    case "days": {
      const list = m.groups.flatMap((g) => g.days).map((d) => `Day ${d.index + 1}, ${d.title}`).join("; ");
      return `Day-by-day card: ${countWords(m.dayCount, "day").toLowerCase()} in ${m.destination}. ${list}.${tail}`;
    }
    case "cost": {
      const spent = m.cost.spent ? ` Spent ${m.cost.spent} per person${m.cost.delta ? `, ${m.cost.delta.text}` : ""}.` : "";
      return `Cost card: planned ${m.cost.planned} per person.${spent} ${plural(m.nights, "night")}, ${m.travelers.toLowerCase()}. Stamped ${VERIFIED_LABEL[m.verified].word}: ${VERIFIED_LABEL[m.verified].sentence}.${tail}`;
    }
    case "moments": {
      const items = m.moments.length > 0 ? m.moments.map((x) => x.title).join("; ") : m.highlights.join("; ");
      return `${m.moments.length > 0 ? "Moments" : "Highlights"} card from ${m.destination}: ${items}.${m.photos.length > 0 ? " With photos from the trip." : ""}${tail}`;
    }
  }
}

/* ------------------------------------------------------------------ the reel's timeline */

export interface ReelBeat { kind: "arrive" | "leg" | "stay" | "depart"; start: number; end: number; leg?: number; stop?: number }

/**
 * Schedules the route over [from, to] seconds: the flight in, then for each leg a draw (longer legs take longer,
 * by the square root of their length) and a stay at each base (longer stays linger). The flight home ends it.
 */
export function reelBeats(o: { legPx: number[]; stopNights: number[]; legTo: number[]; arrive: boolean; depart: boolean; from: number; to: number }): ReelBeat[] {
  const items: { kind: ReelBeat["kind"]; w: number; leg?: number; stop?: number }[] = [];
  if (o.arrive) items.push({ kind: "arrive", w: 1.1 });
  if (o.stopNights.length > 0 && (o.stopNights[0] ?? 0) > 0) items.push({ kind: "stay", w: 0.35 + Math.min(6, o.stopNights[0]!) * 0.08, stop: 0 });
  o.legPx.forEach((px, i) => {
    items.push({ kind: "leg", w: 0.45 + Math.sqrt(Math.max(0, px)) / 40, leg: i });
    const stop = o.legTo[i] ?? i + 1;
    const nights = o.stopNights[stop] ?? 0;
    if (nights > 0) items.push({ kind: "stay", w: 0.35 + Math.min(6, nights) * 0.08, stop });
  });
  if (o.depart) items.push({ kind: "depart", w: 0.9 });
  const total = items.reduce((a, b) => a + b.w, 0);
  const scale = total > 0 ? (o.to - o.from) / total : 0;
  let t = o.from;
  return items.map((it) => {
    const beat: ReelBeat = { kind: it.kind, start: t, end: t + it.w * scale, leg: it.leg, stop: it.stop };
    t = beat.end;
    return beat;
  });
}
