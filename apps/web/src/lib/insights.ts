/** Pure aggregation for the insights page: per-trip milestones in, funnel and time-to-lock out. No I/O. */

export type Mode = "real" | "mock" | "unknown";
export const FUNNEL_STEPS = ["created", "brief", "route", "flights", "stays", "days", "locked"] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export const STEP_LABEL: Record<FunnelStep, string> = {
  created: "Trip created", brief: "Brief decided", route: "Route decided", flights: "Flights decided", stays: "All stays decided", days: "Days accepted", locked: "Locked",
};

/** When a trip first reached each step (ISO strings), or null if it has not. */
export interface TripMilestones {
  id: string;
  mode: Mode;
  created: string;
  brief: string | null; route: string | null; flights: string | null; stays: string | null; days: string | null; locked: string | null;
}

export interface FunnelRow {
  step: FunnelStep;
  count: number;
  /** Share of the previous step's trips that reached this one (null for the first step). */
  fromPrev: number | null;
  /** Share of all created trips that reached this one. */
  fromStart: number;
  /** Median seconds from the previous step to this one, over trips that reached both. */
  medianSec: number | null;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const rank = (s.length - 1) * p;
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return (s[lo] as number) + ((s[hi] as number) - (s[lo] as number)) * (rank - lo);
}

function secondsBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  const d = (Date.parse(b) - Date.parse(a)) / 1000;
  return Number.isFinite(d) ? Math.max(0, d) : null; // steps can land out of order after an undo; never report negative time
}

/**
 * A trip counts at a step once it has reached that step or any later one: a traveler who said "you pick" for
 * flights after the stays still passed "flights". That keeps the funnel monotonic, which is what a funnel means.
 */
export function funnel(trips: TripMilestones[]): FunnelRow[] {
  const reached = (t: TripMilestones, i: number): boolean => FUNNEL_STEPS.slice(i).some((s) => t[s] != null);
  const total = trips.length;
  const rows: FunnelRow[] = [];
  let prevCount = total;
  FUNNEL_STEPS.forEach((step, i) => {
    const count = trips.filter((t) => reached(t, i)).length;
    const prev = i > 0 ? (FUNNEL_STEPS[i - 1] as FunnelStep) : null;
    const gaps = prev ? trips.map((t) => secondsBetween(t[prev], t[step])).filter((x): x is number => x != null) : [];
    rows.push({ step, count, fromPrev: i === 0 ? null : prevCount > 0 ? count / prevCount : 0, fromStart: total > 0 ? count / total : 0, medianSec: prev ? median(gaps) : null });
    prevCount = count;
  });
  return rows;
}

export const LOCK_BUCKETS: { label: string; maxSec: number }[] = [
  { label: "under 1 min", maxSec: 60 }, { label: "1–2 min", maxSec: 120 }, { label: "2–3 min", maxSec: 180 }, { label: "3–5 min", maxSec: 300 },
  { label: "5–8 min", maxSec: 480 }, { label: "8–15 min", maxSec: 900 }, { label: "over 15 min", maxSec: Infinity },
];

export interface TimeToLock {
  mode: Mode | "all";
  locked: number;
  medianSec: number | null;
  p90Sec: number | null;
  /** Share of locked trips at or under the five-minute target. */
  withinTarget: number | null;
  buckets: { label: string; count: number }[];
}

export function timeToLock(trips: TripMilestones[], mode: Mode | "all"): TimeToLock {
  const secs = trips.filter((t) => mode === "all" || t.mode === mode).map((t) => secondsBetween(t.created, t.locked)).filter((x): x is number => x != null);
  const buckets = LOCK_BUCKETS.map((b) => ({ label: b.label, count: 0 }));
  for (const s of secs) {
    const i = LOCK_BUCKETS.findIndex((b) => s < b.maxSec);
    const bucket = buckets[i < 0 ? buckets.length - 1 : i];
    if (bucket) bucket.count++;
  }
  return { mode, locked: secs.length, medianSec: median(secs), p90Sec: percentile(secs, 0.9), withinTarget: secs.length > 0 ? secs.filter((s) => s <= 300).length / secs.length : null, buckets };
}

/** "4:12", "1:02:05", or "38 s" under a minute. */
export function duration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "–";
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}

export function pct(share: number | null, digits = 0): string {
  if (share == null || !Number.isFinite(share)) return "–";
  return `${(share * 100).toFixed(digits)}%`;
}

export function usd(amount: number | null, digits = 2): string {
  if (amount == null || !Number.isFinite(amount)) return "–";
  return `$${amount.toFixed(digits)}`;
}

export function ms(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "–";
  if (value < 1000) return `${Math.round(value)} ms`;
  return value < 60_000 ? `${(value / 1000).toFixed(1)} s` : duration(value / 1000);
}

export function compact(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "–";
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${Math.round(n / 1000)}k`;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}
