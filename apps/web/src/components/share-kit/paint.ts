import type { VerifiedLevel } from "@trip/protocol";
import { hashString } from "../../lib/format";
import { VERIFIED_LABEL, type Box, type XY } from "./helpers";

/*
 * Canvas primitives in the brand's light palette. The exported cards are always the light theme: a story is
 * seen on someone else's phone, so it should look the same whatever the sharer's settings.
 */

export const W = 1080;
export const H = 1920;
/** Side margin. Instagram and TikTok cover roughly the top 220 and bottom 280 px with their own UI. */
export const MX = 84;
export const SAFE_TOP = 196;
export const FOOTER_Y = 1560;

export const C = {
  paper: "#f4efe5", surface: "#fffdf8", sunken: "#ebe4d6", ink: "#1b1915", ink2: "#57524a", ink3: "#6b6558",
  accent: "#d2391d", accentDeep: "#b23018", accentInk: "#fffaf4", accentSoft: "#fbe2d9", ok: "#24744f",
  line: "rgba(27,25,21,0.11)", lineStrong: "rgba(27,25,21,0.24)", grid: "rgba(27,25,21,0.075)",
} as const;
export const DAY = ["#0b7b77", "#a56700", "#7a5ab5", "#c53a5d", "#357c3d", "#2f6fc0", "#ad5a22"] as const;
export const dayColor = (i: number): string => DAY[((i % 7) + 7) % 7]!;

export interface Faces { display: string; text: string; mono: string }
export type Ctx = CanvasRenderingContext2D;
export type Align = "left" | "center" | "right";

export function setFont(ctx: Ctx, f: Faces, kind: keyof Faces, size: number, weight = 400, italic = false): void {
  ctx.font = `${italic ? "italic " : ""}${weight} ${size}px ${f[kind]}`;
}

/** Width of `s` in the current font with `tracking` px between letters. */
export function measure(ctx: Ctx, s: string, tracking = 0): number {
  if (!tracking) return ctx.measureText(s).width;
  let w = 0;
  for (const ch of s) w += ctx.measureText(ch).width;
  return w + tracking * Math.max(0, [...s].length - 1);
}

/** Draws text at a baseline, optionally letter-spaced (drawn glyph by glyph so it behaves the same in every browser). Returns the width. */
export function text(ctx: Ctx, s: string, x: number, y: number, o: { align?: Align; tracking?: number; color?: string } = {}): number {
  const tracking = o.tracking ?? 0;
  const w = measure(ctx, s, tracking);
  const x0 = o.align === "center" ? x - w / 2 : o.align === "right" ? x - w : x;
  if (o.color) ctx.fillStyle = o.color;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  if (!tracking) { ctx.fillText(s, x0, y); return w; }
  let cx = x0;
  for (const ch of s) { ctx.fillText(ch, cx, y); cx += ctx.measureText(ch).width + tracking; }
  return w;
}

/** Mono, upper case, tracked: the brand's eyebrow. */
export function eyebrow(ctx: Ctx, f: Faces, s: string, x: number, y: number, o: { size?: number; color?: string; align?: Align; weight?: number } = {}): number {
  const size = o.size ?? 26;
  setFont(ctx, f, "mono", size, o.weight ?? 500);
  return text(ctx, s.toUpperCase(), x, y, { align: o.align, tracking: size * 0.14, color: o.color ?? C.ink3 });
}

export function eyebrowWidth(ctx: Ctx, f: Faces, s: string, size = 26, weight = 500): number {
  setFont(ctx, f, "mono", size, weight);
  return measure(ctx, s.toUpperCase(), size * 0.14);
}

export function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/* ------------------------------------------------------------------ texture */

let grainTile: HTMLCanvasElement | null = null;

/** A small seeded noise tile, made once: the paper grain the app's background uses, at card scale. */
function grainCanvas(): HTMLCanvasElement {
  if (grainTile) return grainTile;
  const c = document.createElement("canvas");
  c.width = 220; c.height = 220;
  const g = c.getContext("2d");
  if (g) {
    const img = g.createImageData(c.width, c.height);
    let seed = 1337;
    const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < img.data.length; i += 4) {
      const v = rnd();
      const light = v > 0.5;
      img.data[i] = light ? 255 : 40; img.data[i + 1] = light ? 250 : 34; img.data[i + 2] = light ? 240 : 26;
      img.data[i + 3] = Math.round(Math.abs(v - 0.5) * 2 * 34);
    }
    g.putImageData(img, 0, 0);
  }
  grainTile = c;
  return c;
}

