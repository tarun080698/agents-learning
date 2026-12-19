import type { Wrapped } from "@trip/social";
import {
  daysInYear, kmComparison, EARTH_KM, num, outroStats, SLIDE_LABEL, slideAlt, slidesFor, US_KM, type SlideKey,
} from "../wrapped/model";
import { clamp01, displayUrl, ease, ellipsize, fitText, lerp, orthographic, span, type Box } from "./helpers";
import {
  C, DAY, eyebrow, footer, grain, H, measure, MX, paper, perforation, plane, roundRect, setFont, stamp, text, W, wash,
  type Ctx, type Faces, type FooterTheme,
} from "./paint";

/*
 * Trip Wrapped as story cards: one 1080 by 1920 canvas per slide, drawn at any moment `t` (seconds into the slide)
 * so the same function animates the story and, at t = Infinity, paints the still that is shared.
 */

export const WRAPPED_SECONDS = 6.5;
/** Every slide has finished drawing by now: a slide reached while the story is paused is shown at this moment. */
export const WRAPPED_SETTLED = 5;
export const DONE = Number.POSITIVE_INFINITY;

export type WrappedTone = "ink" | "paper" | "accent";
export const TONE_BG: Record<WrappedTone, string> = { ink: C.ink, paper: C.paper, accent: C.accent };

export interface WrappedCardModel {
  w: Wrapped;
  handle: string | null;
  /** Where the footer sends people: the traveler's profile, or the app. */
  shortUrl: string;
  cta: string;
  /** The most copied trip's own link, when it has one. */
  tripUrl: string | null;
}

export interface WrappedSlide {
  key: SlideKey;
  label: string;
  alt: string;
  tone: WrappedTone;
  draw: (ctx: Ctx, f: Faces, t: number) => void;
}

export function wrappedCardModel(w: Wrapped, handle: string | null, origin: string): WrappedCardModel {
  const host = origin.replace(/\/+$/, "");
  return {
    w,
    handle,
    shortUrl: displayUrl(handle ? `${host}/u/${encodeURIComponent(handle)}` : host),
    cta: handle ? "Copy my trips" : "Plan yours",
    tripUrl: w.mostCopied?.shareToken ? displayUrl(`${host}/share/${encodeURIComponent(w.mostCopied.shareToken)}`) : null,
  };
}

const TONES: Record<SlideKey, WrappedTone> = {
  intro: "ink", trips: "paper", distance: "accent", places: "paper", records: "ink", copies: "paper", mostCopied: "ink", outro: "accent",
};
const DRAW: Record<SlideKey, (ctx: Ctx, f: Faces, t: number, m: WrappedCardModel) => void> = {
  intro, trips, distance, places, records, copies, mostCopied, outro,
};

export function wrappedSlides(m: WrappedCardModel): WrappedSlide[] {
  return slidesFor(m.w).map((key) => ({
    key, label: SLIDE_LABEL[key], alt: slideAlt(key, m.w), tone: TONES[key], draw: (ctx, f, t) => DRAW[key](ctx, f, t, m),
  }));
}

/** Paints a slide at full size onto `canvas`, at `t` seconds in (the finished slide by default). */
export function paintWrapped(canvas: HTMLCanvasElement, slide: WrappedSlide, faces: Faces, t = DONE): void {
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.imageSmoothingQuality = "high";
  slide.draw(ctx, faces, t);
  ctx.restore();
}

/* ------------------------------------------------------------------ shared pieces */

const TAU = Math.PI * 2;
const CREAM = "#fffaf4";
const CREAM2 = "rgba(255,250,244,0.76)";
const CREAM3 = "rgba(255,250,244,0.3)";
/** The accent as the dark theme draws it: it holds up on ink. */
const SUN = "#ff6b47";
const HEAD_Y = 214;
const WIDTH = W - MX * 2;
const FOOT: Record<WrappedTone, FooterTheme> = { ink: "dark", paper: "light", accent: "accent" };

/** 0..1 for a reveal starting at `a` and lasting `d` seconds. */
const at = (t: number, a: number, d = 0.7): number => ease.outCubic(span(t, a, a + d));
/** A number counting up from zero between `a` and `a + d`. */
const counted = (n: number, t: number, a: number, d: number): number => Math.round(n * ease.outQuint(span(t, a, a + d)));

function reveal(ctx: Ctx, p: number, draw: () => void, rise = 36): void {
  if (p <= 0) return;
  ctx.save();
  ctx.globalAlpha *= p;
  ctx.translate(0, (1 - p) * rise);
  draw();
  ctx.restore();
}

