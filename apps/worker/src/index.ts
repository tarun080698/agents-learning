import { AGENT_META, isMock, isRetryable, runAgent, usageOfError } from "@trip/agents";
import { configureEngine, createDb, heartbeatTask, recoverOrphanedTasks, releaseTask, workerApi } from "@trip/engine";
import { closeToolCache, routes } from "@trip/tools";
import type postgres from "postgres";
import { jsonLog, redact, runWorker, type CostRow } from "./loop";

type Db = postgres.Sql;

const queueName = (): string => process.env.AGENT_TASKS_QUEUE || "agent_tasks";

async function recordCost(db: Db, row: CostRow): Promise<void> {
  const u = row.usage;
  await db`
    insert into cost_ledger (trip_id, run_id, task_id, agent, model, input_tokens, output_tokens, cache_read_tokens, searches, api_calls, usd)
    select t.trip_id, t.run_id, t.id, ${row.agent}, ${u.model}, ${u.inputTokens}, ${u.outputTokens}, ${u.cacheReadTokens}, ${u.searches}, ${u.apiCalls}, ${u.usd.toFixed(5)}
    from tasks t where t.id = ${row.taskId}`;
}

async function extendVisibility(db: Db, msgId: number, seconds: number): Promise<void> {
  await db`select pgmq.set_vt(${queueName()}, ${msgId}::bigint, ${seconds}::integer)`;
}

async function main(): Promise<void> {
  const db = createDb();
  const controller = new AbortController();
  let signals = 0;
  const stop = (name: string) => {
    signals += 1;
    jsonLog("worker.signal", { signal: name });
    if (signals > 1) process.exit(1);
    controller.abort();
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  // Real mode with a Google key: airport transfers use measured driving times instead of a distance estimate.
  if (!isMock() && process.env.GOOGLE_MAPS_API_KEY) {
    configureEngine({
      transferMinutes: async (from, to) => {
        const result = await routes.matrixDetailed([from], [to], "DRIVE");
        const minutes = result.minutes[0]?.[0];
        return result.source === "estimate" || typeof minutes !== "number" ? null : minutes;
      },
    });
  }

  const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 8);
  // Short visibility timeout, kept alive by the heartbeat: a task whose worker dies is back in the queue within seconds.
  const vtSeconds = 45;
  try {
    const recovered = await recoverOrphanedTasks(db).catch((error: unknown) => {
      jsonLog("worker.recover_failed", { error: redact(error instanceof Error ? error.message : String(error)) });
      return 0;
    });
    if (recovered > 0) jsonLog("worker.recovered", { tasks: recovered });
    await runWorker<Db>({
      db,
      api: workerApi,
      runAgent,
      isMock,
      isRetryable,
      timeoutMs: (agent) => AGENT_META[agent]?.timeoutMs ?? 90_000,
      recordCost,
      usageOfError,
      extendVisibility,
      heartbeat: async (d, msg) => {
        await heartbeatTask(d, msg.taskId);
        await extendVisibility(d, msg.msgId, vtSeconds);
      },
      heartbeatMs: 5_000,
      release: releaseTask,
      signal: controller.signal,
      concurrency: Number.isFinite(concurrency) && concurrency > 0 ? concurrency : 8,
      pollMs: 250,
      vtSeconds,
      // A restart (tsx watch, a deploy) is not worth waiting on a 30-second model call: release and move on.
      shutdownGraceMs: Number(process.env.WORKER_SHUTDOWN_GRACE_MS ?? 1_000),
    });
  } finally {
    await closeToolCache().catch(() => {});
    await db.end({ timeout: 5 }).catch(() => {});
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    jsonLog("worker.crash", { error: redact(error instanceof Error ? `${error.name}: ${error.message}` : String(error)) });
    process.exit(1);
  },
);