export function grain(ctx: Ctx, alpha = 0.55, box: Box = { x: 0, y: 0, w: W, h: H }): void {
  const pattern = ctx.createPattern(grainCanvas(), "repeat");
  if (!pattern) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pattern;
  ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.restore();
}

/** Warm paper: flat fill, a soft light from the top and a faint vignette. Grain is laid on last, over everything. */
export function paper(ctx: Ctx, color: string = C.paper): void {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, H);
  const light = ctx.createRadialGradient(W * 0.3, H * 0.12, 40, W * 0.3, H * 0.12, H * 0.8);
  light.addColorStop(0, "rgba(255,253,248,0.55)");
  light.addColorStop(1, "rgba(255,253,248,0)");
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, W, H);
  const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.75);
  vignette.addColorStop(0, "rgba(27,25,21,0)");
  vignette.addColorStop(1, "rgba(27,25,21,0.07)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
}

/* ------------------------------------------------------------------ images */

/** Draws an image to fill `box`, cropping the overflow around `focus` (0..1 in each axis). */
export function drawCover(ctx: Ctx, img: CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; width: number; height: number }, box: Box, focus: XY = { x: 0.5, y: 0.45 }): void {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(box.w / iw, box.h / ih);
  const sw = box.w / scale, sh = box.h / scale;
  const sx = (iw - sw) * focus.x, sy = (ih - sh) * focus.y;
  ctx.drawImage(img, sx, sy, sw, sh, box.x, box.y, box.w, box.h);
}

const WASHES: [string, string, string][] = [
  ["#f29b5c", "#c8402a", "#5b1d2e"], ["#7fd0c4", "#1f8a8a", "#0d3b4f"], ["#f5c96a", "#e07b39", "#7a2e2e"],
  ["#a8c66c", "#3f8f5f", "#12403a"], ["#f3a6a0", "#b65a86", "#3c2157"], ["#9cc4f0", "#4a78c4", "#1d2b63"], ["#e8d5a6", "#b98b4e", "#4d3622"],
];

/** The app's photo fallback (a seeded wash with contour lines), for a trip with no photos. */
export function wash(ctx: Ctx, seed: string, box: Box): void {
  const h = hashString(seed || "trip");
  const [a, b, c] = WASHES[h % WASHES.length]!;
  const angle = ((120 + (h % 60)) * Math.PI) / 180;
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2, r = Math.hypot(box.w, box.h) / 2;
  const lin = ctx.createLinearGradient(cx - Math.sin(angle) * r, cy + Math.cos(angle) * r, cx + Math.sin(angle) * r, cy - Math.cos(angle) * r);
  lin.addColorStop(0, b); lin.addColorStop(1, c);
  ctx.fillStyle = lin;
  ctx.fillRect(box.x, box.y, box.w, box.h);
  const rad = ctx.createRadialGradient(box.x + box.w * 0.18, box.y + box.h * 0.12, 0, box.x + box.w * 0.18, box.y + box.h * 0.12, box.w * 1.2);
  rad.addColorStop(0, a); rad.addColorStop(0.58, `${a}00`);
  ctx.fillStyle = rad;
  ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.save();
  ctx.beginPath(); ctx.rect(box.x, box.y, box.w, box.h); ctx.clip();
  ctx.strokeStyle = "rgba(255,255,255,0.2)";
  ctx.lineWidth = 3;
  const sx = box.w / 200, sy = box.h / 150;
  for (let i = 0; i < 9; i++) {
    const o = (h % 9) - i * 17;
    ctx.beginPath();
    ctx.moveTo(box.x - 10 * sx, box.y + (118 + o) * sy * 0.8 + box.h * 0.15);
    ctx.bezierCurveTo(box.x + 40 * sx, box.y + (92 - i * 18 + (h % 9)) * sy * 0.8 + box.h * 0.15, box.x + 90 * sx, box.y + (140 - i * 15) * sy * 0.8 + box.h * 0.15, box.x + 130 * sx, box.y + (104 - i * 17) * sy * 0.8 + box.h * 0.15);
    ctx.bezierCurveTo(box.x + 170 * sx, box.y + (88 - i * 14) * sy * 0.8 + box.h * 0.15, box.x + 190 * sx, box.y + (84 - i * 14) * sy * 0.8 + box.h * 0.15, box.x + 215 * sx, box.y + (100 - i * 18) * sy * 0.8 + box.h * 0.15);
    ctx.stroke();
  }
  ctx.restore();
}

