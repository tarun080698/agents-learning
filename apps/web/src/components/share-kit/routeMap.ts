import {
  airportCity, arcControl, bearingDeg, clamp, fitPoints, haversineKm, graticuleStep, greatCircle, headingVector, orthographic, polylineLength,
  rayToBox, sampleQuad, scaleBar, slicePolyline, type Box, type Fit, type LatLng, type RoutePlan, type XY,
} from "./helpers";
import { C, eyebrow, eyebrowWidth, measure, plane, roundRect, setFont, text, type Ctx, type Faces } from "./paint";

/*
 * The route, drawn as a schematic on paper: no tiles, no coastlines (licensing), just a graticule, the line,
 * the bases and, when home is an ocean away, arcs off the edge to a pill and a little globe showing the crossing.
 * Laid out once; drawn either complete (the card) or a frame at a time (the reel).
 */

export interface MapSizes { pin: number; label: number; nights: number }
type Side = "right" | "left" | "top" | "bottom";
export interface LabelBox { x: number; y: number; w: number; h: number; side: Side; name: string; nights: string }

export interface MapLayout {
  box: Box;
  fit: Fit;
  plan: RoutePlan;
  pts: XY[];
  legs: { mode: "ground" | "flight"; pts: XY[]; len: number }[];
  away: { code: string; city: string | null; pill: Box; anchor: XY; inPts: XY[]; outPts: XY[]; at: LatLng | null; km: number | null } | null;
  labels: (LabelBox | null)[];
  globe: { c: XY; r: number } | null;
  sizes: MapSizes;
}

const overlap = (a: Box, b: Box): number => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};
const inside = (b: Box, outer: Box): boolean => b.x >= outer.x && b.y >= outer.y && b.x + b.w <= outer.x + outer.w && b.y + b.h <= outer.y + outer.h;
const ptIn = (p: XY, b: Box): boolean => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

