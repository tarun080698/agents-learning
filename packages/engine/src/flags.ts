import type { Db } from "./contracts";
import { jsonb, type Tx } from "./db";

/**
 * Feature flags. Every flag has a safe default here; a row in `feature_flags` overrides it. The table is read at most
 * once every few seconds per process. A trip keeps the journey-shaping values it was created with (`trips.flags`), so
 * an experiment's funnel is grouped by what each traveler actually saw; operational switches are always live.
 */
export interface Flags {
  "duels.enabled": boolean;
  "duels.max": number;
  "duels.style": "duel" | "vibe_board";
  "discoveries.enabled": boolean;
  "speculation.enabled": boolean;
  "express.offer_after_delegations": number;
  "monitor.enabled": boolean;
  "monitor.price_recheck": boolean;
  "critic.final_review": boolean;
  "ask.budget": boolean;
  "days.measured_travel": boolean;
}
export type FlagKey = keyof Flags;

export const FLAG_DEFAULTS: Flags = {
  "duels.enabled": true,
  "duels.max": 4,
  "duels.style": "duel",
  "discoveries.enabled": true,
  "speculation.enabled": true,
  "express.offer_after_delegations": 2,
  "monitor.enabled": true,
  "monitor.price_recheck": false,
  "critic.final_review": true,
  "ask.budget": true,
  "days.measured_travel": true,
};

export type FlagSpec =
  | { key: FlagKey; kind: "boolean"; label: string; help: string; group: string; costs?: boolean }
  | { key: FlagKey; kind: "number"; label: string; help: string; group: string; min: number; max: number }
  | { key: FlagKey; kind: "choice"; label: string; help: string; group: string; options: { value: string; label: string }[] };

/** What the admin page shows for each flag, in order. */
export const FLAG_SPECS: readonly FlagSpec[] = [
  { key: "duels.enabled", kind: "boolean", group: "Engagement", label: "This-or-that duels", help: "Fill waits with quick taste questions." },
  { key: "duels.max", kind: "number", group: "Engagement", label: "Duels per trip", help: "The most duels one trip is served (0 to 5).", min: 0, max: 5 },
  { key: "duels.style", kind: "choice", group: "Engagement", label: "Taste question style", help: "Duels one at a time, or one photo grid to tap.", options: [{ value: "duel", label: "Duels" }, { value: "vibe_board", label: "Vibe board" }] },
  { key: "discoveries.enabled", kind: "boolean", group: "Engagement", label: "Discoveries", help: "Timely finds from the Discovery Scout, one per chapter." },
  { key: "ask.budget", kind: "boolean", group: "Engagement", label: "Ask for the budget", help: "One optional question with whole-trip ranges for this trip, unless the request already states a budget." },
  { key: "express.offer_after_delegations", kind: "number", group: "Engagement", label: "Offer Express after", help: "\"You pick\" taps in a row before \"Want me to finish the rest?\" (0 = never).", min: 0, max: 5 },
  { key: "speculation.enabled", kind: "boolean", group: "Speed and cost", label: "Speculative research", help: "Research the likely path before the traveler has chosen it. Faster, costs more." },
  { key: "critic.final_review", kind: "boolean", group: "Speed and cost", label: "Critic's final review", help: "Run the Critic over the whole plan before the lock. Off: code checks only." },
  { key: "days.measured_travel", kind: "boolean", group: "Speed and cost", label: "Measured travel times", help: "Road minutes between each day's stops from the routing service (one matrix per day of a plan, billed per element). Off: distance estimates.", costs: true },
  { key: "monitor.enabled", kind: "boolean", group: "After the plan", label: "Trip Monitor", help: "Weather, deadlines, check-in and unbooked reminders on locked trips. Costs nothing." },
  { key: "monitor.price_recheck", kind: "boolean", group: "After the plan", label: "Monitor price re-checks", help: "Re-run the scouts for unbooked flights and stays. Each check is a paid agent run.", costs: true },
];