function ground(ctx: Ctx, tone: WrappedTone): void {
  if (tone === "paper") { paper(ctx); return; }
  ctx.fillStyle = TONE_BG[tone];
  ctx.fillRect(0, 0, W, H);
  const light = ctx.createRadialGradient(W * 0.28, H * 0.1, 40, W * 0.28, H * 0.1, H * 0.85);
  light.addColorStop(0, tone === "ink" ? "rgba(255,250,244,0.07)" : "rgba(255,236,214,0.2)");
  light.addColorStop(1, "rgba(255,250,244,0)");
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, W, H);
  const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.78);
  vignette.addColorStop(0, "rgba(0,0,0,0)");
  vignette.addColorStop(1, tone === "ink" ? "rgba(0,0,0,0.28)" : "rgba(60,10,0,0.2)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
}

function frame(ctx: Ctx, f: Faces, tone: WrappedTone, m: WrappedCardModel, left: string, right: string | null, o: { cta?: string; url?: string } = {}): void {
  const fg = tone === "paper" ? C.ink3 : "rgba(255,250,244,0.78)";
  eyebrow(ctx, f, left, MX, HEAD_Y, { size: 25, color: fg });
  if (right) eyebrow(ctx, f, right, W - MX, HEAD_Y, { size: 25, color: fg, align: "right" });
  footer(ctx, f, o.url ?? m.shortUrl, FOOT[tone], { cta: o.cta ?? m.cta });
  grain(ctx, tone === "paper" ? 0.5 : 0.3);
}

const wrappedTag = (m: WrappedCardModel): string => `Wrapped ${m.w.year}`;

/**
 * A number set large with its words after it on the same baseline, both shrunk together until `fit` (the widest
 * the number gets) and the words fit `width`. Returns the size used and where the words ended.
 */
function bigStat(ctx: Ctx, f: Faces, value: string, words: string, x: number, y: number, o: { size: number; width?: number; fit?: string; color: string; wordsColor: string; ratio?: number }): { size: number; right: number } {
  const ratio = o.ratio ?? 0.34;
  const width = o.width ?? WIDTH;
  let size = o.size;
  for (;;) {
    setFont(ctx, f, "display", size);
    const vw = measure(ctx, o.fit ?? value);
    setFont(ctx, f, "display", size * ratio, 400, true);
    const ww = words ? measure(ctx, words) + size * 0.1 : 0;
    if (vw + ww <= width || size <= 72) break;
    size -= 6;
  }
  setFont(ctx, f, "display", size);
  const vw = text(ctx, value, x, y, { color: o.color });
  let right = x + vw;
  if (words) {
    setFont(ctx, f, "display", size * ratio, 400, true);
    right += size * 0.1 + text(ctx, words, x + vw + size * 0.1, y, { color: o.wordsColor });
  }
  return { size, right };
}

/** Lines of display type, the first baseline at `y`. Returns the baseline after the last line. */
function lines(ctx: Ctx, f: Faces, s: string, x: number, y: number, o: { sizes: number[]; maxLines: number; color: string; width?: number; italic?: boolean; lead?: number; align?: "left" | "center" }): number {
  const fitted = fitText(s, o.width ?? WIDTH, o.maxLines, o.sizes, (str, size) => { setFont(ctx, f, "display", size, 400, o.italic); return measure(ctx, str); });
  setFont(ctx, f, "display", fitted.size, 400, o.italic);
  const lead = fitted.size * (o.lead ?? 1.02);
  fitted.lines.forEach((line, i) => text(ctx, line, x, y + i * lead, { color: o.color, align: o.align }));
  return y + fitted.lines.length * lead;
}

function star(ctx: Ctx, cx: number, cy: number, r: number, color: string): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? r : r * 0.45;
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/** A passport stamp: a double box, a small line of mono, a word, and ink that did not take everywhere. */
/** Stamps are drawn once and reused: the story repaints every frame. */
const layers = new Map<string, HTMLCanvasElement>();
function cached(key: string, w: number, h: number, draw: (g: Ctx) => void): HTMLCanvasElement | null {
  const hit = layers.get(key);
  if (hit) return hit;
  const layer = document.createElement("canvas");
  layer.width = Math.ceil(w); layer.height = Math.ceil(h);
  const g = layer.getContext("2d");
  if (!g) return null;
  draw(g);
  if (layers.size > 40) layers.clear();
  layers.set(key, layer);
  return layer;
}

function passport(ctx: Ctx, f: Faces, cx: number, cy: number, w: number, h: number, word: string, sub: string, color: string, rotation: number, scale = 1): void {
  const layer = cached(`passport|${f.display}|${word}|${sub}|${color}|${w}x${h}`, w + 24, h + 24, (g) => passportInk(g, f, w, h, word, sub, color));
  if (!layer) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.scale(scale, scale);
  ctx.globalAlpha *= 0.94;
  ctx.drawImage(layer, -layer.width / 2, -layer.height / 2);
  ctx.restore();
}