/* ------------------------------------------------------------------ brand */

/** The mark: a lantern-red sun over a horizon line (the 32-unit SVG from components/ui/Logo). */
export function mark(ctx: Ctx, x: number, y: number, size: number, o: { line?: string; sun?: string } = {}): void {
  const k = size / 32;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, k);
  ctx.fillStyle = o.sun ?? C.accent;
  ctx.beginPath(); ctx.arc(16, 14, 9, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = o.line ?? C.ink;
  ctx.lineCap = "round";
  ctx.lineWidth = 2.2;
  ctx.beginPath(); ctx.moveTo(3, 22.5); ctx.lineTo(29, 22.5); ctx.stroke();
  ctx.globalAlpha = 0.45;
  ctx.beginPath(); ctx.moveTo(8, 27); ctx.lineTo(24, 27); ctx.stroke();
  ctx.restore();
}

/** Mark and "Trip Studio" with the wordmark's baseline at `y`. Returns the width. */
export function wordmark(ctx: Ctx, f: Faces, x: number, y: number, size: number, color: string, o: { align?: Align; sun?: string } = {}): number {
  const markSize = size * 1.3;
  setFont(ctx, f, "display", size);
  const tw = measure(ctx, "Trip Studio");
  const w = markSize + size * 0.28 + tw;
  const x0 = o.align === "center" ? x - w / 2 : o.align === "right" ? x - w : x;
  mark(ctx, x0, y - markSize * 0.8, markSize, { line: color, sun: o.sun });
  setFont(ctx, f, "display", size);
  text(ctx, "Trip Studio", x0 + markSize + size * 0.28, y, { color });
  return w;
}

export function arrow(ctx: Ctx, x: number, y: number, len: number, color: string, width = 3, head = 9): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x, y); ctx.lineTo(x + len, y);
  ctx.moveTo(x + len - head, y - head); ctx.lineTo(x + len, y); ctx.lineTo(x + len - head, y + head);
  ctx.stroke();
  ctx.restore();
}

/** Text with "→" drawn as a vector arrow (the brand faces do not all carry the glyph). Returns the width. */
export function arrowText(ctx: Ctx, s: string, x: number, y: number, o: { color: string; tracking?: number; arrowW?: number; gap?: number; dryRun?: boolean; align?: Align; arrowColor?: string }): number {
  const parts = s.split("→").map((p) => p.trim());
  const size = parseFloat(/(\d+(?:\.\d+)?)px/.exec(ctx.font)?.[1] ?? "30");
  const arrowW = o.arrowW ?? size * 0.9;
  const gap = o.gap ?? size * 0.32;
  const widths = parts.map((p) => measure(ctx, p, o.tracking ?? 0));
  const total = widths.reduce((a, b) => a + b, 0) + (parts.length - 1) * (arrowW + gap * 2);
  if (o.dryRun) return total;
  let cx = o.align === "center" ? x - total / 2 : o.align === "right" ? x - total : x;
  parts.forEach((p, i) => {
    if (i > 0) {
      arrow(ctx, cx + gap, y - size * 0.33, arrowW, o.arrowColor ?? o.color, Math.max(2, size * 0.075), size * 0.2);
      cx += arrowW + gap * 2;
    }
    text(ctx, p, cx, y, { color: o.color, tracking: o.tracking });
    cx += widths[i]!;
  });
  return total;
}

/** A row of dots: the perforation between a card's body and its stub. */
export function perforation(ctx: Ctx, x1: number, x2: number, y: number, color: string, gap = 16, r = 2.6): void {
  ctx.save();
  ctx.fillStyle = color;
  for (let x = x1; x <= x2; x += gap) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }
  ctx.restore();
}

