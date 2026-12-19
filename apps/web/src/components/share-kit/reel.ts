import { clamp01, ease, fitText, lerp, plural, reelBeats, span, type ReelBeat, type ShareModel, type XY } from "./helpers";
import type { Assets } from "./cards";
import { arrow, arrowText, C, demoPill, drawCover, eyebrow, footer, grain, H, measure, MX, paper, plane, roundRect, setFont, text, W, wash, type Ctx } from "./paint";
import { drawAwayArc, drawAwayPill, drawGlobe, drawGraticule, drawLabel, drawLeg, drawLegDistance, drawPin, drawRings, drawScale, layoutMap, type MapLayout } from "./routeMap";

/*
 * The route reel: eight seconds, 1080 by 1920. The line draws itself (eased, longer legs take longer), a pin drops
 * at each base with its name and nights, a day counter rolls along, and it ends on the title and "Copy this trip".
 * `drawReel` paints any moment from scratch, so the preview, the reduced-motion still and the recording agree.
 */

export const REEL_SECONDS = 8;
const ROUTE_FROM = 0.55;
const ROUTE_TO = 6.0;
const END_AT = 6.15;
/** The moment shown as a still when motion is reduced: the whole route, before the end card. */
export const REEL_STILL = ROUTE_TO + 0.1;

export interface ReelScene {
  m: ShareModel;
  a: Assets;
  L: MapLayout;
  beats: ReelBeat[];
  base: HTMLCanvasElement;
  pinAt: number[];
  firstDay: number[];
  lastDay: number[];
  endFrom: XY;
}

const MAP_BOX = { x: 36, y: 392, w: W - 72, h: 960 };

export function buildReel(m: ShareModel, a: Assets): ReelScene {
  const base = document.createElement("canvas");
  base.width = W; base.height = H;
  const ctx = base.getContext("2d")!;
  const f = a.faces;
  const L = layoutMap(ctx, f, m.route, MAP_BOX, { pin: 30, label: 58, nights: 21 });

  paper(ctx);
  drawGraticule(ctx, f, L);
  drawRings(ctx, f, L);
  drawScale(ctx, f, L);
  footer(ctx, f, m.shortUrl, "light");

  const stops = m.route.stops;
  const beats = reelBeats({
    legPx: L.legs.map((l) => l.len),
    stopNights: stops.map((s) => (s.kind === "base" ? s.nights : 0)),
    legTo: m.route.legs.map((l) => l.to),
    arrive: L.away != null,
    depart: L.away != null,
    from: ROUTE_FROM,
    to: ROUTE_TO,
  });

  const pinAt = stops.map((_, i) => {
    if (i === 0) return beats.find((b) => b.kind === "arrive")?.end ?? ROUTE_FROM;
    const legIndex = m.route.legs.findIndex((l) => l.to === i);
    return legIndex >= 0 ? (beats.find((b) => b.kind === "leg" && b.leg === legIndex)?.end ?? ROUTE_TO) : ROUTE_TO;
  });

  let cum = 0;
  const firstDay: number[] = [], lastDay: number[] = [];
  for (const s of stops) {
    firstDay.push(Math.min(m.dayCount, cum + 1));
    if (s.kind === "base") cum += s.nights;
    lastDay.push(Math.max(firstDay[firstDay.length - 1]!, Math.min(m.dayCount, cum)));
  }

  const last = L.pts[L.pts.length - 1] ?? { x: W / 2, y: H / 2 };
  return { m, a, L, beats, base, pinAt, firstDay, lastDay, endFrom: L.away ? L.away.anchor : last };
}

function dayValue(s: ReelScene, t: number): number {
  let v = 1;
  for (const b of s.beats) {
    const target = b.kind === "leg" ? s.firstDay[s.m.route.legs[b.leg!]?.to ?? 0] : b.kind === "stay" ? s.lastDay[b.stop!] : b.kind === "depart" ? s.m.dayCount : 1;
    if (target == null) continue;
    if (t >= b.end) { v = target; continue; }
    if (t > b.start) v = lerp(v, target, ease.inOutCubic(span(t, b.start, b.end)));
    break;
  }
  return v;
}