function passportInk(g: Ctx, f: Faces, w: number, h: number, word: string, sub: string, color: string): void {
  g.translate(12, 12);
  g.strokeStyle = color; g.fillStyle = color;
  g.lineWidth = 6;
  roundRect(g, 3, 3, w - 6, h - 6, 18); g.stroke();
  g.lineWidth = 2;
  roundRect(g, 15, 15, w - 30, h - 30, 10); g.stroke();
  setFont(g, f, "mono", 21, 500);
  text(g, sub.toUpperCase(), w / 2, 56, { align: "center", tracking: 3 });
  let size = 70;
  for (; size > 30; size -= 4) { setFont(g, f, "display", size); if (measure(g, word) <= w - 64) break; }
  text(g, word, w / 2, h - 40, { align: "center" });
  g.globalCompositeOperation = "destination-out";
  let seed = 0;
  for (const ch of word) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 260; i++) {
    g.globalAlpha = 0.2 + rnd() * 0.6;
    g.beginPath(); g.arc(rnd() * w, rnd() * h, 0.6 + rnd() * 2.4, 0, TAU); g.fill();
  }
}

/* ------------------------------------------------------------------ intro */

function intro(ctx: Ctx, f: Faces, t: number, m: WrappedCardModel): void {
  ground(ctx, "ink");
  const HOR = 900, R = 182;
  const p = ease.outCubic(span(t, 0.15, 2));
  const sunY = lerp(HOR + R + 30, HOR - R + 6, p);
  const glow = ctx.createRadialGradient(W / 2, sunY, R * 0.6, W / 2, sunY, lerp(R * 1.4, 760, p));
  glow.addColorStop(0, `rgba(255,107,71,${0.34 * p})`);
  glow.addColorStop(1, "rgba(255,107,71,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, HOR);
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, W, HOR - 9); ctx.clip();
  ctx.fillStyle = SUN;
  ctx.beginPath(); ctx.arc(W / 2, sunY, R, 0, TAU); ctx.fill();
  ctx.restore();
  // The mark's horizon: a long line and a shorter, fainter one under it.
  const hw = ease.outCubic(span(t, 0, 0.9));
  ctx.strokeStyle = CREAM;
  ctx.lineCap = "round";
  ctx.lineWidth = 12;
  ctx.beginPath(); ctx.moveTo(W / 2 - 400 * hw, HOR); ctx.lineTo(W / 2 + 400 * hw, HOR); ctx.stroke();
  ctx.globalAlpha = 0.45;
  ctx.beginPath(); ctx.moveTo(W / 2 - 240 * hw, HOR + 56); ctx.lineTo(W / 2 + 240 * hw, HOR + 56); ctx.stroke();
  ctx.globalAlpha = 1;

  reveal(ctx, at(t, 1.1, 0.9), () => {
    setFont(ctx, f, "display", 390);
    text(ctx, String(m.w.year), W / 2, 1340, { align: "center", color: CREAM });
  }, 60);
  reveal(ctx, at(t, 1.7), () => {
    setFont(ctx, f, "display", 78, 400, true);
    text(ctx, "Your year in trips", W / 2, 1452, { align: "center", color: CREAM2 });
  });
  frame(ctx, f, "ink", m, "Trip Wrapped", m.handle ? `@${m.handle}` : null);
}

/* ------------------------------------------------------------------ trips and nights */

function trips(ctx: Ctx, f: Faces, t: number, m: WrappedCardModel): void {
  const w = m.w;
  ground(ctx, "paper");
  const days = daysInYear(w.year);
  const nights = counted(Math.min(w.nights, days), t, 0.7, 1.8);
  reveal(ctx, at(t, 0.15), () => {
    bigStat(ctx, f, num(counted(w.trips, t, 0.15, 0.8)), w.trips === 1 ? "trip" : "trips", MX, 440, { size: 220, fit: num(w.trips), color: C.ink, wordsColor: C.ink2 });
  });
  reveal(ctx, at(t, 0.55), () => {
    bigStat(ctx, f, num(nights), w.nights === 1 ? "night away" : "nights away", MX, 655, { size: 220, fit: num(w.nights), color: C.accent, wordsColor: C.ink2 });
  });

  // The year as dots, one a night; the nights away fill in as the number counts.
  const cols = 25, cell = WIDTH / cols, r = cell * 0.34, top = 712;
  const grid = at(t, 0.45, 0.6);
  ctx.save();
  ctx.globalAlpha = grid;
  for (let i = 0; i < days; i++) {
    const x = MX + (i % cols) * cell + cell / 2, y = top + Math.floor(i / cols) * cell + cell / 2;
    ctx.fillStyle = i < nights ? C.accent : "rgba(27,25,21,0.11)";
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  }
  ctx.restore();
  const gridEnd = top + Math.ceil(days / cols) * cell;
  reveal(ctx, at(t, 2.3), () => {
    const share = w.nights / days;
    const pct = share > 0 && share < 0.01 ? "under 1%" : `${Math.round(share * 100)}%`;
    eyebrow(ctx, f, `${num(w.nights)} of ${days} nights · ${pct} of the year`, MX, gridEnd + 52, { size: 23, color: C.ink3 });
  }, 16);

  if (w.firstTrip) {
    reveal(ctx, at(t, 2.9), () => {
      eyebrow(ctx, f, "It started with", MX, 1408, { size: 23, color: C.ink3 });
      lines(ctx, f, w.firstTrip!, MX, 1478, { sizes: [64, 56, 48], maxLines: 1, color: C.ink });
    }, 20);
  }
  frame(ctx, f, "paper", m, "Trips and nights", wrappedTag(m));
}