/** Journey-shaping flags: a trip keeps the value it was created with. The rest are read live. */
export const JOURNEY_FLAGS: readonly FlagKey[] = [
  "duels.enabled", "duels.max", "duels.style", "discoveries.enabled", "speculation.enabled", "express.offer_after_delegations", "critic.final_review", "ask.budget",
];

const SPEC_BY_KEY = new Map(FLAG_SPECS.map((s) => [s.key, s] as const));
export const isFlagKey = (k: string): k is FlagKey => SPEC_BY_KEY.has(k as FlagKey);

/** A valid value for the flag, or undefined when `raw` is not one. Numbers are rounded and clamped to the flag's range. */
export function coerceFlag(key: FlagKey, raw: unknown): Flags[FlagKey] | undefined {
  const spec = SPEC_BY_KEY.get(key);
  if (!spec) return undefined;
  if (spec.kind === "boolean") return typeof raw === "boolean" ? raw : raw === "true" ? true : raw === "false" ? false : undefined;
  if (spec.kind === "number") {
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
    return Number.isFinite(n) ? Math.max(spec.min, Math.min(spec.max, Math.round(n))) : undefined;
  }
  return typeof raw === "string" && spec.options.some((o) => o.value === raw) ? (raw as Flags[FlagKey]) : undefined;
}

/** Defaults with every valid override applied; anything unknown or malformed is ignored. */
export function coerceFlags(raw: unknown, base: Flags = FLAG_DEFAULTS): Flags {
  const out: Record<string, unknown> = { ...base };
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!isFlagKey(k)) continue;
      const c = coerceFlag(k, v);
      if (c !== undefined) out[k] = c;
    }
  }
  return out as unknown as Flags;
}

const CACHE_MS = 4_000;
let cache: { at: number; flags: Flags } | null = null;
let overrides: Partial<Flags> | null = null;

/** Process-local overrides on top of the table (tests, and hosts that must pin a value). Pass null to clear. */
export function setFlagOverrides(next: Partial<Flags> | null): void {
  overrides = next;
}
export function invalidateFlags(): void {
  cache = null;
}

/** The flags in effect now. Never throws: a missing table or a failed read means the defaults. */
export async function loadFlags(db: Db | Tx, opts: { fresh?: boolean } = {}): Promise<Flags> {
  const now = Date.now();
  if (opts.fresh || !cache || now - cache.at > CACHE_MS) {
    try {
      // A savepoint keeps a failed read (table not migrated yet) from aborting the caller's transaction.
      const rows = "savepoint" in db
        ? await (db as Tx).savepoint((sp) => sp`select key, value from public.feature_flags`)
        : await db`select key, value from public.feature_flags`;
      cache = { at: now, flags: coerceFlags(Object.fromEntries((rows as unknown as { key: string; value: unknown }[]).map((r) => [r.key, r.value]))) };
    } catch {
      cache = { at: now, flags: { ...FLAG_DEFAULTS } };
    }
  }
  return overrides ? coerceFlags(overrides, cache.flags) : cache.flags;
}

/** A trip's flags: live values, with the journey-shaping ones as they were when the trip was created. */
export function tripFlags(live: Flags, snapshot: unknown): Flags {
  if (!snapshot || typeof snapshot !== "object") return live;
  const kept: Record<string, unknown> = {};
  for (const k of JOURNEY_FLAGS) if (k in (snapshot as Record<string, unknown>)) kept[k] = (snapshot as Record<string, unknown>)[k];
  return coerceFlags(kept, live);
}

/** Saves one flag (admin). A value equal to the default removes the row. Returns an error message, or null. */
export async function saveFlag(db: Db, key: string, value: unknown): Promise<string | null> {
  if (!isFlagKey(key)) return "Unknown flag.";
  const v = coerceFlag(key, value);
  if (v === undefined) return "That value is not valid for this flag.";
  if (v === FLAG_DEFAULTS[key]) await db`delete from public.feature_flags where key = ${key}`;
  else {
    await db`
      insert into public.feature_flags (key, value, updated_at) values (${key}, ${jsonb(db, v)}, now())
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
  }
  invalidateFlags();
  return null;
}
