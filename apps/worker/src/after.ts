import type { LogFn } from "./loop";

/**
 * The worker's two small side jobs, written against injected functions so they can be tested with fakes:
 * the Trip Monitor scheduler, and the "keep warm" signal from the web app.
 */

export interface MonitorDeps<D> {
  db: D;
  /** Trips that are locked, not over, and not checked within the interval. */
  dueTrips: (db: D, args: { mock: boolean; limit: number }) => Promise<string[]>;
  /** One monitor pass over one trip (code-only unless the price re-check flag is on). */
  run: (db: D, args: { tripId: string }) => Promise<{ ran: boolean; added: number; reason?: string }>;
  /** The `monitor.enabled` flag, read fresh each pass. */
  enabled: (db: D) => Promise<boolean>;
  isMock: () => boolean;
  log: LogFn;
  /** At most this many trips per pass; the rest wait for the next one. */
  batch?: number;
}

/** One scheduler pass: every due trip is checked once. A trip that fails is logged and does not stop the others. */
export async function monitorPass<D>(deps: MonitorDeps<D>): Promise<{ due: number; checked: number; added: number }> {
  if (!(await deps.enabled(deps.db))) return { due: 0, checked: 0, added: 0 };
  const ids = await deps.dueTrips(deps.db, { mock: deps.isMock(), limit: deps.batch ?? 25 });
  let checked = 0;
  let added = 0;
  for (const tripId of ids) {
    try {
      const r = await deps.run(deps.db, { tripId });
      if (r.ran) { checked += 1; added += r.added; }
    } catch (error) {
      deps.log("monitor.trip_failed", { trip: tripId, error: error instanceof Error ? error.message.slice(0, 300) : String(error) });
    }
  }
  if (ids.length > 0) deps.log("monitor.pass", { due: ids.length, checked, added });
  return { due: ids.length, checked, added };
}

/** Runs a pass now and then every `everyMs`, never two at once, until the signal aborts. */
export function startMonitorScheduler<D>(deps: MonitorDeps<D>, o: { everyMs: number; signal: AbortSignal }): void {
  let running = false;
  const pass = async (): Promise<void> => {
    if (running || o.signal.aborted) return;
    running = true;
    try {
      await monitorPass(deps);
    } catch (error) {
      deps.log("monitor.pass_failed", { error: error instanceof Error ? error.message.slice(0, 300) : String(error) });
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void pass(), 5_000);
  const timer = setInterval(() => void pass(), Math.max(10_000, o.everyMs));
  first.unref();
  timer.unref();
  o.signal.addEventListener("abort", () => { clearTimeout(first); clearInterval(timer); }, { once: true });
}

/**
 * The web app says "someone is about to type" when the home prompt gets focus. The worker answers with the free
 * request it already sends every 45 s (it opens or keeps open the connection to the model API): no model is called,
 * nothing is created. Demo mode does nothing. However many signals arrive, at most one request every `minGapMs`.
 */
export function warmHandler(deps: { isMock: () => boolean; keepAlive: () => Promise<void>; log?: LogFn; minGapMs?: number; now?: () => number }): (signal: string) => boolean {
  let last = Number.NEGATIVE_INFINITY;
  const now = deps.now ?? Date.now;
  return (signal) => {
    if (signal !== "warm" || deps.isMock()) return false;
    const at = now();
    if (at - last < (deps.minGapMs ?? 20_000)) return false;
    last = at;
    deps.log?.("worker.warm_signal", {});
    void deps.keepAlive().catch(() => {});
    return true;
  };
}