/* ------------------------------------------------------------------ distance */

function globe(ctx: Ctx, cx: number, cy: number, r: number, alpha: number): void {
  ctx.save();
  ctx.globalAlpha *= alpha;
  const body = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
  body.addColorStop(0, "rgba(255,250,244,0.34)");
  body.addColorStop(1, "rgba(255,250,244,0.1)");
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill();
  const proj = orthographic({ lat: 22, lng: -40 }, r, { x: cx, y: cy });
  ctx.strokeStyle = "rgba(255,250,244,0.42)";
  ctx.lineWidth = 2;
  const line = (pts: { lat: number; lng: number }[]): void => {
    let pen = false;
    ctx.beginPath();
    for (const p of pts) {
      const q = proj(p);
      if (!q.front) { pen = false; continue; }
      if (pen) ctx.lineTo(q.x, q.y); else { ctx.moveTo(q.x, q.y); pen = true; }
    }
    ctx.stroke();
  };
  for (let lng = -180; lng < 180; lng += 30) line(Array.from({ length: 37 }, (_, i) => ({ lat: -90 + i * 5, lng })));
  for (let lat = -60; lat <= 60; lat += 30) line(Array.from({ length: 73 }, (_, i) => ({ lat, lng: -180 + i * 5 })));
  ctx.strokeStyle = CREAM;
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.stroke();
  ctx.restore();
}

/** Laps around a globe: one tilted ring per time around, the last one partial, with a plane at its head. */
function laps(ctx: Ctx, cx: number, cy: number, r: number, count: number, progress: number): void {
  const shown = Math.min(count, 5);
  const P = shown * progress;
  const tilt = -0.2;
  const ring = (i: number, pass: "back" | "front"): void => {
    const p = clamp01(P - i);
    if (p <= 0) return;
    const rx = r * 1.62 + i * 34, ry = r * 0.46 + i * 12;
    const steps = Math.max(2, Math.round(160 * p));
    const a0 = Math.PI * 0.62;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(tilt);
    ctx.strokeStyle = i === Math.ceil(P) - 1 ? CREAM : "rgba(255,250,244,0.6)";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    let pen = false;
    ctx.beginPath();
    for (let s = 0; s <= steps; s++) {
      const a = a0 - (s / 160) * TAU;
      const x = Math.cos(a) * rx, y = Math.sin(a) * ry;
      const front = Math.sin(a) >= 0;
      if (front !== (pass === "front")) { pen = false; continue; }
      if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
    }
    ctx.stroke();
    const end = a0 - (steps / 160) * TAU;
    if (p < 1 || i === shown - 1) {
      const front = Math.sin(end) >= 0;
      if (front === (pass === "front")) {
        const hx = Math.cos(end) * rx, hy = Math.sin(end) * ry;
        const dir = Math.atan2(-Math.cos(end) * ry, Math.sin(end) * rx);
        plane(ctx, hx, hy, dir, 52, CREAM);
      }
    }
    ctx.restore();
  };
  for (let i = 0; i < shown; i++) ring(i, "back");
  globe(ctx, cx, cy, r, 1);
  for (let i = 0; i < shown; i++) ring(i, "front");
}

