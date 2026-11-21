"use client";

import type { MapFeature } from "@trip/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { dayColor } from "@/lib/format";
import { boundsOf, fitProjection, focusPoints, groundModeOf, layoutLabels, niceScaleKm, pathsOf, pinsOf, smoothPath } from "@/lib/map";
import type { Highlight } from "./context";
import { MapPinView } from "./MapPin";

/**
 * A schematic chart drawn from the same features as the live map: the first thing on screen while the real map
 * loads, and the whole map when it cannot (no key, offline, blocked).
 */
export function StaticMap({ features, highlight }: { features: MapFeature[]; highlight: Highlight }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const model = useMemo(() => {
    const { w, h } = size;
    if (w < 20 || h < 20) return null;
    const small = h < 170;
    const pad = small ? { top: 26, right: 70, bottom: 22, left: 34 } : { top: 64, right: 96, bottom: 64, left: 56 };
    const proj = fitProjection(boundsOf(focusPoints(features)), w, h, pad);
    const pins = pinsOf(features).map((p) => ({ pin: p, x: proj.x(p.lng), y: proj.y(p.lat) })).filter((p) => p.x > -40 && p.x < w + 40 && p.y > -40 && p.y < h + 40);
    const paths = pathsOf(features).map((p) => {
      let pts = p.points.map((q) => ({ x: proj.x(q.lng), y: proj.y(q.lat) }));
      let d: string;
      if (p.role === "flight") {
        // Only the final approach matters on a regional chart: an arc sweeping in from wherever home is.
        const end = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        if (!end || !prev) return null;
        const dx = prev.x - end.x; const dy = prev.y - end.y;
        const len = Math.hypot(dx, dy) || 1;
        const reach = Math.min(len, Math.max(w, h) * 0.9);
        const from = { x: end.x + (dx / len) * reach, y: end.y + (dy / len) * reach };
        const mid = { x: (from.x + end.x) / 2 - (dy / len) * reach * 0.22, y: (from.y + end.y) / 2 + (dx / len) * reach * 0.22 };
        pts = [from, end];
        // A flight sweeps in on an arc; a train, a coach or a car comes in along the ground, in a straight line.
        d = groundModeOf(p.id)
          ? `M${from.x.toFixed(1)} ${from.y.toFixed(1)} L${end.x.toFixed(1)} ${end.y.toFixed(1)}`
          : `M${from.x.toFixed(1)} ${from.y.toFixed(1)} Q${mid.x.toFixed(1)} ${mid.y.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
      } else {
        d = smoothPath(pts);
      }
      return { path: p, d };
    }).filter((p): p is { path: (typeof features)[number] & { kind: "path" }; d: string } => p != null);
    const cx = pins.length ? pins.reduce((s, p) => s + p.x, 0) / pins.length : w / 2;
    const cy = pins.length ? pins.reduce((s, p) => s + p.y, 0) / pins.length : h / 2;
    return { w, h, pins, paths, cx, cy, scale: niceScaleKm(proj.kmPerPx, 90), small, labels: layoutLabels(pins, { w, h }) };
  }, [features, size]);

  // Dim the rest only when the highlight actually points at something on this map (a flight option has no pin).
  const hasHighlight = features.some((f) => (highlight.dayIndex != null && f.dayIndex === highlight.dayIndex) || (f.kind === "pin" && highlight.optionId != null && f.optionId === highlight.optionId));

  return (
    <div ref={ref} className="absolute inset-0 overflow-hidden" style={{ background: "var(--map-land)" }} data-testid="static-map" role="img" aria-label={`Schematic map with ${pinsOf(features).length} places`}>
      {model ? (
        <>
          <svg width={model.w} height={model.h} className="absolute inset-0" aria-hidden>
            <defs>
              <pattern id="map-grid" width="44" height="44" patternUnits="userSpaceOnUse"><path d="M44 0H0V44" fill="none" stroke="var(--map-grid)" strokeWidth="1" /></pattern>
              <radialGradient id="map-glow" cx="50%" cy="50%" r="50%"><stop offset="0%" stopColor="var(--map-water)" stopOpacity="0.9" /><stop offset="100%" stopColor="var(--map-water)" stopOpacity="0" /></radialGradient>
            </defs>
            <rect width={model.w} height={model.h} fill="url(#map-grid)" />
            <circle cx={model.cx} cy={model.cy} r={Math.max(model.w, model.h) * 0.42} fill="url(#map-glow)" />
            {[0.16, 0.27, 0.4, 0.56].map((r, i) => (
              <circle key={i} cx={model.cx} cy={model.cy} r={Math.max(model.w, model.h) * r} fill="none" stroke="var(--map-grid)" strokeWidth="1" strokeDasharray={i % 2 ? "2 6" : undefined} />
            ))}
            {model.paths.map(({ path, d }) => {
              const dim = hasHighlight && !(highlight.dayIndex != null && path.dayIndex === highlight.dayIndex);
              const hot = highlight.dayIndex != null && path.dayIndex === highlight.dayIndex;
              if (path.role === "flight" && groundModeOf(path.id)) {
                return (
                  <g key={path.id} opacity={dim ? 0.3 : 1} data-path={path.id} data-ground={groundModeOf(path.id) ?? undefined}>
                    <path d={d} fill="none" stroke="var(--surface)" strokeWidth="5" strokeLinecap="round" opacity="0.85" />
                    <path d={d} fill="none" stroke="var(--ink-2)" strokeWidth="2.5" strokeLinecap="butt" strokeDasharray={groundModeOf(path.id) === "drive" ? undefined : "9 5"} />
                  </g>
                );
              }
              if (path.role === "flight") return <path key={path.id} d={d} fill="none" stroke="var(--accent)" strokeWidth="2" strokeDasharray="2 7" strokeLinecap="round" opacity={dim ? 0.3 : 0.95} data-path={path.id} />;
              if (path.role === "transfer") return <path key={path.id} d={d} fill="none" stroke="var(--ink-3)" strokeWidth="1.5" strokeDasharray="5 5" opacity={dim ? 0.25 : 0.8} data-path={path.id} />;
              return (
                <g key={path.id} opacity={dim ? 0.22 : 1} style={{ transition: "opacity 200ms" }} data-path={path.id} data-day={path.dayIndex ?? undefined}>
                  <path d={d} fill="none" stroke="var(--surface)" strokeWidth={hot ? 8 : 6} strokeLinecap="round" strokeLinejoin="round" opacity="0.85" />
                  <path d={d} fill="none" stroke={dayColor(path.dayIndex)} strokeWidth={hot ? 4.5 : 3} strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray="1" strokeDashoffset="0">
                    <animate attributeName="stroke-dashoffset" from="1" to="0" dur="0.9s" begin={`${(path.dayIndex ?? 0) * 0.12}s`} fill="freeze" calcMode="spline" keySplines="0.22 1 0.36 1" keyTimes="0;1" />
                  </path>
                </g>
              );
            })}
          </svg>
          {model.pins.map(({ pin, x, y }, i) => {
            const hot = (highlight.optionId != null && pin.optionId === highlight.optionId) || (highlight.dayIndex != null && pin.dayIndex === highlight.dayIndex);
            return (
              <div key={`${pin.id}#${i}`} className="absolute" style={{ left: x, top: y }}>
                <MapPinView pin={pin} highlighted={hot} dimmed={hasHighlight && !hot} labelSide={model.labels[pin.id] ?? "hidden"} />
              </div>
            );
          })}
          {!model.small ? (
            <>
              <div className="absolute bottom-3 right-3 flex items-end gap-2 text-ink-3" aria-hidden>
                <div className="flex flex-col items-end gap-1">
                  <span className="font-mono text-[9.5px] tracking-wider">{model.scale.km >= 1 ? `${model.scale.km} km` : `${model.scale.km * 1000} m`}</span>
                  <span className="block h-[5px] border-x border-b border-current" style={{ width: Math.max(18, model.scale.px) }} />
                </div>
              </div>
              <svg width="34" height="34" viewBox="0 0 34 34" className="absolute right-3 top-3 text-ink-3" aria-hidden>
                <circle cx="17" cy="17" r="12" fill="none" stroke="currentColor" strokeWidth="1" opacity=".5" />
                <path d="M17 6 L20 17 L17 28 L14 17 Z" fill="none" stroke="currentColor" strokeWidth="1" />
                <path d="M17 6 L20 17 L14 17 Z" fill="var(--accent)" />
                <text x="17" y="4.5" textAnchor="middle" fontSize="6" fontFamily="var(--font-mono)" fill="currentColor">N</text>
              </svg>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
