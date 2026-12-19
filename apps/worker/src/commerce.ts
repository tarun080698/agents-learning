import { bookingMode, confirmDueMockCommissions, expireStaleOrders, kooleeReminderSweep, priceLockSweep, priceWatchSweep, retryPayouts, snapshotSweep } from "@trip/commerce";
import type postgres from "postgres";
import type { LogFn } from "./loop";

type Db = postgres.Sql;

/**
 * The worker's commerce jobs, one pass every few minutes, never two at once:
 *   price snapshots for locked trips that have none for their version (covers every way a trip gets locked),
 *   the Koolee reminder 72 hours before a JFK / LGA / EWR departure (once per trip),
 *   price watch on the unbooked stays of upcoming trips (rate APIs only, never an agent run),
 *   mock commissions confirming themselves after the stay, and checkouts whose holds ran out,
 *   Price Locks (ending reminders, endings, unpaid ones cancelled) and payouts whose provider did not answer.
 * Each job is wrapped on its own: one failing is logged and the others still run. COMMERCE_SCHEDULER=off disables it.
 */

export interface CommerceJobs {
  snapshots: (db: Db) => Promise<{ taken: number; empty: number }>;
  koolee: (db: Db) => Promise<number>;
  watch: (db: Db) => Promise<{ trips: number; checked: number; dropped: number }>;
  mockCommissions: (db: Db) => Promise<number>;
  expire: (db: Db) => Promise<number>;
  priceLocks: (db: Db) => Promise<{ expired: number; cancelled: number; reminded: number }>;
  payouts: (db: Db) => Promise<number>;
}

export const defaultJobs: CommerceJobs = {
  snapshots: (db) => snapshotSweep(db, { limit: 50 }),
  koolee: (db) => kooleeReminderSweep(db, { limit: 100 }),
  watch: (db) => priceWatchSweep({ db }, { limit: 20 }),
  mockCommissions: (db) => confirmDueMockCommissions(db, { limit: 50 }),
  expire: (db) => expireStaleOrders({ db }, { limit: 50 }),
  priceLocks: (db) => priceLockSweep({ db }, { limit: 50 }),
  payouts: (db) => retryPayouts({ db }, { limit: 20 }),
};

const message = (error: unknown): string => (error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300));

/** One pass over every job. Returns what each did (null when it failed). */
export async function commercePass(db: Db, log: LogFn, jobs: CommerceJobs = defaultJobs): Promise<Record<keyof CommerceJobs, unknown>> {
  const out = {} as Record<keyof CommerceJobs, unknown>;
  for (const name of Object.keys(jobs) as (keyof CommerceJobs)[]) {
    try {
      out[name] = await jobs[name](db);
    } catch (error) {
      out[name] = null;
      log("commerce.job_failed", { job: name, error: message(error) });
    }
  }
  // One flat log line when anything happened: job_field = count.
  const fields: Record<string, number> = {};
  for (const [job, v] of Object.entries(out)) {
    if (typeof v === "number") fields[job] = v;
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === "number") fields[`${job}_${k}`] = x;
  }
  if (Object.values(fields).some((n) => n > 0)) log("commerce.pass", fields);
  return out;
}

/** Runs a pass shortly after start and then every `everyMs`, until the signal aborts. Never throws. */
export function startCommerceScheduler(o: { db: Db; log: LogFn; everyMs: number; signal: AbortSignal; jobs?: CommerceJobs }): void {
  try {
    // Refuses a live mode that is not enabled: logged once, and the jobs that need no provider still run.
    bookingMode();
  } catch (error) {
    o.log("commerce.mode_refused", { error: message(error) });
  }
  let running = false;
  const pass = async (): Promise<void> => {
    if (running || o.signal.aborted) return;
    running = true;
    try {
      await commercePass(o.db, o.log, o.jobs);
    } catch (error) {
      o.log("commerce.pass_failed", { error: message(error) });
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void pass(), 15_000);
  const timer = setInterval(() => void pass(), Math.max(30_000, o.everyMs));
  first.unref();
  timer.unref();
  o.signal.addEventListener("abort", () => { clearTimeout(first); clearInterval(timer); }, { once: true });
}
