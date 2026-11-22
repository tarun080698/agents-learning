import { currentBudget, refreshReview } from "./cards";
import { refreshTitle } from "./brief";
import type { Db } from "./contracts";
import type { Tx } from "./db";
import { direct, nextActionLabel } from "./director";
import { EngineError } from "./errors";
import { applyLifecycle } from "./lifecycle";
import { resumeLock } from "./lock";
import { isSettled } from "./ops";
import { plan } from "./planner";
import { applyResult } from "./results";
import { reconcile } from "./slots";
import { loadState, persist, type Actor, type TripState } from "./state";

const SYSTEM: Actor = { kind: "system", id: "engine" };
const MAX_PASSES = 24;

/** Staleness -> plan -> (re-apply cached results) -> direct, repeated until nothing moves. */
export async function settle(s: TripState, tx: Tx): Promise<void> {
  const actor = s.actor;
  s.actor = SYSTEM;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    reconcile(s);
    plan(s);
    if (s.replays.length > 0) {
      const ids = s.replays.splice(0);
      const rows = await tx`select id, output from tasks where id in ${tx(ids)}`;
      for (const r of rows) {
        const task = s.task(r.id as string);
        if (!task || r.output == null) continue;
        s.actor = { kind: "agent", id: task.agent };
        applyResult(s, task, r.output);
        s.actor = SYSTEM;
      }
      continue;
    }
    if (direct(s)) continue;
    // A lock that was waiting on a price re-check completes here, then the loop runs once more for the reveal.
    if (!resumeLock(s)) break;
  }
  const required = s.slots.filter((x) => x.required);
  s.trip.progress = { required: required.length, decided: required.filter((x) => isSettled(x)).length };
  for (const c of s.cards) if (c.payload.type === "review" && (c.state === "shown" || c.state === "candidate")) c.payload.budget = currentBudget(s);
  refreshReview(s);
  // The day-plan card on screen carries what is still unanswered about the last request, and nothing that has been answered.
  for (const c of s.cards) {
    if (c.payload.type !== "day_plan" || (c.state !== "shown" && c.state !== "candidate")) continue;
    const open = (s.meta.unmet ?? []).filter((u) => !u.acknowledged);
    if (open.length > 0) c.payload.unmet = open; else delete c.payload.unmet;
  }
  if (s.meta.intakeDone) refreshTitle(s);
  // After the lock the status follows the bookings and the calendar; a debrief card may be released by it.
  applyLifecycle(s);
  s.meta.nextAction = nextActionLabel(s);
  s.actor = actor;
}

/**
 * One engine tick: a single transaction that takes the per-trip advisory lock, loads the whole trip,
 * lets `fn` reduce an action or a task result, settles, and persists (ledger events included).
 */
export async function tick<T>(db: Db, tripId: string, actor: Actor, fn: (s: TripState, tx: Tx) => T | Promise<T>): Promise<{ value: T; seq: number }> {
  const out = await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${tripId}))`;
    const s = await loadState(tx, tripId);
    if (!s) throw new EngineError("not_found", "Trip not found.");
    s.actor = actor;
    const value = await fn(s, tx);
    await settle(s, tx);
    const seq = await persist(tx, s);
    return { value, seq };
  });
  return out as { value: T; seq: number };
}

/** Read-only, consistent snapshot (no lock, never blocks a tick): used by the view and the dossier. */
export async function snapshot(db: Db, tripId: string): Promise<TripState | null> {
  const out = await db.begin("isolation level repeatable read read only", async (tx) => loadState(tx, tripId));
  return out as TripState | null;
}
