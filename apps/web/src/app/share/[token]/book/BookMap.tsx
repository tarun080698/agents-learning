import type { PostSummary } from "@trip/protocol";
import {
  bearingDeg, fitPoints, graticuleStep, greatCircle, haversineKm, headingVector, rayToBox, routePlan, scaleBar,
  type Box, type LatLng, type XY,
} from "@/components/share-kit/helpers";

/*
 * The book's route map as SVG in millimetres (one viewBox unit is 1mm on paper): a quiet chart grid, the legs
 * (ground solid, flights as dashed great circles), numbered bases and the ports between them. Prints crisp at
 * any size, which a canvas drawing would not.
 */

const INK = "#1b1915";
const INK2 = "#57524a";
const INK3 = "#6b6558";
const ACCENT = "#d2391d";
const PAPER = "#f6f1e7";
const GRID = "rgb(27 25 21 / 0.09)";

interface Label { x: number; y: number; w: number; h: number }
const overlaps = (a: Label, b: Label): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Rough width of text in mm at a font size in mm (Hanken Grotesk averages about 0.55em a character). */
const textW = (s: string, size: number, k = 0.55): number => s.length * size * k;

const fmtDeg = (v: number, pos: string, neg: string): string => `${Math.abs(Math.round(v * 100) / 100)}°${v >= 0 ? pos : neg}`;
const path = (pts: XY[]): string => pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(" ");