export type FooterTheme = "light" | "dark" | "accent";
const FOOT: Record<FooterTheme, { fg: string; fg2: string; rule: string; sun: string }> = {
  light: { fg: C.ink, fg2: C.ink3, rule: C.lineStrong, sun: C.accent },
  dark: { fg: "#fffaf4", fg2: "rgba(255,250,244,0.72)", rule: "rgba(255,250,244,0.34)", sun: "#ff6b47" },
  accent: { fg: C.accentInk, fg2: "rgba(255,250,244,0.82)", rule: "rgba(255,250,244,0.45)", sun: C.accentInk },
};

/** Every card's stub: the wordmark, and the way to copy the trip. */
/** `cta`: false for the wordmark alone, or other words than "Copy this trip" (Wrapped says "Copy my trips"). */
export function footer(ctx: Ctx, f: Faces, shortUrl: string, theme: FooterTheme, o: { cta?: boolean | string } = {}): void {
  const t = FOOT[theme];
  perforation(ctx, MX, W - MX, FOOTER_Y, t.rule);
  wordmark(ctx, f, MX, 1656, 50, t.fg, { sun: t.sun });
  if (o.cta === false) { eyebrow(ctx, f, "Planned with Trip Studio", W - MX, 1650, { size: 21, color: t.fg2, align: "right" }); return; }
  setFont(ctx, f, "text", 34, 650);
  const cta = typeof o.cta === "string" ? o.cta : "Copy this trip";
  const ctaW = measure(ctx, cta);
  text(ctx, cta, W - MX - 44, 1630, { align: "right", color: t.fg });
  arrow(ctx, W - MX - 30, 1619, 30, t.fg, 3.4, 9);
  setFont(ctx, f, "mono", 25, 400);
  let url = shortUrl;
  while (url.length > 12 && measure(ctx, url) > Math.max(ctaW + 44, 520)) url = `${url.slice(0, -2)}…`.replace(/……$/, "…");
  text(ctx, url, W - MX, 1674, { align: "right", color: t.fg2 });
}

/** Outlined pill with mono text. Returns its width. Anchored at its top-right when align is right. */
export function pill(ctx: Ctx, f: Faces, s: string, x: number, y: number, o: { color: string; fill?: string; stroke?: string; size?: number; h?: number; align?: Align; icon?: (cx: number, cy: number) => number }): number {
  const size = o.size ?? 22;
  const h = o.h ?? size * 2.2;
  const iconW = o.icon ? size * 1.25 : 0;
  const w = eyebrowWidth(ctx, f, s, size) + h * 0.9 + iconW;
  const x0 = o.align === "right" ? x - w : o.align === "center" ? x - w / 2 : x;
  roundRect(ctx, x0, y, w, h, h / 2);
  if (o.fill) { ctx.fillStyle = o.fill; ctx.fill(); }
  if (o.stroke) { ctx.strokeStyle = o.stroke; ctx.lineWidth = 2; ctx.stroke(); }
  if (o.icon) o.icon(x0 + h * 0.45 + size * 0.45, y + h / 2);
  eyebrow(ctx, f, s, x0 + h * 0.45 + iconW, y + h / 2 + size * 0.36, { size, color: o.color });
  return w;
}

export function demoPill(ctx: Ctx, f: Faces, x: number, y: number, light: boolean): void {
  pill(ctx, f, "Demo trip", x, y, { align: "right", color: light ? C.ink : "#fffaf4", stroke: light ? C.ink : "rgba(255,250,244,0.8)", fill: light ? "rgba(255,253,248,0.6)" : "rgba(0,0,0,0.18)", size: 22 });
}

export function check(ctx: Ctx, cx: number, cy: number, s: number, color: string, width = 3): void {
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.beginPath(); ctx.moveTo(cx - s * 0.5, cy); ctx.lineTo(cx - s * 0.12, cy + s * 0.38); ctx.lineTo(cx + s * 0.55, cy - s * 0.4); ctx.stroke();
  ctx.restore();
}

/* ------------------------------------------------------------------ glyphs */

