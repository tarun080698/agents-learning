import type { Brief } from "@trip/protocol";
import type { Db } from "./contracts";
import { jsonb } from "./db";
import { getFxLookup } from "./mode";
import type { Meta } from "./state";

/**
 * The rate for showing a trip in the traveler's chosen currency. Amounts are stored in one currency and never
 * converted in place; the rate rides along in the trip's meta and is applied when a view or a dossier is built.
 * Looking one up never runs a tick: it cannot reopen, re-research or amend anything, locked trip or not.
 */

export type Fx = NonNullable<Meta["fx"]>;

/** A rate older than this is looked up again the next time the trip is viewed. */
export const FX_MAX_AGE_MS = 12 * 3_600_000;

/** The pair to look up, or null when the trip shows its own currency or already has a fresh rate for the one it wants. */
export function fxNeeded(budget: Pick<Brief["budget"], "currency" | "displayCurrency">, fx: Meta["fx"], now: number = Date.now()): { base: string; want: string } | null {
  const base = budget.currency || "USD";
  const want = budget.displayCurrency ?? null;
  if (!want || want === base) return null;
  const age = fx ? now - Date.parse(fx.asOf) : Number.POSITIVE_INFINITY;
  if (fx && fx.currency === want && fx.rate > 0 && Number.isFinite(age) && age <= FX_MAX_AGE_MS) return null;
  return { base, want };
}

/** Asks the host's lookup, bounded in time. Null when there is no lookup, no rate, or it took too long. */
export async function lookupFx(need: { base: string; want: string }, timeoutMs = 4_000): Promise<Fx | null> {
  const lookup = getFxLookup();
  if (!lookup) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const rate = await Promise.race([lookup(need.base, need.want).catch(() => null), timeout]);
    return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? { currency: need.want, rate, asOf: new Date().toISOString() } : null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Stores a rate on the trip directly (one column of one row; no tick, no event). */
export async function storeFx(db: Db, tripId: string, fx: Fx): Promise<void> {
  await db`update trips set next_action = jsonb_set(coalesce(next_action, '{}'::jsonb), '{fx}', ${jsonb(db, fx)}, true) where id = ${tripId}`;
}

/**
 * Looks up and stores the rate when the trip needs one (the display currency changed, or the rate is missing or old).
 * Returns the rate now in force for the wanted currency, or null when none is needed or none could be had.
 */
export async function refreshFx(db: Db, tripId: string, timeoutMs = 4_000): Promise<Fx | null> {
  if (!getFxLookup()) return null;
  try {
    const rows = await db`select brief->'budget' as budget, next_action->'fx' as fx from trips where id = ${tripId}`;
    const budget = (rows[0]?.budget ?? null) as { currency?: string; displayCurrency?: string | null } | null;
    if (!budget) return null;
    const have = (rows[0]?.fx ?? null) as Meta["fx"];
    const need = fxNeeded({ currency: budget.currency ?? "USD", displayCurrency: budget.displayCurrency ?? null }, have);
    if (!need) return null;
    const fx = await lookupFx(need, timeoutMs);
    if (fx) await storeFx(db, tripId, fx);
    return fx;
  } catch {
    return null;
  }
}

/** The display block for a budget: the stored rate when it is for the currency the trip wants, otherwise none. */
export function displayOf(budget: Pick<Brief["budget"], "currency" | "displayCurrency">, fx: Meta["fx"]): Fx | null {
  const want = budget.displayCurrency ?? null;
  return fx && want && want !== (budget.currency || "USD") && fx.currency === want && fx.rate > 0 ? { currency: fx.currency, rate: fx.rate, asOf: fx.asOf } : null;
}