/** Coast to coast: one track per crossing, New York to Los Angeles, filling right to left like the map reads. */
function crossings(ctx: Ctx, f: Faces, top: number, count: number, progress: number): void {
  const shown = Math.min(count, 4);
  const P = shown * progress;
  const x1 = MX + 60, x2 = W - MX - 60, gap = 112;
  for (let i = 0; i < Math.ceil(shown); i++) {
    const y = top + i * gap;
    const p = clamp01(P - i);
    const head = lerp(x2, x1, p);
    ctx.save();
    ctx.setLineDash([3, 14]);
    ctx.lineCap = "round";
    ctx.strokeStyle = CREAM3;
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke();
    ctx.restore();
    if (p > 0) {
      ctx.strokeStyle = CREAM; ctx.lineWidth = 6; ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(x2, y); ctx.lineTo(head, y); ctx.stroke();
    }
    for (const x of [x1, x2]) { ctx.fillStyle = CREAM; ctx.beginPath(); ctx.arc(x, y, 10, 0, TAU); ctx.fill(); }
    if (p > 0 && (p < 1 || i === Math.ceil(shown) - 1)) plane(ctx, head, y, Math.PI, 50, CREAM);
    if (i === 0) {
      eyebrow(ctx, f, "LA", x1, y - 30, { size: 22, color: CREAM2, align: "center" });
      eyebrow(ctx, f, "New York", x2, y - 30, { size: 22, color: CREAM2, align: "center" });
    }
  }
}

function distance(ctx: Ctx, f: Faces, t: number, m: WrappedCardModel): void {
  const w = m.w;
  ground(ctx, "accent");
  reveal(ctx, at(t, 0.1), () => {
    bigStat(ctx, f, num(counted(w.km, t, 0.2, 2.4)), "", MX, 500, { size: 300, fit: num(w.km), color: CREAM, wordsColor: CREAM });
    setFont(ctx, f, "display", 84, 400, true);
    text(ctx, "kilometers traveled", MX, 652, { color: CREAM2 });
  });
  const earth = w.km / EARTH_KM, us = w.km / US_KM;
  const compare = kmComparison(w.km);
  const draw = at(t, 1.2, 2.4);
  const show = at(t, 0.8, 0.8);
  if (compare && earth >= 0.5) {
    reveal(ctx, show, () => laps(ctx, W / 2, 975, 176, earth, draw), 30);
  } else if (compare) {
    reveal(ctx, show, () => crossings(ctx, f, 860, us, draw), 30);
  } else {
    reveal(ctx, show, () => globe(ctx, W / 2, 1080, 220, 1), 30);
  }
  if (compare) {
    reveal(ctx, at(t, 3.1), () => {
      lines(ctx, f, compare, MX, 1330, { sizes: [72, 64, 56], maxLines: 2, color: CREAM });
    }, 24);
  }
  frame(ctx, f, "accent", m, "Distance", wrappedTag(m));
}

/* ------------------------------------------------------------------ countries and places */

const STAMP_TILT = [-0.06, 0.05, 0.035, -0.05, -0.03, 0.06];
const STAMP_INK = [0, 3, 5, 2, 4, 1];

