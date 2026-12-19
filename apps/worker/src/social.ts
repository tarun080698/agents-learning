import { runTicks } from "@trip/social";
import type postgres from "postgres";

type Db = postgres.Sql;
type LogFn = (event: string, data: Record<string, string | number | boolean | null>) => void;

/** One lock id for the tick pass, so two workers never recompute ticks at the same time. */
const TICK_LOCK = 0x7469636b; // "tick"
const HOUR = 3_600_000;

/** Whether the pass is due: once a day, at the first check after 03:00 UTC (or right away when it never ran). */
export function tickPassDue(lastRunAt: number | null, now: number): boolean {
  if (lastRunAt == null) return true;
  const today3 = new Date(now);
  today3.setUTCHours(3, 0, 0, 0);
  const boundary = today3.getTime() <= now ? today3.getTime() : today3.getTime() - 24 * HOUR;
  return lastRunAt < boundary;
}

/**
 * The nightly earned-tick pass (Verified traveler, Trusted guide). Checked every hour and run once a day; a
 * session-level advisory lock keeps a second worker out. The `social.ticks` flag in env (`SOCIAL_TICKS=0`) turns it off.
 */
export function startTickScheduler(db: Db, o: { log: LogFn; signal: AbortSignal; everyMs?: number }): void {
  if (process.env.SOCIAL_TICKS === "0") return;
  let lastRunAt: number | null = null;
  let running = false;
  const pass = async (): Promise<void> => {
    if (running || o.signal.aborted || !tickPassDue(lastRunAt, Date.now())) return;
    running = true;
    try {
      // The lock lives on one reserved connection for the whole pass; runTicks uses the pool for its own transactions.
      const conn = await db.reserve();
      try {
        const [got] = await conn<{ ok: boolean }[]>`select pg_try_advisory_lock(${TICK_LOCK}) as ok`;
        if (got?.ok) {
          try {
            const result = await runTicks(db);
            o.log("social.ticks", { checked: result.checked, changed: result.changed });
          } finally {
            await conn`select pg_advisory_unlock(${TICK_LOCK})`;
          }
        }
      } finally {
        conn.release();
      }
      lastRunAt = Date.now();
    } catch (error) {
      o.log("social.ticks_failed", { error: error instanceof Error ? error.message.slice(0, 300) : String(error) });
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void pass(), 30_000);
  const timer = setInterval(() => void pass(), Math.max(60_000, o.everyMs ?? HOUR));
  first.unref();
  timer.unref();
  o.signal.addEventListener("abort", () => { clearTimeout(first); clearInterval(timer); }, { once: true });
}
