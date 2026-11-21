import type { Db } from "./contracts";
import { queueName } from "./db";

/**
 * Tiny out-of-band signals from the web process to the worker (Postgres LISTEN/NOTIFY). Nothing is stored, nothing is
 * queued and no trip is involved; a signal nobody is listening for is simply lost. The channel carries the queue name,
 * so a demo worker and the real one only hear their own web server.
 */
export const workerChannel = (): string => `trip_worker_${queueName()}`.slice(0, 63);

/** "A traveler is about to type": the worker keeps its model connection warm. Costs nothing. */
export async function requestWarm(db: Db): Promise<void> {
  await db`select pg_notify(${workerChannel()}, 'warm')`;
}

/** Worker side. Returns a function that stops listening. */
export async function listenWorkerSignals(db: Db, on: (signal: string) => void): Promise<() => Promise<void>> {
  const sub = await db.listen(workerChannel(), (payload) => on(payload));
  return async () => { await sub.unlisten(); };
}