function places(ctx: Ctx, f: Faces, t: number, m: WrappedCardModel): void {
  const w = m.w;
  ground(ctx, "paper");
  const hasCountries = w.countries.length > 0;

  // Layout first, so a sparse year sits nearer the middle of the card instead of hanging from the top.
  const over = w.countries.length > 6;
  const stamps = hasCountries ? [...(over ? w.countries.slice(0, 5) : w.countries).map((c) => ({ word: c, sub: `Visited · ${w.year}` })), ...(over ? [{ word: `+${w.countries.length - 5} more`, sub: "Countries" }] : [])] : [];
  const single = stamps.length === 1;
  const sw = single ? 620 : 430, sh = single ? 220 : 176, gapX = WIDTH - 430 * 2, stampRow = sh + 30;
  const stampsH = stamps.length ? Math.ceil(stamps.length / (single ? 1 : 2)) * stampRow + 60 : 0;
  const rowH = 80;
  const listGap = hasCountries ? 22 : 40;
  const maxRows = Math.max(1, Math.min(5, Math.floor((1500 - (520 + stampsH + listGap)) / rowH)));
  const twoCols = w.places.length > 4;
  const slots = maxRows * (twoCols ? 2 : 1);
  const moreRow = w.places.length > slots;
  const listed = moreRow ? w.places.slice(0, slots - 1) : w.places;
  const perCol = twoCols ? Math.ceil((listed.length + (moreRow ? 1 : 0)) / 2) : listed.length + (moreRow ? 1 : 0);
  const listH = w.places.length ? listGap + perCol * rowH : 0;
  const free = 1480 - (520 + stampsH + listH);
  const dy = free > 240 ? Math.round(free * 0.4) : 0;

  ctx.save();
  ctx.translate(0, dy);
  reveal(ctx, at(t, 0.15), () => {
    const n = hasCountries ? w.countries.length : w.places.length;
    const words = hasCountries ? (n === 1 ? "country" : "countries") : n === 1 ? "place" : "places";
    bigStat(ctx, f, num(counted(n, t, 0.15, 0.8)), words, MX, 440, { size: 220, fit: num(n), color: C.ink, wordsColor: C.ink2 });
  });
  let y = 520;
  stamps.forEach((c, i) => {
    const col = single ? 0 : i % 2, row = single ? 0 : Math.floor(i / 2);
    const cx = MX + sw / 2 + col * (sw + gapX), cy = y + sh / 2 + row * stampRow + (col === 1 ? 14 : 0);
    const p = span(t, 0.8 + i * 0.32, 1.08 + i * 0.32);
    if (p <= 0) return;
    ctx.save();
    ctx.globalAlpha = Math.min(1, p * 1.6);
    passport(ctx, f, cx, cy, sw, sh, c.word, c.sub, DAY[STAMP_INK[i % 6]!]!, STAMP_TILT[i % 6]!, lerp(1.35, 1, ease.outCubic(p)));
    ctx.restore();
  });
  y += stampsH;

  if (w.places.length > 0) {
    const start = 0.9 + Math.min(6, stamps.length) * 0.32;
    const listTop = y + listGap;
    const colW = twoCols ? WIDTH / 2 : WIDTH;
    if (hasCountries) reveal(ctx, at(t, start), () => eyebrow(ctx, f, `${num(w.places.length)} ${w.places.length === 1 ? "place" : "places"}`, MX, y, { size: 23, color: C.ink3 }), 16);
    // A ledger, numbered down the first column, then the second.
    const at0 = (i: number): { x: number; by: number } => ({ x: MX + Math.floor(i / perCol) * colW, by: listTop + (i % perCol) * rowH + 52 });
    listed.forEach((place, i) => {
      const { x, by } = at0(i);
      reveal(ctx, at(t, start + 0.12 + i * 0.08, 0.5), () => {
        setFont(ctx, f, "mono", 22, 500);
        text(ctx, String(i + 1).padStart(2, "0"), x, by - 4, { color: C.ink3 });
        setFont(ctx, f, "display", 56);
        text(ctx, ellipsize(place, Math.min(colW, WIDTH / 2) * (twoCols ? 1 : 1.9) - 96, (str) => measure(ctx, str)), x + 56, by, { color: C.ink });
      }, 14);
    });
    if (moreRow) {
      const { x, by } = at0(listed.length);
      reveal(ctx, at(t, start + 0.12 + listed.length * 0.08, 0.5), () => {
        setFont(ctx, f, "display", 52, 400, true);
        text(ctx, `and ${w.places.length - listed.length} more`, x + 56, by, { color: C.ink2 });
      }, 14);
    }
  }
  ctx.restore();
  frame(ctx, f, "paper", m, "Countries and places", wrappedTag(m));
}

/* ------------------------------------------------------------------ longest and furthest */

/** A boarding-pass panel on ink: body above a perforation, a stub below. */
function ticket(ctx: Ctx, box: Box, perfY: number): void {
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 16;
  roundRect(ctx, box.x, box.y, box.w, box.h, 30);
  ctx.fillStyle = C.surface;
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = C.ink;
  for (const x of [box.x, box.x + box.w]) { ctx.beginPath(); ctx.arc(x, perfY, 22, 0, TAU); ctx.fill(); }
  perforation(ctx, box.x + 44, box.x + box.w - 44, perfY, C.lineStrong);
}

function records(ctx: Ctx, f: Faces, t: number, m: WrappedCardModel): void {
  const w = m.w;
  ground(ctx, "ink");
  const same = Boolean(w.longest && w.furthest && w.longest.title === w.furthest.title);
  const panel = (i: number, top: number, label: string, title: string, stats: [string, string, string][]): void => {
    const p = at(t, 0.25 + i * 0.55, 0.8);
    if (p <= 0) return;
    ctx.save();
    ctx.globalAlpha = p;
    ctx.translate(0, (1 - p) * 70);
    const h = 500;
    ticket(ctx, { x: MX, y: top, w: WIDTH, h }, top + 330);
    eyebrow(ctx, f, label, MX + 52, top + 78, { size: 23, color: C.ink3 });
    const colW = (WIDTH - 104) / stats.length;
    stats.forEach(([value, final, words], k) => {
      bigStat(ctx, f, value, words, MX + 52 + k * colW, top + 268, { size: stats.length > 1 ? 150 : 190, fit: final, width: colW - 20, color: k === 0 ? C.accent : C.ink, wordsColor: C.ink2, ratio: 0.4 });
    });
    lines(ctx, f, title, MX + 52, top + 410, { sizes: [56, 50, 44], maxLines: 2, width: WIDTH - 104, color: C.ink, lead: 1.04 });
    ctx.restore();
  };
  const nightsStat = (n: number, a: number): [string, string, string] => [num(counted(n, t, a, 1.1)), num(n), n === 1 ? "night" : "nights"];
  const kmStat = (km: number, a: number): [string, string, string] => [num(counted(km, t, a, 1.4)), num(km), "km"];
  if (same && w.longest && w.furthest) {
    panel(0, 620, "Longest and furthest", w.longest.title, [nightsStat(w.longest.nights, 0.5), kmStat(w.furthest.km, 0.7)]);
  } else {
    if (w.longest) panel(0, w.furthest ? 300 : 620, "Longest trip", w.longest.title, [nightsStat(w.longest.nights, 0.5)]);
    if (w.furthest) panel(w.longest ? 1 : 0, w.longest ? 860 : 620, "Furthest trip", w.furthest.title, [kmStat(w.furthest.km, w.longest ? 1.05 : 0.5)]);
  }
  frame(ctx, f, "ink", m, same ? "Your big one" : "Longest and furthest", wrappedTag(m));
}

