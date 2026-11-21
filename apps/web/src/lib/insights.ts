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

/* ------------------------------------------------------------------ experiments: the funnel by flag value */

export type FlagValue = string | number | boolean;
/** A trip with the flag values it was created with; `flags` is null for a trip older than the flags table. */
export interface FlaggedTrip extends TripMilestones { flags: Record<string, unknown> | null }
export interface FlagGroup {
  /** The value those trips ran with; null = created before flags were recorded. */
  value: FlagValue | null;
  trips: number;
  locked: number;
  funnel: FunnelRow[];
  /** Real and mock trips together. */
  timeToLock: TimeToLock;
  /** Real-agent trips only: the number that says something about research. */
  timeToLockReal: TimeToLock;
}
export interface FlagBreakdown { key: string; groups: FlagGroup[] }

const flagValue = (t: FlaggedTrip, key: string): FlagValue | null => {
  const v = t.flags && typeof t.flags === "object" ? t.flags[key] : null;
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : null;
};
const flagOrder = (a: FlagValue | null, b: FlagValue | null): number => {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1; // "before flags" goes last
  return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
};

/**
 * The funnel and time to lock, split by the value each trip was created with, for every flag in `keys` that was
 * actually varied: at least two different recorded values among these trips. Trips from before flags were
 * recorded do not make a flag "varied", but ride along as their own group once it is, as the baseline.
 */
export function byFlags(trips: FlaggedTrip[], keys: readonly string[]): FlagBreakdown[] {
  const out: FlagBreakdown[] = [];
  for (const key of keys) {
    const groups = new Map<FlagValue | null, FlaggedTrip[]>();
    for (const t of trips) {
      const v = flagValue(t, key);
      groups.set(v, [...(groups.get(v) ?? []), t]);
    }
    if ([...groups.keys()].filter((v) => v !== null).length < 2) continue;
    out.push({
      key,
      groups: [...groups.entries()].sort(([a], [b]) => flagOrder(a, b)).map(([value, list]) => ({
        value, trips: list.length, locked: list.filter((t) => t.locked != null).length,
        funnel: funnel(list), timeToLock: timeToLock(list, "all"), timeToLockReal: timeToLock(list, "real"),
      })),
    });
  }
  return out;
}

/** How a flag value reads in a table: "On", "Off", "3", an option's label, or "Before flags". */
export function flagValueLabel(value: FlagValue | null, options: readonly { value: string; label: string }[] = []): string {
  if (value === null) return "Before flags";
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "number") return String(value);
  return options.find((o) => o.value === value)?.label ?? value;
}

/* ------------------------------------------------------------------ agent runs: averages */

/** "6.2 s", "48.0 s", then "1:12" from a minute up. */
export function avgSecondsText(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "–";
  return seconds < 60 ? `${seconds.toFixed(1)} s` : duration(seconds);
}

/** "$0.004/run"; a cost too small for three decimals says so rather than reading as free. */
export function avgUsdText(amount: number | null): string {
  if (amount == null || !Number.isFinite(amount) || amount < 0) return "–";
  return amount > 0 && amount < 0.0005 ? "<$0.001/run" : `$${amount.toFixed(3)}/run`;
}

/** One line per agent: "avg 6.2 s · $0.004/run", or an em dash when it has not run. */
export function avgRunText(run: { runs: number; avgSeconds: number | null; avgUsd: number | null }): string {
  if (run.runs <= 0) return "—";
  const parts = [run.avgSeconds != null ? avgSecondsText(run.avgSeconds) : null, run.avgUsd != null ? avgUsdText(run.avgUsd) : null].filter((x): x is string => x != null && x !== "–");
  return parts.length > 0 ? `avg ${parts.join(" · ")}` : "—";
}
