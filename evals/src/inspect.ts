/**
 * Read-only look at what an agent returned for a trip (for diagnosing a trial).
 *   pnpm --filter @trip/evals inspect -- <tripId> [agent] [--input] [--events]
 */
import { createDb } from "@trip/engine";

const [tripId, agent] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!tripId) {
  console.error("usage: inspect -- <tripId> [agent] [--input] [--events]");
  process.exit(2);
}
const db = createDb();
try {
  if (process.argv.includes("--events")) {
    const rows = await db`select seq, type, payload from trip_events where trip_id = ${tripId} order by seq`;
    for (const r of rows) console.log(r.seq, r.type, JSON.stringify(r.payload).slice(0, 600));
  } else {
    const rows = agent
      ? await db`select agent, slot_id, status, attempt, error, started_at, finished_at, input, output from tasks where trip_id = ${tripId} and agent = ${agent} order by started_at`
      : await db`select agent, slot_id, status, attempt, error, started_at, finished_at, null as input, null as output from tasks where trip_id = ${tripId} order by started_at`;
    for (const r of rows) {
      const ms = r.started_at && r.finished_at ? (r.finished_at as Date).getTime() - (r.started_at as Date).getTime() : null;
      console.log(`--- ${r.agent} ${r.slot_id ?? "-"} ${r.status} attempt ${r.attempt} ${ms ?? "?"} ms ${r.error ?? ""}`);
      if (agent && process.argv.includes("--input")) console.log("INPUT", JSON.stringify(r.input));
      if (agent) console.log(JSON.stringify(r.output));
    }
  }
} finally {
  await db.end({ timeout: 5 });
}