/** The odometer: two (or three) digits that roll up as the trip goes on. */
function counter(ctx: Ctx, s: ReelScene, t: number, x: number, y: number): void {
  const f = s.a.faces;
  const v = Math.max(1, dayValue(s, t));
  const n = Math.floor(v + 1e-6);
  const roll = ease.inOutCubic(clamp01((v - n - 0.3) / 0.7));
  const width = Math.max(2, String(s.m.dayCount).length);
  const now = String(n).padStart(width, "0"), next = String(Math.min(n + 1, 999)).padStart(width, "0");
  const size = 156;
  setFont(ctx, f, "display", size);
  const cell = Math.max(...Array.from({ length: 10 }, (_, d) => measure(ctx, String(d)))) * 0.98;
  const travel = size * 0.74;
  ctx.save();
  ctx.beginPath(); ctx.rect(x - 6, y - size * 0.74, cell * width + 12, size * 0.74 + 6); ctx.clip();
  for (let i = 0; i < width; i++) {
    const cx = x + cell * i + cell / 2;
    if (now[i] === next[i] || roll <= 0) { text(ctx, now[i]!, cx, y, { align: "center", color: C.ink }); continue; }
    ctx.globalAlpha = 1 - roll;
    text(ctx, now[i]!, cx, y - roll * travel, { align: "center", color: C.ink });
    ctx.globalAlpha = roll;
    text(ctx, next[i]!, cx, y + (1 - roll) * travel, { align: "center", color: C.ink });
    ctx.globalAlpha = 1;
  }
  ctx.restore();
  setFont(ctx, f, "mono", 34, 400);
  text(ctx, `/ ${String(s.m.dayCount).padStart(width, "0")}`, x + cell * width + 18, y, { color: C.ink3 });
}

/** "Staying in Lisbon": what the line is doing right now, fading in as each beat starts. */
function nowPanel(ctx: Ctx, s: ReelScene, t: number): void {
  const f = s.a.faces;
  const beat = s.beats.find((b) => t >= b.start && t < b.end) ?? (t >= (s.beats[s.beats.length - 1]?.end ?? 0) ? s.beats[s.beats.length - 1] : s.beats[0]);
  if (!beat) return;
  const away = s.L.away;
  const stops = s.m.route.stops;
  let label = "", name = "", sub = "";
  if (beat.kind === "arrive") { label = "Flying in from"; name = away?.city ?? away?.code ?? "Home"; sub = away?.km ? `${away.km.toLocaleString("en-US")} km` : ""; }
  else if (beat.kind === "depart") { label = "Flying home to"; name = away?.city ?? away?.code ?? "Home"; sub = plural(s.m.dayCount, "day"); }
  else if (beat.kind === "stay") { const st = stops[beat.stop!]; label = "Staying in"; name = st?.name ?? ""; sub = st ? plural(st.nights, "night") : ""; }
  else {
    const leg = s.m.route.legs[beat.leg!];
    const to = leg ? stops[leg.to] : undefined;
    const next = to?.kind === "base" ? to : stops.slice((leg?.to ?? 0) + 1).find((x) => x.kind === "base");
    label = leg?.mode === "flight" ? "Flying on to" : "On the way to";
    name = next?.name ?? to?.code ?? "";
    sub = to?.kind === "home" ? "Home" : leg?.mode === "flight" ? "By air" : "Overland";
  }
  const k = ease.outCubic(span(t, beat.start, beat.start + 0.35));
  ctx.save();
  ctx.globalAlpha = k;
  const dy = (1 - k) * 16;
  eyebrow(ctx, f, label, W - MX, 1404 + dy, { size: 22, align: "right" });
  const fitted = fitText(name, 520, 1, [80, 68, 58, 50], (str, size) => { setFont(ctx, f, "display", size); return measure(ctx, str); });
  setFont(ctx, f, "display", fitted.size);
  text(ctx, fitted.lines[0] ?? "", W - MX, 1486 + dy, { align: "right", color: C.ink });
  if (sub) eyebrow(ctx, f, sub, W - MX, 1530 + dy, { size: 21, align: "right", color: C.accentDeep });
  ctx.restore();
}