/* ------------------------------------------------------------------ copies and stars */

/** Up to 60 marks, 15 a row, popping in one after another from `start`. Returns the bottom of the grid. */
function unitGrid(ctx: Ctx, t: number, n: number, top: number, start: number, mark: (i: number, x: number, y: number, r: number) => void): number {
  const shown = Math.min(n, 60), per = 15, cell = WIDTH / per, r = cell * 0.3;
  for (let i = 0; i < shown; i++) {
    const p = at(t, start + i * (1.3 / shown), 0.3);
    if (p <= 0) continue;
    ctx.save();
    ctx.globalAlpha *= p;
    mark(i, MX + (i % per) * cell + cell / 2, top + Math.floor(i / per) * cell + cell / 2, r * lerp(0.4, 1, p));
    ctx.restore();
  }
  return top + Math.ceil(shown / per) * cell;
}

function copies(ctx: Ctx, f: Faces, t: number, m: WrappedCardModel): void {
  const w = m.w;
  ground(ctx, "paper");
  const both = (w.copies > 0 || w.bookedCopies > 0) && w.stars > 0;
  // One block alone sits lower, nearer the middle of the card.
  let y = both ? 440 : 700;
  let clock = 0.15;
  if (w.copies > 0 || w.bookedCopies > 0) {
    const start = clock;
    const lead = w.copies > 0 ? w.copies : w.bookedCopies;
    const words = w.copies > 0 ? (w.copies === 1 ? "copy of your trips" : "copies of your trips") : w.bookedCopies === 1 ? "copy of your trips booked" : "copies of your trips booked";
    reveal(ctx, at(t, start), () => {
      bigStat(ctx, f, num(counted(lead, t, start, 1.2)), words, MX, y, { size: 220, fit: num(lead), color: w.copies > 0 ? C.accent : C.ok, wordsColor: C.ink2, ratio: 0.3 });
    });
    // One mark a copy; the ones that went on to be booked are filled.
    const booked = Math.min(w.bookedCopies, lead);
    y = unitGrid(ctx, t, lead, y + 64, 0.6, (i, x, cy, r) => {
      ctx.beginPath(); ctx.arc(x, cy, r, 0, TAU);
      if (i < booked) { ctx.fillStyle = C.ok; ctx.fill(); } else { ctx.strokeStyle = C.ink; ctx.lineWidth = 4; ctx.stroke(); }
    });
    const legend = [
      w.copies > 0 && booked > 0 ? `${num(w.bookedCopies)} ${w.bookedCopies === 1 ? "was" : "were"} booked` : null,
      lead > 60 ? `+${num(lead - 60)} more` : null,
    ].filter(Boolean).join("  ·  ");
    if (legend) {
      const ly = y + 54;
      reveal(ctx, at(t, 2.1), () => {
        if (booked > 0) { ctx.fillStyle = C.ok; ctx.beginPath(); ctx.arc(MX + 13, ly - 9, 13, 0, TAU); ctx.fill(); }
        eyebrow(ctx, f, legend, MX + (booked > 0 ? 40 : 0), ly, { size: 23, color: C.ink2 });
      }, 12);
      y = ly;
    }
    clock = 2.1;
  }
  if (w.stars > 0) {
    const start = clock;
    const top = both ? Math.max(y + 110, 800) : y - 440;
    const base = top + (both ? 230 : 440);
    if (both) reveal(ctx, at(t, start - 0.2), () => { ctx.fillStyle = C.lineStrong; ctx.fillRect(MX, top, WIDTH, 2); });
    reveal(ctx, at(t, start), () => {
      bigStat(ctx, f, num(counted(w.stars, t, start, 1.2)), w.stars === 1 ? "star from travelers" : "stars from travelers", MX, base, { size: 220, fit: num(w.stars), color: C.ink, wordsColor: C.ink2, ratio: 0.3 });
    });
    unitGrid(ctx, t, w.stars, base + 64, start + 0.4, (_, x, cy, r) => star(ctx, x, cy, r * 1.25, "#d99a1e"));
    if (w.stars > 60) {
      reveal(ctx, at(t, start + 1.8), () => eyebrow(ctx, f, `+${num(w.stars - 60)} more`, MX, base + 64 + 4 * (WIDTH / 15) + 54, { size: 23, color: C.ink2 }), 12);
    }
  }
  frame(ctx, f, "paper", m, w.copies > 0 || w.bookedCopies > 0 ? (w.stars > 0 ? "Copied and starred" : "Copied") : "Your stars", wrappedTag(m));
}