/** `id` keeps the clip path unique when a book draws the route twice (the plain cover and the map page). */
export function BookMap({ id, summary, width, height }: { id: string; summary: PostSummary; width: number; height: number }) {
  const clip = `tsb-map-clip-${id}`;
  const plan = routePlan(summary);
  const box: Box = { x: 0, y: 0, w: width, h: height };
  const pts: LatLng[] = plan.stops.map((s) => s.at);
  if (pts.length === 0) {
    return (
      <svg viewBox={`0 0 ${width} ${height}`} width={`${width}mm`} height={`${height}mm`} role="img" aria-label="Route map">
        <rect width={width} height={height} fill={PAPER} />
        <text x={width / 2} y={height / 2} textAnchor="middle" fontSize={3.2} fill={INK3} fontFamily="var(--font-text-face), sans-serif">No map for this trip</text>
      </svg>
    );
  }
  const fit = fitPoints(pts, box, { pad: { top: 14, right: 16, bottom: 16, left: 16 }, minSpanKm: 80 });
  const P = fit.project;
  const xy = plan.stops.map((s) => P(s.at));

  // Graticule on round degrees, labelled along the top and left edges.
  const { minLat, maxLat, minLng, maxLng } = fit.view;
  const step = graticuleStep(Math.max(maxLng - minLng, maxLat - minLat));
  const lngs: number[] = [];
  for (let v = Math.ceil(minLng / step) * step; v <= maxLng; v += step) lngs.push(Math.round(v * 1000) / 1000);
  const lats: number[] = [];
  for (let v = Math.ceil(minLat / step) * step; v <= maxLat; v += step) lats.push(Math.round(v * 1000) / 1000);

  // Legs: flights follow the great circle; ground legs are straight.
  const legs = plan.legs.map((l) => {
    const a = plan.stops[l.from]!.at, b = plan.stops[l.to]!.at;
    const line = l.mode === "flight" ? greatCircle(a, b, 40).map(P) : [P(a), P(b)];
    return { d: path(line), mode: l.mode, key: `${l.from}-${l.to}` };
  });

  // Home far away: an arc leaving the frame towards it, labelled at the edge.
  let away: { d: string; label: string; at: XY; anchor: "start" | "end" } | null = null;
  if (plan.away && plan.away.at && xy[0]) {
    const from = xy[0];
    const dir = headingVector(bearingDeg(plan.stops[0]!.at, plan.away.at));
    const inner: Box = { x: 4, y: 4, w: width - 8, h: height - 8 };
    const edge = rayToBox(from, dir, inner);
    const label = `${plan.away.code}${plan.away.km ? ` · ${plan.away.km.toLocaleString("en-US")} km` : ""}`;
    // Beside the line's end, never across it: right of a line leaving through the top or bottom (left near the
    // right edge), above one leaving through a side.
    const vertical = edge.y <= inner.y + 0.5 || edge.y >= inner.y + inner.h - 0.5;
    const anchor: "start" | "end" = vertical ? (edge.x > width - 30 ? "end" : "start") : edge.x > width / 2 ? "end" : "start";
    const lx = vertical ? edge.x + (anchor === "start" ? 1.8 : -1.8) : edge.x;
    const ly = vertical ? (edge.y < height / 2 ? edge.y + 3.2 : edge.y - 1.2) : edge.y - 2;
    away = { d: path([from, edge]), label, at: { x: lx, y: ly }, anchor };
  }

  // Labels: try right, left, above, below of each pin; keep the first spot that clears earlier labels, the pins,
  // the scale bar and the north arrow.
  const bar = scaleBar(fit.kmPerPx, 26);
  const placed: Label[] = xy.map((p) => ({ x: p.x - 3, y: p.y - 3, w: 6, h: 6 }));
  placed.push({ x: 2, y: height - 9, w: bar.px + 16, h: 7 }, { x: width - 9, y: 1, w: 8, h: 11 });
  if (away) { const w = textW(away.label, 2.3, 0.62); placed.push({ x: away.anchor === "start" ? away.at.x : away.at.x - w, y: away.at.y - 2.6, w, h: 3.4 }); }
  const labels = plan.stops.map((s, i) => {
    const p = xy[i]!;
    if (s.kind !== "base") return null;
    const name = s.name ?? "";
    const sub = s.nights > 0 ? `${s.nights} ${s.nights === 1 ? "night" : "nights"}` : "";
    const w = Math.max(textW(name, 3.3), textW(sub, 2.2, 0.62)) + 1;
    const h = sub ? 6.6 : 4;
    const options: { x: number; y: number; anchor: "start" | "end" }[] = [
      { x: p.x + 4.2, y: p.y - 0.6, anchor: "start" },
      { x: p.x - 4.2, y: p.y - 0.6, anchor: "end" },
      { x: p.x + 3.2, y: p.y - 7.5, anchor: "start" },
      { x: p.x + 3.2, y: p.y + 6.5, anchor: "start" },
      { x: p.x - 3.2, y: p.y - 7.5, anchor: "end" },
      { x: p.x - 3.2, y: p.y + 6.5, anchor: "end" },
    ];
    const boxOf = (o: (typeof options)[number]): Label => ({ x: o.anchor === "start" ? o.x : o.x - w, y: o.y - 3.2, w, h });
    const inside = (b: Label): boolean => b.x >= 2 && b.x + b.w <= width - 2 && b.y >= 2 && b.y + b.h <= height - 2;
    const pick = options.find((o) => { const b = boxOf(o); return inside(b) && !placed.some((q) => overlaps(b, q)); }) ?? options.find((o) => inside(boxOf(o))) ?? options[0]!;
    placed.push(boxOf(pick));
    return { ...pick, name, sub, key: `l${i}` };
  });

  const mono = "var(--font-mono-face), ui-monospace, monospace";
  const sans = "var(--font-text-face), sans-serif";

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={`${width}mm`} height={`${height}mm`} role="img" aria-label={`Route map: ${plan.stops.filter((s) => s.kind === "base").map((s) => s.name).join(", ")}`}>
      <defs>
        <clipPath id={clip}><rect width={width} height={height} /></clipPath>
      </defs>
      <rect width={width} height={height} fill={PAPER} />
      <g clipPath={`url(#${clip})`}>
        {lngs.map((v) => { const x = P({ lat: (minLat + maxLat) / 2, lng: v }).x; return <line key={`x${v}`} x1={x} x2={x} y1={0} y2={height} stroke={GRID} strokeWidth={0.2} />; })}
        {lats.map((v) => { const y = P({ lat: v, lng: (minLng + maxLng) / 2 }).y; return <line key={`y${v}`} x1={0} x2={width} y1={y} y2={y} stroke={GRID} strokeWidth={0.2} />; })}
        {lngs.map((v) => { const x = P({ lat: (minLat + maxLat) / 2, lng: v }).x; return x > 8 && x < width - 16 ? <text key={`tx${v}`} x={x + 0.8} y={3.6} fontSize={1.9} fill={INK3} fontFamily={mono}>{fmtDeg(v, "E", "W")}</text> : null; })}
        {lats.map((v) => { const y = P({ lat: v, lng: (minLng + maxLng) / 2 }).y; return y > 8 && y < height - 12 ? <text key={`ty${v}`} x={1.6} y={y - 0.8} fontSize={1.9} fill={INK3} fontFamily={mono}>{fmtDeg(v, "N", "S")}</text> : null; })}

        {away ? <path d={away.d} fill="none" stroke={ACCENT} strokeWidth={0.45} strokeDasharray="1.4 1.1" strokeLinecap="round" /> : null}
        {legs.map((l) => (
          <path key={l.key} d={l.d} fill="none" stroke={l.mode === "flight" ? ACCENT : INK} strokeWidth={l.mode === "flight" ? 0.45 : 0.6}
            strokeDasharray={l.mode === "flight" ? "1.4 1.1" : undefined} strokeLinecap="round" strokeLinejoin="round" />
        ))}

        {plan.stops.map((s, i) => {
          const p = xy[i]!;
          if (s.kind === "base") {
            return (
              <g key={`s${i}`}>
                <circle cx={p.x} cy={p.y} r={2.7} fill={ACCENT} stroke={PAPER} strokeWidth={0.6} />
                <text x={p.x} y={p.y + 0.85} textAnchor="middle" fontSize={2.5} fontWeight={500} fill="#fffaf4" fontFamily={mono}>{s.n}</text>
              </g>
            );
          }
          if (s.kind === "home") return <rect key={`s${i}`} x={p.x - 1.4} y={p.y - 1.4} width={2.8} height={2.8} fill={INK} />;
          return (
            <g key={`s${i}`}>
              <circle cx={p.x} cy={p.y} r={1.1} fill={PAPER} stroke={INK} strokeWidth={0.4} />
              {s.code ? <text x={p.x + 2} y={p.y + 2.8} fontSize={1.9} fill={INK2} fontFamily={mono}>{s.code}</text> : null}
            </g>
          );
        })}
        {plan.stops.map((s, i) => (s.kind === "home" && s.code ? <text key={`h${i}`} x={xy[i]!.x + 2.4} y={xy[i]!.y + 0.8} fontSize={2.1} fill={INK} fontFamily={mono}>{s.code}</text> : null))}

        {labels.map((l) => (l ? (
          <g key={l.key}>
            <text x={l.x} y={l.y} textAnchor={l.anchor} fontSize={3.3} fontWeight={600} fill={INK} fontFamily={sans} stroke={PAPER} strokeWidth={0.9} paintOrder="stroke" strokeLinejoin="round">{l.name}</text>
            {l.sub ? <text x={l.x} y={l.y + 3} textAnchor={l.anchor} fontSize={2.2} fill={INK2} fontFamily={mono} letterSpacing={0.1} stroke={PAPER} strokeWidth={0.7} paintOrder="stroke">{l.sub.toUpperCase()}</text> : null}
          </g>
        ) : null))}
        {away ? <text x={away.at.x} y={away.at.y} textAnchor={away.anchor} fontSize={2.3} fill={ACCENT} fontFamily={mono} stroke={PAPER} strokeWidth={0.7} paintOrder="stroke">{away.label}</text> : null}
      </g>

      {/* Scale and north, bottom left */}
      <g transform={`translate(4 ${height - 5})`}>
        <line x1={0} x2={bar.px} y1={0} y2={0} stroke={INK} strokeWidth={0.4} />
        <line x1={0} x2={0} y1={-1} y2={0.01} stroke={INK} strokeWidth={0.4} />
        <line x1={bar.px} x2={bar.px} y1={-1} y2={0.01} stroke={INK} strokeWidth={0.4} />
        <text x={bar.px + 1.6} y={0.7} fontSize={2} fill={INK2} fontFamily={mono}>{bar.km.toLocaleString("en-US")} KM</text>
      </g>
      <g transform={`translate(${width - 5} 6)`}>
        <path d="M0 -3 L1.3 1 L0 0.2 L-1.3 1 Z" fill={INK} />
        <text x={0} y={4.4} textAnchor="middle" fontSize={2} fill={INK} fontFamily={mono}>N</text>
      </g>
    </svg>
  );
}