export function layoutMap(ctx: Ctx, f: Faces, plan: RoutePlan, box: Box, sizes: MapSizes, o: { globe?: boolean; pad?: number } = {}): MapLayout {
  const pad = o.pad ?? 150;
  const fit = fitPoints(plan.stops.map((s) => s.at), box, { pad: { top: pad * 0.8, bottom: pad * 0.8, left: pad, right: pad }, minSpanKm: 90 });
  const pts = plan.stops.map((s) => fit.project(s.at));

  const legs = plan.legs.map((leg) => {
    const a = pts[leg.from]!, b = pts[leg.to]!;
    const bend = leg.mode === "flight" ? 0.22 : 0.07;
    const line = sampleQuad(a, arcControl(a, b, bend), b, 48);
    return { mode: leg.mode, pts: line, len: polylineLength(line) };
  });

  // Home, an ocean away: arcs leave the map towards it and end at a pill on the edge.
  let away: MapLayout["away"] = null;
  if (plan.away && pts.length > 0) {
    const centroid = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
    const centerGeo = { lat: plan.stops.reduce((a, s) => a + s.at.lat, 0) / plan.stops.length, lng: plan.stops.reduce((a, s) => a + s.at.lng, 0) / plan.stops.length };
    const heading = plan.away.at ? bearingDeg(centerGeo, plan.away.at) : 290;
    const inset = { x: box.x + 70, y: box.y + 60, w: box.w - 140, h: box.h - 120 };
    const anchor = rayToBox(centroid, headingVector(heading), inset);
    setFont(ctx, f, "mono", 28, 500);
    const pw = eyebrowWidth(ctx, f, plan.away.code, 28) + 104, ph = 64;
    const pill = { x: clamp(anchor.x - pw / 2, box.x + 8, box.x + box.w - pw - 8), y: clamp(anchor.y - ph / 2, box.y + 8, box.y + box.h - ph - 8), w: pw, h: ph };
    const end = { x: pill.x + pill.w / 2, y: pill.y + pill.h / 2 };
    const first = pts[0]!, last = pts[pts.length - 1]!;
    away = {
      code: plan.away.code, city: airportCity(plan.away.code), pill, anchor: end, at: plan.away.at, km: plan.away.km,
      inPts: sampleQuad(end, arcControl(end, first, 0.2), first, 48),
      outPts: sampleQuad(last, arcControl(last, end, 0.2), end, 48),
    };
  }

  // Labels: try each side of each base, avoiding the frame edge, other pins, labels, the pill and the line.
  const obstacles: Box[] = pts.map((p) => ({ x: p.x - sizes.pin, y: p.y - sizes.pin, w: sizes.pin * 2, h: sizes.pin * 2 }));
  if (away) obstacles.push(away.pill);
  const linePts = [...legs.flatMap((l) => l.pts), ...(away ? [...away.inPts, ...away.outPts] : [])];
  const seen = new Set<number>();
  const labels: (LabelBox | null)[] = plan.stops.map((stop, i) => {
    if (stop.kind !== "base" || stop.n == null || seen.has(stop.n)) return null;
    seen.add(stop.n);
    const p = pts[i]!;
    const name = stop.name ?? "";
    const nights = `${stop.nights} ${stop.nights === 1 ? "night" : "nights"}`;
    setFont(ctx, f, "display", sizes.label);
    const nw = measure(ctx, name);
    const mw = eyebrowWidth(ctx, f, nights, sizes.nights);
    const w = Math.max(nw, mw), h = sizes.label * 0.78 + 14 + sizes.nights;
    const gap = sizes.pin + 20;
    const options: { side: Side; b: Box; pref: number }[] = [
      { side: "right", b: { x: p.x + gap, y: p.y - h / 2, w, h }, pref: 0 },
      { side: "left", b: { x: p.x - gap - w, y: p.y - h / 2, w, h }, pref: 1 },
      { side: "bottom", b: { x: p.x - w / 2, y: p.y + gap - 6, w, h }, pref: 2 },
      { side: "top", b: { x: p.x - w / 2, y: p.y - gap - h + 6, w, h }, pref: 3 },
    ];
    let best = options[0]!, bestScore = Infinity;
    for (const opt of options) {
      let score = opt.pref * 2;
      if (!inside(opt.b, box)) score += 1000;
      for (const ob of obstacles) score += overlap(opt.b, ob) > 0 ? 400 : 0;
      for (const lp of linePts) if (ptIn(lp, opt.b)) score += 6;
      if (score < bestScore) { bestScore = score; best = opt; }
    }
    obstacles.push(best.b);
    return { ...best.b, side: best.side, name, nights };
  });

  // The globe goes in whichever corner is emptiest.
  let globe: MapLayout["globe"] = null;
  if (o.globe !== false && away?.at) {
    const r = 92;
    const cap = 40;
    const corners = [
      { x: box.x + box.w - r * 2 - 28, y: box.y + 20 }, { x: box.x + 28, y: box.y + 20 },
      { x: box.x + box.w - r * 2 - 28, y: box.y + box.h - r * 2 - cap - 20 }, { x: box.x + 28, y: box.y + box.h - r * 2 - cap - 20 },
    ];
    let bestScore = Infinity;
    for (const c of corners) {
      const b = { x: c.x - 10, y: c.y - 10, w: r * 2 + 20, h: r * 2 + cap + 20 };
      let score = 0;
      for (const ob of obstacles) score += overlap(b, ob) > 0 ? 300 : 0;
      for (const lp of linePts) if (ptIn(lp, b)) score += 8;
      if (score < bestScore) { bestScore = score; globe = { c: { x: c.x + r, y: c.y + r }, r }; }
    }
    if (bestScore >= 300) globe = null;
  }

  return { box, fit, plan, pts, legs, away, labels, globe, sizes };
}

/* ------------------------------------------------------------------ drawing */

const fmtDeg = (v: number, pos: string, neg: string, step: number): string => {
  const digits = step < 1 ? (step < 0.5 ? 2 : 1) : 0;
  return `${Math.abs(v).toFixed(digits)}°${v >= 0 ? pos : neg}`;
};

/** Graticule and degree labels, fading out towards the frame's edges. */
export function drawGraticule(ctx: Ctx, f: Faces, L: MapLayout): void {
  const { box, fit } = L;
  const layer = document.createElement("canvas");
  layer.width = Math.ceil(box.w); layer.height = Math.ceil(box.h);
  const g = layer.getContext("2d");
  if (!g) return;
  g.translate(-box.x, -box.y);
  const v = fit.view;
  const step = graticuleStep(Math.max(v.maxLat - v.minLat, v.maxLng - v.minLng));
  g.strokeStyle = C.grid;
  g.lineWidth = 2;
  g.setLineDash([2, 10]);
  g.lineCap = "round";
  setFont(g, f, "mono", 19, 400);
  g.fillStyle = C.ink3;
  for (let lat = Math.ceil(v.minLat / step) * step; lat <= v.maxLat; lat += step) {
    const y = fit.project({ lat, lng: v.minLng }).y;
    g.beginPath(); g.moveTo(box.x, y); g.lineTo(box.x + box.w, y); g.stroke();
    g.globalAlpha = 0.85;
    g.fillText(fmtDeg(lat, "N", "S", step), box.x + 18, y - 10);
    g.globalAlpha = 1;
  }
  for (let lng = Math.ceil(v.minLng / step) * step; lng <= v.maxLng; lng += step) {
    const x = fit.project({ lat: (v.minLat + v.maxLat) / 2, lng }).x;
    g.beginPath(); g.moveTo(x, box.y); g.lineTo(x, box.y + box.h); g.stroke();
    g.globalAlpha = 0.85;
    g.fillText(fmtDeg(((lng + 540) % 360) - 180, "E", "W", step), x + 10, box.y + box.h - 18);
    g.globalAlpha = 1;
  }
  g.setLineDash([]);
  g.globalCompositeOperation = "destination-in";
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const mask = g.createRadialGradient(cx, cy, Math.min(box.w, box.h) * 0.3, cx, cy, Math.max(box.w, box.h) * 0.62);
  mask.addColorStop(0, "rgba(0,0,0,1)");
  mask.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = mask;
  g.fillRect(box.x, box.y, box.w, box.h);
  ctx.drawImage(layer, box.x, box.y);
}