/* ------------------------------------------------------------------ most copied */

function mostCopied(ctx: Ctx, f: Faces, t: number, m: WrappedCardModel): void {
  const w = m.w;
  ground(ctx, "ink");
  const top = w.mostCopied;
  if (!top) { frame(ctx, f, "ink", m, "Most copied", wrappedTag(m)); return; }
  const card = at(t, 0.15, 0.9);
  reveal(ctx, card, () => {
    ctx.save();
    ctx.translate(W / 2, 600);
    ctx.rotate(lerp(-0.08, -0.03, card));
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = 50;
    ctx.shadowOffsetY = 20;
    const bw = 860, bh = 600;
    roundRect(ctx, -bw / 2, -bh / 2, bw, bh, 22);
    ctx.fillStyle = C.surface;
    ctx.fill();
    ctx.shadowColor = "transparent";
    const inner = { x: -bw / 2 + 22, y: -bh / 2 + 22, w: bw - 44, h: bh - 120 };
    ctx.save();
    roundRect(ctx, inner.x, inner.y, inner.w, inner.h, 12);
    ctx.clip();
    wash(ctx, top.title, inner);
    ctx.restore();
    ctx.restore();
  }, 80);
  const s = span(t, 1.35, 1.6);
  if (s > 0) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, s * 1.5);
    ctx.translate(W - MX - 150, 820);
    ctx.scale(lerp(1.5, 1, ease.outCubic(s)), lerp(1.5, 1, ease.outCubic(s)));
    const size = 150 * 2 + 60;
    const ink = cached(`stamp|${f.display}|${w.year}`, size, size, (g) => stamp(g, f, size / 2, size / 2, 150, { word: "Copied", ring: `MOST COPIED ${w.year}` }, SUN, -0.2));
    if (ink) ctx.drawImage(ink, -size / 2, -size / 2);
    ctx.restore();
  }
  reveal(ctx, at(t, 0.8), () => {
    const end = lines(ctx, f, top.title, MX, 1090, { sizes: [104, 92, 80, 68], maxLines: 3, color: CREAM, lead: 0.98 });
    setFont(ctx, f, "display", 72, 400, true);
    text(ctx, `Copied ${num(counted(top.copies, t, 1.2, 1.2))} ${top.copies === 1 ? "time" : "times"}`, MX, Math.min(end + 40, 1470), { color: SUN });
  }, 30);
  frame(ctx, f, "ink", m, "Most copied", wrappedTag(m), m.tripUrl ? { cta: "Copy this trip", url: m.tripUrl } : {});
}

/* ------------------------------------------------------------------ outro */

function outro(ctx: Ctx, f: Faces, t: number, m: WrappedCardModel): void {
  const w = m.w;
  ground(ctx, "accent");
  reveal(ctx, at(t, 0.1), () => {
    setFont(ctx, f, "display", 132);
    text(ctx, `Your ${w.year},`, MX, 410, { color: CREAM });
    setFont(ctx, f, "display", 132, 400, true);
    text(ctx, "wrapped.", MX, 534, { color: CREAM });
  });
  const stats = outroStats(w);
  const cols = 2, colW = WIDTH / cols, rowH = stats.length > 4 ? 206 : 236, top = 610;
  stats.forEach((s, i) => {
    const p = at(t, 0.6 + i * 0.22, 0.6);
    const x = MX + (i % cols) * colW, y = top + Math.floor(i / cols) * rowH;
    reveal(ctx, p, () => {
      ctx.fillStyle = "rgba(255,250,244,0.4)";
      ctx.fillRect(x, y, colW - (i % cols === 0 ? 36 : 0), 2);
      bigStat(ctx, f, s.value, "", x, y + 136, { size: 128, width: colW - 40, color: CREAM, wordsColor: CREAM });
      eyebrow(ctx, f, s.label, x + 2, y + 184, { size: 22, color: CREAM2 });
    }, 22);
  });
  reveal(ctx, at(t, 0.8 + stats.length * 0.22), () => {
    setFont(ctx, f, "display", 92, 400, true);
    text(ctx, `See you in ${w.year + 1}.`, MX, 1470, { color: CREAM });
  }, 20);
  frame(ctx, f, "accent", m, `Wrapped ${w.year}`, m.handle ? `@${m.handle}` : null);
}
