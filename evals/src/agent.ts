/**
 * Runs ONE real agent on the input a trip already produced, outside the worker: the cheap way to check a fix to an
 * agent without paying for a whole trip. Nothing is written back to the trip.
 *
 *   pnpm --filter @trip/evals agent -- <tripId> <agent> [--slot stay:kyoto] [--full]
 */
import { runAgent } from "@trip/agents";
import { createDb } from "@trip/engine";
import type { AgentId } from "@trip/protocol";

const args = process.argv.slice(2).filter((a) => a !== "--");
const [tripId, agent] = args.filter((a) => !a.startsWith("--"));
const slotAt = args.indexOf("--slot");
const slot = slotAt >= 0 ? args[slotAt + 1] : null;
if (!tripId || !agent) {
  console.error("usage: agent -- <tripId> <agent> [--slot <slotId>] [--full]");
  process.exit(2);
}
const db = createDb();
try {
  const rows = slot
    ? await db`select input from tasks where trip_id = ${tripId} and agent = ${agent} and slot_id = ${slot} order by started_at desc nulls last limit 1`
    : await db`select input from tasks where trip_id = ${tripId} and agent = ${agent} order by started_at desc nulls last limit 1`;
  const input = rows[0]?.input as unknown;
  if (!input) throw new Error("no " + agent + " task found for trip " + tripId);
  const t0 = Date.now();
  const secs = (): string => ((Date.now() - t0) / 1000).toFixed(1);
  const notes: string[] = [];
  try {
    const r = await runAgent(agent as AgentId, input, { mock: false, onProgress: (n) => void notes.push(secs() + "s " + n) });
    console.log("OK " + agent + " in " + secs() + " s, $" + r.usage.usd.toFixed(3) + ", " + r.usage.searches + " searches, " + r.usage.apiCalls + " tool calls");
    console.log(notes.join("\n"));
    console.log(args.includes("--full") ? JSON.stringify(r.output, null, 1) : JSON.stringify(r.output));
  } catch (e) {
    console.log("FAILED " + agent + " after " + secs() + " s: " + (e instanceof Error ? e.message : String(e)));
    console.log(notes.join("\n"));
    process.exitCode = 1;
  }
} finally {
  await db.end({ timeout: 5 });
}
