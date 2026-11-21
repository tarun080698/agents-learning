"use client";

import type { MapFeature } from "@trip/protocol";
import dynamic from "next/dynamic";
import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { dayColor } from "@/lib/format";
import { pathsOf } from "@/lib/map";
import type { Highlight } from "./context";
import { StaticMap } from "./StaticMap";

const GoogleLayer = dynamic(() => import("./GoogleLayer"), { ssr: false });

const KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? "";
/** NEXT_PUBLIC_MAP_MODE=static keeps every map on the built-in schematic (no third-party script at all). */
const FORCE_STATIC = process.env.NEXT_PUBLIC_MAP_MODE === "static";
const FAILED_FLAG = "trip:map-unavailable";

function rememberedFailure(): boolean {
  try { return sessionStorage.getItem(FAILED_FLAG) === "1"; } catch { return false; }
}

/** Whatever goes wrong inside the live map, the page keeps its schematic map and carries on. */
class LiveMapBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch() { this.props.onError(); }
  override render() { return this.state.failed ? null : this.props.children; }
}

export function MapPanel({ features, highlight, onHighlight, mode = "auto", title, className, children, defer = false, compact = false }: {
  features: MapFeature[]; highlight: Highlight; onHighlight?: (h: Highlight) => void; mode?: "auto" | "static";
  title?: string | null; className?: string; children?: ReactNode;
  /** Small strip: the title would only cover the pins. */
  compact?: boolean;
  /** Hold the live map back until the page has something to show (the shell renders first). */
  defer?: boolean;
}) {
  const [state, setState] = useState<"idle" | "loading" | "ready" | "failed">("idle");
  const wantLive = mode === "auto" && !FORCE_STATIC && KEY.length > 0 && state !== "failed" && !defer;

  useEffect(() => {
    if (!wantLive || state !== "idle") return;
    // A key that was refused once this session is not retried on every page.
    setState(rememberedFailure() ? "failed" : "loading");
  }, [wantLive, state]);

  const fail = () => {
    try { sessionStorage.setItem(FAILED_FLAG, "1"); } catch { /* optional */ }
    setState("failed");
  };

  // If tiles never arrive (offline, blocked), stay on the schematic rather than showing a grey box.
  useEffect(() => {
    if (state !== "loading") return;
    const t = setTimeout(() => setState((s) => (s === "loading" ? "failed" : s)), 12_000);
    return () => clearTimeout(t);
  }, [state]);

  const days = useMemo(() => [...new Set(pathsOf(features).filter((p) => p.role === "day" && p.dayIndex != null).map((p) => p.dayIndex as number))].sort((a, b) => a - b), [features]);
  const live = state === "ready";

  return (
    <div className={cn("relative isolate overflow-hidden bg-sunken", className)} data-testid="map" data-map={live ? "live" : "static"}>
      <StaticMap features={features} highlight={highlight} />
      {wantLive && (state === "loading" || state === "ready") ? (
        <div className={cn("absolute inset-0 transition-opacity duration-500", live ? "opacity-100" : "pointer-events-none opacity-0")}>
          <LiveMapBoundary onError={fail}>
            <GoogleLayer apiKey={KEY} features={features} highlight={highlight} onReady={() => setState((s) => (s === "failed" ? s : "ready"))} onFail={fail} />
          </LiveMapBoundary>
        </div>
      ) : null}

      {title ? (
        <div className={cn("pointer-events-none absolute left-3 top-3 z-10 rounded-full", compact && "hidden desk:block")} data-testid="map-title"><span className="block rounded-full bg-surface/90 px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.12em] text-ink-2 shadow-[0_1px_3px_rgb(0_0_0/0.12)] backdrop-blur-sm">{title}</span></div>
      ) : null}

      {days.length > 1 ? (
        <ul className="absolute bottom-3 left-3 z-10 flex gap-1 rounded-full bg-surface/90 p-1 shadow-[0_1px_3px_rgb(0_0_0/0.12)] backdrop-blur-sm" aria-label="Days on the map" data-testid="map-days">
          {days.map((d) => (
            <li key={d}>
              <button
                type="button" aria-label={`Highlight day ${d + 1}`} aria-pressed={highlight.dayIndex === d}
                onMouseEnter={() => onHighlight?.({ dayIndex: d })} onMouseLeave={() => onHighlight?.({})}
                onFocus={() => onHighlight?.({ dayIndex: d })} onBlur={() => onHighlight?.({})}
                onClick={() => onHighlight?.(highlight.dayIndex === d ? {} : { dayIndex: d })}
                className={cn("grid size-6 place-items-center rounded-full font-mono text-[10px] font-medium text-white transition-transform duration-150", highlight.dayIndex === d && "scale-125")}
                style={{ background: dayColor(d) }}
              >
                {d + 1}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {state === "failed" && mode === "auto" && KEY.length > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 hidden justify-center desk:flex" data-testid="map-note">
          <span className="rounded-full bg-surface/80 px-2.5 py-1 font-mono text-[9px] uppercase tracking-[0.1em] text-ink-3" title="The live map could not load (check that the browser key allows the Maps JavaScript API). Showing the built-in schematic.">Schematic map</span>
        </div>
      ) : null}
      {children}
    </div>
  );
}