export interface DayPoint { lat: number; lng: number; label: string; n: number; meal: boolean }
export interface DayPin { at: LatLng; ns: number[]; label: string; meal: boolean }

/** Stops at the same place (lunch at the market you are visiting) share one pin, named for the visit, not the meal. */
export function dayPins(points: DayPoint[]): DayPin[] {
  const pins: DayPin[] = [];
  for (const p of points) {
    const near = pins.find((q) => haversineKm(q.at, p) < 0.12);
    if (!near) { pins.push({ at: { lat: p.lat, lng: p.lng }, ns: [p.n], label: p.label, meal: p.meal }); continue; }
    near.ns.push(p.n);
    if (near.meal && !p.meal) { near.label = p.label; near.meal = false; }
  }
  return pins;
}

/** One day's stops in order, numbered as on the facing page, on a close-in chart: for days without photos. */
export function DayMap({ points, width, height }: { points: DayPoint[]; width: number; height: number }) {
  const pins = dayPins(points);
  const fit = fitPoints(pins.map((p) => p.at), { x: 0, y: 0, w: width, h: height }, { pad: { top: 12, right: 16, bottom: 14, left: 16 }, minSpanKm: 2.5 });
  const xy = pins.map((p) => fit.project(p.at));
  const tag = (ns: number[]): string => ns.join("·");
  const pinW = (ns: number[]): number => Math.max(4.6, tag(ns).length * 1.45 + 2.4);
  const placed: Label[] = xy.map((p, i) => ({ x: p.x - pinW(pins[i]!.ns) / 2, y: p.y - 2.3, w: pinW(pins[i]!.ns), h: 4.6 }));
  const labels = pins.map((pin, i) => {
    const p = xy[i]!;
    const name = pin.label.length > 34 ? `${pin.label.slice(0, 33).trimEnd()}…` : pin.label;
    const w = textW(name, 2.9) + 1;
    const half = pinW(pin.ns) / 2;
    const options = [
      { x: p.x + half + 1.4, y: p.y + 1, anchor: "start" as const },
      { x: p.x - half - 1.4, y: p.y + 1, anchor: "end" as const },
      { x: p.x, y: p.y - 4.2, anchor: "middle" as const },
      { x: p.x, y: p.y + 6.4, anchor: "middle" as const },
    ];
    const boxOf = (o: (typeof options)[number]): Label => ({ x: o.anchor === "start" ? o.x : o.anchor === "end" ? o.x - w : o.x - w / 2, y: o.y - 2.8, w, h: 3.6 });
    const inside = (b: Label): boolean => b.x >= 2 && b.x + b.w <= width - 2 && b.y >= 2 && b.y + b.h <= height - 2;
    const pick = options.find((o) => { const b = boxOf(o); return inside(b) && !placed.some((q) => overlaps(b, q)); });
    if (!pick) return null; // no room: the pin's number still matches the stop list on the facing page
    placed.push(boxOf(pick));
    return { ...pick, name };
  });
  const bar = scaleBar(fit.kmPerPx, 22);
  const mono = "var(--font-mono-face), ui-monospace, monospace";
  const grid: number[] = [];
  for (let v = 10; v < Math.max(width, height); v += 10) grid.push(v);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={`${width}mm`} height={`${height}mm`} role="img" aria-label={`Map of the day: ${points.map((p) => p.label).join(", ")}`}>
      <rect x={0.15} y={0.15} width={width - 0.3} height={height - 0.3} fill={PAPER} stroke={GRID} strokeWidth={0.3} />
      {grid.map((v) => (v < width ? <line key={`gx${v}`} x1={v} x2={v} y1={0} y2={height} stroke={GRID} strokeWidth={0.15} /> : null))}
      {grid.map((v) => (v < height ? <line key={`gy${v}`} x1={0} x2={width} y1={v} y2={v} stroke={GRID} strokeWidth={0.15} /> : null))}
      <path d={path(points.map((p) => xy[pins.findIndex((q) => q.ns.includes(p.n))]!))} fill="none" stroke={INK2} strokeWidth={0.4} strokeDasharray="1 0.9" strokeLinecap="round" strokeLinejoin="round" />
      {xy.map((p, i) => {
        const w = pinW(pins[i]!.ns);
        return (
          <g key={`p${i}`}>
            <rect x={p.x - w / 2} y={p.y - 2.3} width={w} height={4.6} rx={2.3} fill={INK} stroke={PAPER} strokeWidth={0.5} />
            <text x={p.x} y={p.y + 0.8} textAnchor="middle" fontSize={2.3} fontWeight={500} fill={PAPER} fontFamily={mono}>{tag(pins[i]!.ns)}</text>
          </g>
        );
      })}
      {labels.map((l, i) => (l ? (
        <text key={`l${i}`} x={l.x} y={l.y} textAnchor={l.anchor} fontSize={2.9} fill={INK} fontFamily="var(--font-text-face), sans-serif" stroke={PAPER} strokeWidth={0.9} paintOrder="stroke">{l.name}</text>
      ) : null))}
      <g transform={`translate(4 ${height - 4.5})`}>
        <line x1={0} x2={bar.px} y1={0} y2={0} stroke={INK} strokeWidth={0.4} />
        <line x1={0} x2={0} y1={-1} y2={0.01} stroke={INK} strokeWidth={0.4} />
        <line x1={bar.px} x2={bar.px} y1={-1} y2={0.01} stroke={INK} strokeWidth={0.4} />
        <text x={bar.px + 1.6} y={0.7} fontSize={2} fill={INK2} fontFamily={mono}>{bar.km.toLocaleString("en-US")} KM</text>
      </g>
    </svg>
  );
}