function endCard(ctx: Ctx, s: ReelScene, t: number): void {
  const { m, a } = s;
  const f = a.faces;
  const p = ease.inOutCubic(span(t, END_AT, END_AT + 0.7));
  if (p <= 0) return;
  const r = p * Math.hypot(Math.max(s.endFrom.x, W - s.endFrom.x), Math.max(s.endFrom.y, H - s.endFrom.y));
  ctx.save();
  ctx.beginPath(); ctx.arc(s.endFrom.x, s.endFrom.y, r, 0, Math.PI * 2); ctx.clip();
  const img = m.cover ? a.images.get(m.cover) : undefined;
  const zoom = 1.08 - 0.06 * ease.outCubic(span(t, END_AT, REEL_SECONDS));
  ctx.save();
  ctx.translate(W / 2, H / 2); ctx.scale(zoom, zoom); ctx.translate(-W / 2, -H / 2);
  if (img) drawCover(ctx, img, { x: 0, y: 0, w: W, h: H }, { x: 0.5, y: 0.42 }); else wash(ctx, m.title, { x: 0, y: 0, w: W, h: H });
  ctx.restore();
  const shade = ctx.createLinearGradient(0, 0, 0, H);
  shade.addColorStop(0, "rgba(12,10,8,0.55)");
  shade.addColorStop(0.35, "rgba(12,10,8,0.62)");
  shade.addColorStop(1, "rgba(12,10,8,0.92)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);

  const rise = (from: number, dur = 0.45): { a: number; dy: number } => { const k = ease.outCubic(span(t, from, from + dur)); return { a: k, dy: (1 - k) * 34 }; };
  const e1 = rise(END_AT + 0.35), e2 = rise(END_AT + 0.42, 0.55), e3 = rise(END_AT + 0.58), e4 = rise(END_AT + 0.86);

  const fitted = fitText(m.title, W - MX * 2, 3, [160, 144, 128, 116, 104, 96], (str, size) => { setFont(ctx, f, "display", size); return measure(ctx, str); });
  const lead = fitted.size * 0.94;
  const firstY = 760;
  ctx.globalAlpha = e1.a;
  eyebrow(ctx, f, [m.country && m.country !== m.destination ? m.country : m.destination, m.dates].filter(Boolean).join("  ·  "), MX, firstY - fitted.size * 0.86 - 14 + e1.dy, { size: 25, color: "rgba(255,250,244,0.85)" });
  ctx.globalAlpha = e2.a;
  setFont(ctx, f, "display", fitted.size);
  fitted.lines.forEach((line, i) => text(ctx, line, MX - fitted.size * 0.03, firstY + i * lead + e2.dy, { color: "#fffaf4" }));
  let y = firstY + (fitted.lines.length - 1) * lead + 92;
  ctx.globalAlpha = e3.a;
  if (m.ticket.includes("→")) {
    setFont(ctx, f, "mono", 38, 500);
    arrowText(ctx, m.ticket, MX, y + e3.dy, { color: "rgba(255,250,244,0.9)", tracking: 2, arrowColor: "#ff8a6c" });
    y += 40;
  }
  setFont(ctx, f, "text", 32, 500);
  text(ctx, [plural(m.nights, "night"), m.travelers, m.cost.spent ? `${m.cost.spent} per person` : `${m.cost.planned} per person`].join("  ·  "), MX, y + 26 + e3.dy, { color: "rgba(255,250,244,0.78)" });

  // The ask.
  const pop = ease.outBack(span(t, END_AT + 0.86, END_AT + 1.3), 1.4);
  const by = 1230;
  setFont(ctx, f, "text", 52, 650);
  const label = "Copy this trip";
  const lw = measure(ctx, label);
  const bw = lw + 100 + 56, bh = 132;
  ctx.globalAlpha = e4.a;
  ctx.save();
  ctx.translate(MX + bw / 2, by + bh / 2);
  ctx.scale(0.85 + 0.15 * pop, 0.85 + 0.15 * pop);
  ctx.translate(-(MX + bw / 2), -(by + bh / 2));
  ctx.shadowColor = "rgba(210,57,29,0.55)"; ctx.shadowBlur = 40; ctx.shadowOffsetY = 12;
  roundRect(ctx, MX, by, bw, bh, bh / 2);
  ctx.fillStyle = C.accent; ctx.fill();
  ctx.shadowColor = "transparent";
  setFont(ctx, f, "text", 52, 650);
  text(ctx, label, MX + 56, by + bh / 2 + 18, { color: C.accentInk });
  arrow(ctx, MX + 56 + lw + 26, by + bh / 2, 40, C.accentInk, 5, 12);
  ctx.restore();
  setFont(ctx, f, "mono", 30, 400);
  text(ctx, m.shortUrl, MX + 6, by + bh + 64 + e4.dy, { color: "rgba(255,250,244,0.8)" });
  ctx.globalAlpha = 1;
  footer(ctx, f, m.shortUrl, "dark", { cta: false });
  grain(ctx, 0.35);
  ctx.restore();
}

/** Paints the reel at time `t` seconds. */
export function drawReel(ctx: Ctx, s: ReelScene, t: number): void {
  const { m, a, L } = s;
  const f = a.faces;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(s.base, 0, 0);

  // Title and header.
  const intro = ease.outCubic(span(t, 0, 0.6));
  ctx.save();
  ctx.globalAlpha = 0.25 + 0.75 * intro;
  eyebrow(ctx, f, m.dates || "The route", MX, 214, { size: 25 });
  if (m.demo) demoPill(ctx, f, W - MX, 176, true);
  else eyebrow(ctx, f, `@${m.author.handle}`, W - MX, 214, { size: 25, align: "right" });
  ctx.globalAlpha = intro;
  const fitted = fitText(m.destination, W - MX * 2, 1, [140, 124, 108, 96, 84], (str, size) => { setFont(ctx, f, "display", size); return measure(ctx, str); });
  setFont(ctx, f, "display", fitted.size);
  text(ctx, fitted.lines[0] ?? "", MX - 4, 344 + (1 - intro) * 30, { color: C.ink });
  ctx.restore();

  const beat = (kind: ReelBeat["kind"], idx?: number): ReelBeat | undefined => s.beats.find((b) => b.kind === kind && (idx == null || b.leg === idx));
  const prog = (b: ReelBeat | undefined): number => (b ? ease.inOutCubic(span(t, b.start, b.end)) : 1);

  const arrive = beat("arrive"), depart = beat("depart");
  const pIn = prog(arrive), pOut = depart ? prog(depart) : 0;
  drawGlobe(ctx, f, L, { pIn, pOut, alpha: ease.outCubic(span(t, 0.2, 0.7)) });

  const heads: { head: XY; angle: number; kind: "plane" | "dot" }[] = [];
  const hin = drawAwayArc(ctx, L, "in", pIn);
  if (hin && arrive && t < arrive.end) heads.push({ ...hin, kind: "plane" });
  L.legs.forEach((leg, i) => {
    const b = beat("leg", i);
    const p = prog(b);
    const h = drawLeg(ctx, L, i, p);
    if (h && b && t > b.start && t < b.end) heads.push({ ...h, kind: leg.mode === "flight" ? "plane" : "dot" });
  });
  L.legs.forEach((_, i) => { const b = beat("leg", i); drawLegDistance(ctx, f, L, i, b ? ease.outCubic(span(t, b.end - 0.1, b.end + 0.4)) : 1); });
  const hout = drawAwayArc(ctx, L, "out", pOut);
  if (hout && depart && t > depart.start && t < depart.end) heads.push({ ...hout, kind: "plane" });

  const pillIn = ease.outBack(span(t, 0.25, 0.7), 1.2);
  if (L.away) {
    ctx.save();
    const c = L.away.anchor;
    ctx.translate(c.x, c.y); ctx.scale(0.6 + 0.4 * pillIn, 0.6 + 0.4 * pillIn); ctx.translate(-c.x, -c.y);
    drawAwayPill(ctx, f, L, clamp01(pillIn));
    ctx.restore();
  }

  L.plan.stops.forEach((_, i) => {
    const at = s.pinAt[i] ?? Infinity;
    const local = t - at;
    if (local < 0) return;
    const p = L.pts[i]!;
    const ring = span(local, 0, 0.9);
    if (ring < 1 && L.plan.stops[i]!.kind === "base") {
      ctx.save();
      ctx.strokeStyle = C.accent;
      ctx.globalAlpha = 0.55 * (1 - ring);
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(p.x, p.y, L.sizes.pin * (1 + 1.8 * ease.outCubic(ring)), 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
    drawPin(ctx, f, L, i, { scale: Math.max(0.001, ease.outBack(span(local, 0, 0.45), 2)), lift: (1 - ease.outCubic(span(local, 0, 0.35))) * 46, alpha: clamp01(local / 0.12) });
  });
  L.plan.stops.forEach((_, i) => {
    const local = t - (s.pinAt[i] ?? Infinity);
    if (local < 0.1) return;
    const k = ease.outCubic(span(local, 0.1, 0.55));
    const side = L.labels[i]?.side;
    drawLabel(ctx, f, L, i, { alpha: k, dx: (1 - k) * (side === "left" ? 18 : -18) });
  });

  for (const h of heads) {
    if (h.kind === "plane") {
      ctx.save();
      ctx.shadowColor = "rgba(27,25,21,0.3)"; ctx.shadowBlur = 10; ctx.shadowOffsetY = 4;
      plane(ctx, h.head.x, h.head.y, h.angle, 54, C.ink);
      ctx.restore();
    } else {
      ctx.save();
      ctx.fillStyle = C.ink; ctx.strokeStyle = C.surface; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(h.head.x, h.head.y, 13, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
    }
  }

  // The band under the map: the day counter, and where the line is.
  ctx.fillStyle = C.lineStrong;
  ctx.fillRect(MX, 1374, W - MX * 2, 2);
  eyebrow(ctx, f, "Day", MX, 1404, { size: 22 });
  counter(ctx, s, t, MX, 1536);
  nowPanel(ctx, s, t);

  grain(ctx, 0.5);
  endCard(ctx, s, t);
}

