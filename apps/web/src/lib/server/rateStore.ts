import type postgres from "postgres";
import { secondsUntilReset, windowStart, type Rule } from "../limits";

type Db = postgres.Sql;

export type RateResult = { ok: true } | { ok: false; rule: Rule; retryAfterSec: number };

/**
 * Counts one request against every rule and says whether all of them still hold. One upsert per rule, so two
 * requests racing for the last place cannot both get it. A refused request is counted too: hammering a closed
 * door does not reopen it sooner, and the window is fixed, so it does not push the reset back either.
 */
export async function hit(db: Db, subject: string, rules: Rule[], nowMs: number = Date.now()): Promise<RateResult> {
  let worst: { rule: Rule; retryAfterSec: number } | null = null;
  for (const rule of rules) {
    const start = new Date(windowStart(nowMs, rule.windowSec));
    const rows = await db<{ count: number }[]>`
      insert into rate_limits (subject, bucket, window_start, count) values (${subject}, ${rule.bucket}, ${start}, 1)
      on conflict (subject, bucket, window_start) do update set count = rate_limits.count + 1
      returning count`;
    const count = rows[0]?.count ?? 1;
    if (count > rule.limit) {
      const retryAfterSec = secondsUntilReset(nowMs, rule.windowSec);
      if (!worst || retryAfterSec > worst.retryAfterSec) worst = { rule, retryAfterSec };
    }
  }
  // Old windows are only ever read by this sweep; do it now and then rather than on every request.
  if (Math.random() < 0.02) void db`delete from rate_limits where window_start < now() - interval '2 days'`.catch(() => {});
  return worst ? { ok: false, ...worst } : { ok: true };
}

/**
 * The prompt box's "about to type" signal: one per user per two minutes is plenty to keep the worker's model
 * connection open. Past it the route simply does nothing, so the limit is never shown to anyone.
 */
export const WARM_RULE: Rule = { bucket: "warm:120", limit: 1, windowSec: 120, what: "in two minutes" };

/** True when this user's warm-up signal should be passed on; false when one already went out in this window. */
export async function warmAllowed(db: Db, userId: string, nowMs: number = Date.now()): Promise<boolean> {
  return (await hit(db, userId, [WARM_RULE], nowMs)).ok;
}

/** What a trip has cost so far. With `ownerId`, someone else's trip reads as 0, so the guard never describes a trip the caller cannot see. */
export async function tripSpendUsd(db: Db, tripId: string, ownerId?: string): Promise<number> {
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) return 0;
  const rows = ownerId
    ? await db<{ usd: string | null }[]>`select coalesce(sum(c.usd), 0)::text as usd from cost_ledger c join trips t on t.id = c.trip_id where c.trip_id = ${tripId} and t.owner_id = ${ownerId}`
    : await db<{ usd: string | null }[]>`select coalesce(sum(usd), 0)::text as usd from cost_ledger where trip_id = ${tripId}`;
  return Number(rows[0]?.usd ?? 0) || 0;
}
