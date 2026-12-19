import type { PostSummary } from "@trip/protocol";
import { Bus, Car, Plane, Ship, TrainFront, type LucideIcon } from "lucide-react";
import { useMemo } from "react";
import { cn } from "@/lib/cn";
import { routeLine, routeText } from "@/lib/social/format";

const WAY: Record<NonNullable<PostSummary["way"]>, LucideIcon> = { flight: Plane, train: TrainFront, coach: Bus, drive: Car, ferry: Ship };

/** "JFK ✈ LISBON · PORTO ✈ JFK" in the departures-board face. The screen reader hears it as a sentence. */
export function RouteCodes({ summary, className, max = 3 }: { summary: Pick<PostSummary, "origin" | "bases" | "destination" | "way">; className?: string; max?: number }) {
  const r = routeLine(summary, max);
  const Way = WAY[summary.way ?? "flight"];
  const arrow = <Way size={11} strokeWidth={2.2} className="shrink-0 opacity-60" aria-hidden />;
  return (
    <p className={cn("flex min-w-0 items-center gap-1.5 font-mono text-[12px] font-medium uppercase tracking-[0.08em]", className)} aria-label={routeText(summary)}>
      {r.from ? <><span className="shrink-0">{r.from}</span>{arrow}</> : null}
      <span className="min-w-0 truncate" aria-hidden>{r.stops.join(" · ")}{r.more ? ` +${r.more}` : ""}</span>
      {r.back ? <>{arrow}<span className="shrink-0" aria-hidden>{r.back}</span></> : null}
    </p>
  );
}

/**
 * The trip's own shape: its route drawn as a small line, each leg in the day colours, the bases as dots. No map,
 * no tiles: a signature that tells two trips apart at a glance.
 */
export function RouteGlyph({ summary, className, width = 72, height = 44, strokeWidth = 1.8 }: { summary: Pick<PostSummary, "path" | "bases">; className?: string; width?: number; height?: number; strokeWidth?: number }) {
  const pts = useMemo(() => {
    const raw = summary.path.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (raw.length < 2) return null;
    const midLat = raw.reduce((a, p) => a + p.lat, 0) / raw.length;
    const k = Math.cos((midLat * Math.PI) / 180) || 1;
    // Unwrap across the date line so a Pacific crossing does not draw the long way round.
    const base = raw[0]!.lng;
    const xs = raw.map((p) => { let d = p.lng - base; if (d > 180) d -= 360; if (d < -180) d += 360; return (base + d) * k; });
    const ys = raw.map((p) => -p.lat);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const pad = 5;
    const span = Math.max(maxX - minX, (maxY - minY) * ((width - pad * 2) / (height - pad * 2)), 1e-6);
    const scale = (width - pad * 2) / span;
    const ox = (width - (maxX - minX) * scale) / 2, oy = (height - (maxY - minY) * scale) / 2;
    return xs.map((x, i) => ({ x: ox + (x - minX) * scale, y: oy + (ys[i]! - minY) * scale }));
  }, [summary.path, width, height]);
  if (!pts) return null;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className={cn("shrink-0 overflow-visible", className)} aria-hidden>
      {pts.slice(1).map((p, i) => {
        const a = pts[i]!;
        // A gentle arc per leg, like a flight path on a seat-back map.
        const mx = (a.x + p.x) / 2, my = (a.y + p.y) / 2;
        const dx = p.x - a.x, dy = p.y - a.y;
        const bend = Math.min(10, Math.hypot(dx, dy) * 0.22);
        const len = Math.hypot(dx, dy) || 1;
        const cx = mx + (-dy / len) * bend, cy = my + (dx / len) * bend;
        return <path key={i} d={`M${a.x.toFixed(1)} ${a.y.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`} fill="none" stroke={`var(--d${i % 7})`} strokeWidth={strokeWidth} strokeLinecap="round" strokeDasharray={i === 0 || i === pts.length - 2 ? "2.5 3" : undefined} />;
      })}
      {pts.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={i === 0 || i === pts.length - 1 ? 2.2 : 2.8} fill={i === 0 || i === pts.length - 1 ? "var(--surface)" : "var(--ink)"} stroke="var(--ink)" strokeWidth={1.2} />
      ))}
    </svg>
  );
}