/** Scale bar and a north arrow, bottom left. */
export function drawScale(ctx: Ctx, f: Faces, L: MapLayout): void {
  const { km, px } = scaleBar(L.fit.kmPerPx, 170);
  const x = L.box.x + 22, y = L.box.y + L.box.h - 64;
  ctx.save();
  ctx.strokeStyle = C.ink2;
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y - 8); ctx.lineTo(x, y); ctx.lineTo(x + px, y); ctx.lineTo(x + px, y - 8);
  ctx.moveTo(x + px / 2, y); ctx.lineTo(x + px / 2, y - 5);
  ctx.stroke();
  ctx.restore();
  eyebrow(ctx, f, `${km.toLocaleString("en-US")} km`, x, y - 20, { size: 18, color: C.ink2 });
  // north
  const nx = x + px + 46, ny = y - 18;
  ctx.save();
  ctx.fillStyle = C.ink2;
  ctx.beginPath(); ctx.moveTo(nx, ny - 18); ctx.lineTo(nx + 9, ny + 6); ctx.lineTo(nx, ny + 1); ctx.lineTo(nx - 9, ny + 6); ctx.closePath(); ctx.fill();
  ctx.restore();
  eyebrow(ctx, f, "N", nx, ny + 30, { size: 17, color: C.ink2, align: "center" });
}