/** A filled plane, nose along +x, about 2 units long. */
export function plane(ctx: Ctx, x: number, y: number, angle: number, size: number, color: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(size / 24, size / 24);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(12, 0);
  ctx.bezierCurveTo(12, -1.6, 10.5, -2, 9, -2);
  ctx.lineTo(3, -2); ctx.lineTo(-3.5, -11); ctx.lineTo(-6.5, -11); ctx.lineTo(-3, -2);
  ctx.lineTo(-8, -2); ctx.lineTo(-10.5, -5.5); ctx.lineTo(-12.5, -5.5); ctx.lineTo(-11, 0);
  ctx.lineTo(-12.5, 5.5); ctx.lineTo(-10.5, 5.5); ctx.lineTo(-8, 2); ctx.lineTo(-3, 2);
  ctx.lineTo(-6.5, 11); ctx.lineTo(-3.5, 11); ctx.lineTo(3, 2); ctx.lineTo(9, 2);
  ctx.bezierCurveTo(10.5, 2, 12, 1.6, 12, 0);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** A rubber stamp: two rings, curved text, a word across the middle, and ink that did not take everywhere. */
export function stamp(ctx: Ctx, f: Faces, cx: number, cy: number, r: number, level: VerifiedLevel | { word: string; ring: string }, color: string, rotation = -0.22): void {
  const label = typeof level === "string" ? VERIFIED_LABEL[level] : level;
  const layer = document.createElement("canvas");
  const size = Math.ceil(r * 2 + 20);
  layer.width = size; layer.height = size;
  const g = layer.getContext("2d");
  if (!g) return;
  const c = size / 2;
  g.strokeStyle = color; g.fillStyle = color;
  g.lineWidth = r * 0.045;
  g.beginPath(); g.arc(c, c, r, 0, Math.PI * 2); g.stroke();
  g.lineWidth = r * 0.02;
  g.beginPath(); g.arc(c, c, r * 0.8, 0, Math.PI * 2); g.stroke();
  // ring text, centred on the top
  setFont(g, f, "mono", Math.round(r * 0.13), 500);
  const ring = `${label.ring} · TRIP STUDIO · `;
  const chars = [...ring];
  const step = (Math.PI * 2) / chars.length;
  chars.forEach((ch, i) => {
    g.save();
    g.translate(c, c);
    g.rotate(-Math.PI / 2 + i * step);
    g.translate(r * 0.9, 0);
    g.rotate(Math.PI / 2);
    g.textAlign = "center";
    g.fillText(ch, 0, r * 0.045);
    g.restore();
  });
  // the word, on a band
  setFont(g, f, "display", Math.round(r * 0.42), 400);
  const word = label.word.toUpperCase();
  g.fillRect(c - r * 0.92, c - r * 0.25, r * 1.84, r * 0.5);
  g.globalCompositeOperation = "destination-out";
  g.textAlign = "center";
  g.fillText(word, c, c + r * 0.15, r * 1.7);
  g.globalCompositeOperation = "source-over";
  // stars either side of the band
  for (const side of [-1, 1]) {
    g.beginPath(); g.arc(c + side * r * 0.55, c + r * 0.48, r * 0.035, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(c + side * r * 0.55, c - r * 0.48, r * 0.035, 0, Math.PI * 2); g.fill();
  }
  // worn ink
  g.globalCompositeOperation = "destination-out";
  let seed = hashString(label.word);
  const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 520; i++) {
    g.globalAlpha = 0.25 + rnd() * 0.6;
    g.beginPath(); g.arc(rnd() * size, rnd() * size, 0.6 + rnd() * r * 0.018, 0, Math.PI * 2); g.fill();
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.globalAlpha = 0.92;
  ctx.drawImage(layer, -size / 2, -size / 2);
  ctx.restore();
}

/** A barcode from a seed: decorative, but the same trip always prints the same bars. */
export function barcode(ctx: Ctx, x: number, y: number, w: number, h: number, seed: string, color: string): void {
  let s = hashString(seed || "trip");
  const rnd = (): number => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  ctx.fillStyle = color;
  let cx = x;
  while (cx < x + w) {
    const bar = 2 + Math.floor(rnd() * 4) * 2;
    if (cx + bar > x + w) break;
    ctx.fillRect(cx, y, bar, h);
    cx += bar + 3 + Math.floor(rnd() * 3) * 3;
  }
}
