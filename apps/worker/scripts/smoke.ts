/**
 * End-to-end smoke test of the worker against the local database, in mock mode, on its own queue.
 *
 *   pnpm --filter @trip/worker smoke
 *
 * Creates a trip for the seeded test user, runs the worker loop in-process until the queue stays quiet, prints what
 * happened, then removes the trip and the temporary queue. Nothing here calls a model or an external API.
 */
import { AGENT_META, isRetryable, runAgent } from "@trip/agents";
import { createDb, engine, workerApi } from "@trip/engine";
import { runWorker } from "../src/loop";

const queue = `agent_tasks_smoke_${process.pid}`;
process.env.AGENT_TASKS_QUEUE = queue;
process.env.MOCK_AGENTS = "true";
process.env.MOCK_DELAY_MS = process.env.MOCK_DELAY_MS ?? "80";

const db = createDb();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let tripId: string | null = null;

try {
  const users = await db<{ id: string }[]>`select id from auth.users where email = 'test@trip.local' limit 1`;
  const ownerId = users[0]?.id;
  if (!ownerId) throw new Error("seeded user test@trip.local not found");
  await db`select pgmq.create(${queue})`;

  const controller = new AbortController();
  const lines: string[] = [];
  const worker = runWorker({
    db, api: workerApi, runAgent, isMock: () => true, isRetryable, timeoutMs: (agent) => AGENT_META[agent].timeoutMs, signal: controller.signal, concurrency: 8, pollMs: 100, vtSeconds: 180,
    recordCost: async (sql, row) => {
      const u = row.usage;
      await sql`
        insert into cost_ledger (trip_id, run_id, task_id, agent, model, input_tokens, output_tokens, cache_read_tokens, searches, api_calls, usd)
        select t.trip_id, t.run_id, t.id, ${row.agent}, ${u.model}, ${u.inputTokens}, ${u.outputTokens}, ${u.cacheReadTokens}, ${u.searches}, ${u.apiCalls}, ${u.usd.toFixed(5)}
        from tasks t where t.id = ${row.taskId}`;
    },
    log: (event, fields) => {
      if (event.startsWith("task.")) lines.push(`${event} ${fields.agent ?? ""} ${fields.ms ?? ""}${fields.error ? ` ${fields.error}` : ""}`.trim());
    },
  });

  const created = await engine.createTrip(db, { ownerId, prompt: "Plan a trip for me to Vietnam, 4 nights and 5 days." });
  tripId = created.tripId;

  // Answer the dates question as soon as it appears, then let speculation run until the queue has been quiet for a while.
  let answered = false;
  let quietSince = Date.now();
  let lastCount = -1;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    await sleep(150);
    const view = await engine.getTripView(db, { tripId, userId: ownerId });
    if (!answered && view?.feed.some((c) => c.payload.type === "ask")) {
      answered = true;
      const result = await engine.dispatch(db, { tripId, userId: ownerId, action: { type: "edit_brief", patch: { dates: { start: "2027-02-22", end: "2027-02-26", hint: null } }, confirmed: true } });
      lines.push(`dispatch edit_brief dates -> ${result.ok ? "ok" : result.error}`);
    }
    const tasks = await db<{ n: number; active: number }[]>`select count(*)::int as n, count(*) filter (where status in ('pending','running'))::int as active from tasks where trip_id = ${tripId}`;
    const { n, active } = tasks[0]!;
    if (n !== lastCount || active > 0) {
      lastCount = n;
      quietSince = Date.now();
    }
    if (answered && Date.now() - quietSince > 2_500) break;
  }
  controller.abort();
  const { processed } = await worker;

  const tasks = await db<{ agent: string; slot_id: string | null; status: string; attempt: number; notes: number; error: string | null }[]>`
    select agent, slot_id, status, attempt, jsonb_array_length(progress) as notes, error from tasks where trip_id = ${tripId} order by started_at nulls last`;
  const ledger = await db<{ n: number }[]>`select count(*)::int as n from cost_ledger where trip_id = ${tripId}`;
  const slots = await db<{ slot_id: string; status: string }[]>`select slot_id, status from slots where trip_id = ${tripId} order by slot_id`;
  const cards = await db<{ type: string; state: string }[]>`select type, state from cards where trip_id = ${tripId} order by created_at`;
  console.log(lines.join("\n"));
  console.log("\nprocessed:", processed, "| cost_ledger rows:", ledger[0]!.n);
  console.table(tasks.map((t) => ({ agent: t.agent, slot: t.slot_id, status: t.status, attempt: t.attempt, notes: t.notes, error: t.error?.slice(0, 80) ?? "" })));
  console.log("slots:", slots.map((s) => `${s.slot_id}=${s.status}`).join(", "));
  console.log("cards:", cards.map((c) => `${c.type}(${c.state})`).join(", "));
  const failed = tasks.filter((t) => t.status === "failed");
  if (failed.length > 0) process.exitCode = 1;
} finally {
  if (tripId) await db`delete from trips where id = ${tripId}`.catch(() => {});
  await db`select pgmq.drop_queue(${queue})`.catch(() => {});
  await db.end({ timeout: 5 });
}