function stroke(ctx: Ctx, pts: XY[], style: "ground" | "flight", width: number, color?: string): void {
  if (pts.length < 2) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
  if (style === "ground") {
    ctx.strokeStyle = "rgba(244,239,229,0.9)";
    ctx.lineWidth = width + 8;
    ctx.stroke();
    ctx.strokeStyle = color ?? C.ink;
    ctx.lineWidth = width;
    ctx.stroke();
  } else {
    ctx.strokeStyle = color ?? C.accent;
    ctx.lineWidth = width;
    ctx.setLineDash([0.1, width * 2.4]);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draws leg `i` up to `progress` (0..1). Returns the head of the line. */
export function drawLeg(ctx: Ctx, L: MapLayout, i: number, progress = 1): { head: XY; angle: number } | null {
  const leg = L.legs[i];
  if (!leg || progress <= 0) return null;
  const part = slicePolyline(leg.pts, progress);
  stroke(ctx, part.pts, leg.mode, leg.mode === "ground" ? 8 : 9);
  return { head: part.head, angle: part.angle };
}

export function drawAwayArc(ctx: Ctx, L: MapLayout, which: "in" | "out", progress = 1): { head: XY; angle: number } | null {
  if (!L.away || progress <= 0) return null;
  const part = slicePolyline(which === "in" ? L.away.inPts : L.away.outPts, progress);
  stroke(ctx, part.pts, "flight", 9);
  return { head: part.head, angle: part.angle };
}

export function drawAwayPill(ctx: Ctx, f: Faces, L: MapLayout, alpha = 1): void {
  if (!L.away || alpha <= 0) return;
  const { pill, code } = L.away;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.shadowColor = "rgba(27,25,21,0.25)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  roundRect(ctx, pill.x, pill.y, pill.w, pill.h, pill.h / 2);
  ctx.fillStyle = C.ink;
  ctx.fill();
  ctx.shadowColor = "transparent";
  plane(ctx, pill.x + 40, pill.y + pill.h / 2, -Math.PI / 4, 30, C.paper);
  eyebrow(ctx, f, code, pill.x + 70, pill.y + pill.h / 2 + 10, { size: 28, color: C.paper });
  ctx.restore();
}

/** A base's pin: accent disc, paper ring, its number. `drop` 0..1 animates it falling in. */
export function drawPin(ctx: Ctx, f: Faces, L: MapLayout, i: number, o: { scale?: number; alpha?: number; lift?: number } = {}): void {
  const stop = L.plan.stops[i];
  const p = L.pts[i];
  if (!stop || !p) return;
  const s = o.scale ?? 1;
  const lift = o.lift ?? 0;
  ctx.save();
  ctx.globalAlpha = o.alpha ?? 1;
  if (stop.kind === "base") {
    const r = L.sizes.pin * s;
    ctx.fillStyle = "rgba(27,25,21,0.18)";
    ctx.beginPath(); ctx.ellipse(p.x, p.y + r * 0.95, r * 0.8, r * 0.22, 0, 0, Math.PI * 2); ctx.fill();
    ctx.shadowColor = "rgba(27,25,21,0.28)";
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = C.accent;
    ctx.beginPath(); ctx.arc(p.x, p.y - lift, r, 0, Math.PI * 2); ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.lineWidth = r * 0.17;
    ctx.strokeStyle = C.surface;
    ctx.stroke();
    if (stop.n != null && s > 0.4) {
      setFont(ctx, f, "text", Math.round(r * 1.02), 700);
      text(ctx, String(stop.n), p.x, p.y - lift + r * 0.36, { align: "center", color: C.accentInk });
    }
  } else if (stop.kind === "home") {
    const r = L.sizes.pin * 0.62 * s;
    ctx.fillStyle = C.ink;
    roundRect(ctx, p.x - r, p.y - r - lift, r * 2, r * 2, r * 0.4);
    ctx.fill();
    if (stop.code) eyebrow(ctx, f, stop.code, p.x, p.y + r + 34, { size: 22, color: C.ink, align: "center" });
  } else {
    const r = 11 * s;
    ctx.fillStyle = C.surface;
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(p.x, p.y - lift, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    if (stop.code) eyebrow(ctx, f, stop.code, p.x + 22, p.y + 8, { size: 20, color: C.ink2 });
  }
  ctx.restore();
}

/** A base's name and nights beside its pin, haloed in paper so it reads over the line. */
export function drawLabel(ctx: Ctx, f: Faces, L: MapLayout, i: number, o: { alpha?: number; dx?: number } = {}): void {
  const lb = L.labels[i];
  if (!lb) return;
  const alpha = o.alpha ?? 1;
  if (alpha <= 0) return;
  const dx = o.dx ?? 0;
  const align = lb.side === "left" ? "right" : lb.side === "right" ? "left" : "center";
  const x = (lb.side === "left" ? lb.x + lb.w : lb.side === "right" ? lb.x : lb.x + lb.w / 2) + dx;
  const nameY = lb.y + L.sizes.label * 0.78;
  const nightsY = nameY + 14 + L.sizes.nights;
  ctx.save();
  ctx.globalAlpha = alpha;
  setFont(ctx, f, "display", L.sizes.label);
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(244,239,229,0.92)";
  ctx.lineWidth = 14;
  const nw = measure(ctx, lb.name);
  const nx = align === "left" ? x : align === "right" ? x - nw : x - nw / 2;
  ctx.textAlign = "left";
  ctx.strokeText(lb.name, nx, nameY);
  text(ctx, lb.name, nx, nameY, { color: C.ink });
  eyebrow(ctx, f, lb.nights, x, nightsY, { size: L.sizes.nights, color: C.accentDeep, align });
  ctx.restore();
}

/** The little globe: the crossing from home, on a sphere with a graticule. `pIn`/`pOut` draw the arcs part way. */
export function drawGlobe(ctx: Ctx, f: Faces, L: MapLayout, o: { pIn?: number; pOut?: number; alpha?: number } = {}): void {
  if (!L.globe || !L.away?.at || L.plan.stops.length === 0) return;
  const { c, r } = L.globe;
  const home = L.away.at;
  const dest = L.plan.stops[0]!.at;
  const route = greatCircle(home, dest, 64);
  const mid = route[32]!;
  // Looked at from a little towards the equator, so the crossing shows its curve instead of a straight chord.
  const half = haversineKm(home, dest) / 222.4;
  const tilt = Math.max(0, Math.min(26, (90 - half) * 0.55)) * (mid.lat >= 0 ? 1 : -1);
  const proj = orthographic({ lat: clamp(mid.lat - tilt, -60, 60), lng: mid.lng }, r, c);
  ctx.save();
  ctx.globalAlpha = o.alpha ?? 1;
  ctx.shadowColor = "rgba(27,25,21,0.16)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  const body = ctx.createRadialGradient(c.x - r * 0.35, c.y - r * 0.4, r * 0.1, c.x, c.y, r);
  body.addColorStop(0, C.surface);
  body.addColorStop(1, "#e2d9c6");
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, Math.PI * 2); ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.save();
  ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, Math.PI * 2); ctx.clip();
  ctx.strokeStyle = "rgba(27,25,21,0.13)";
  ctx.lineWidth = 1.4;
  const line = (pts: LatLng[]): void => {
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
  const arc = (frac: number, color: string, width: number): void => {
    if (frac <= 0) return;
    const n = Math.max(2, Math.round(route.length * frac));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    line(route.slice(0, n));
  };
  arc(Math.max(o.pIn ?? 1, o.pOut ?? 1), C.accent, 4.5);
  ctx.restore();
  ctx.strokeStyle = C.lineStrong;
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, Math.PI * 2); ctx.stroke();
  const a = proj(home), b = proj(dest);
  if (a.front) { ctx.fillStyle = C.ink; ctx.beginPath(); ctx.arc(a.x, a.y, 6, 0, Math.PI * 2); ctx.fill(); }
  if (b.front) { ctx.fillStyle = C.accent; ctx.strokeStyle = C.surface; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(b.x, b.y, 7.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  const km = L.away.km != null ? `${L.away.km.toLocaleString("en-US")} km from ${L.away.code}` : `From ${L.away.code}`;
  eyebrow(ctx, f, km, c.x, c.y + r + 34, { size: 17, color: C.ink3, align: "center" });
  ctx.restore();
}

/** "274 km" set along a leg, beside its middle, when the leg is long enough to carry it. */
export function drawLegDistance(ctx: Ctx, f: Faces, L: MapLayout, i: number, alpha = 1): void {
  const leg = L.legs[i];
  const pl = L.plan.legs[i];
  if (!leg || !pl || leg.len < 180 || alpha <= 0) return;
  const km = Math.round(haversineKm(L.plan.stops[pl.from]!.at, L.plan.stops[pl.to]!.at));
  const a = leg.pts[Math.floor(leg.pts.length / 2) - 1]!, b = leg.pts[Math.floor(leg.pts.length / 2) + 1]!;
  const mid = leg.pts[Math.floor(leg.pts.length / 2)]!;
  let angle = Math.atan2(b.y - a.y, b.x - a.x);
  if (angle > Math.PI / 2) angle -= Math.PI;
  if (angle < -Math.PI / 2) angle += Math.PI;
  const nx = -Math.sin(angle), ny = Math.cos(angle);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(mid.x - nx * 26, mid.y - ny * 26);
  ctx.rotate(angle);
  eyebrow(ctx, f, `${km.toLocaleString("en-US")} km`, 0, 6, { size: 18, color: C.ink3, align: "center" });
  ctx.restore();
}

/** One base and nowhere else to go: rings of distance around it, the reach of a day out. */
export function drawRings(ctx: Ctx, f: Faces, L: MapLayout, alpha = 1): void {
  const bases = L.plan.stops.filter((s) => s.kind === "base");
  if (bases.length !== 1 || L.legs.length > 0 || alpha <= 0) return;
  const i = L.plan.stops.indexOf(bases[0]!);
  const p = L.pts[i]!;
  const { km, px } = scaleBar(L.fit.kmPerPx, 130);
  ctx.save();
  ctx.globalAlpha = alpha;
  for (let k = 1; k <= 3; k++) {
    const r = px * k;
    ctx.strokeStyle = k === 1 ? "rgba(210,57,29,0.4)" : "rgba(27,25,21,0.16)";
    ctx.lineWidth = 2.5;
    ctx.setLineDash([3, 11]);
    ctx.lineCap = "round";
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    eyebrow(ctx, f, `${(km * k).toLocaleString("en-US")} km`, p.x, p.y - r - 12, { size: 17, color: C.ink3, align: "center" });
  }
  ctx.restore();
}

/** The complete map, as on the route card. */
export function drawMap(ctx: Ctx, f: Faces, L: MapLayout): void {
  drawGraticule(ctx, f, L);
  drawRings(ctx, f, L);
  drawScale(ctx, f, L);
  drawGlobe(ctx, f, L);
  drawAwayArc(ctx, L, "in");
  drawAwayArc(ctx, L, "out");
  L.legs.forEach((_, i) => drawLeg(ctx, L, i));
  L.legs.forEach((_, i) => drawLegDistance(ctx, f, L, i));
  drawAwayPill(ctx, f, L);
  L.plan.stops.forEach((_, i) => drawPin(ctx, f, L, i));
  L.plan.stops.forEach((_, i) => drawLabel(ctx, f, L, i));
}
