import { AGENT_META, setAgentOverrides, EARLY_PREFIX, enableEarlyReply, isMock, isRetryable, keepAlive, prewarm, runAgent, usageOfError } from "@trip/agents";
import { configureEngine, createDb, earlyReply, heartbeatTask, recoverOrphanedTasks, releaseTask, workerApi } from "@trip/engine";
import { closeToolCache, fx, routes } from "@trip/tools";
import type postgres from "postgres";
import { Agent, setGlobalDispatcher } from "undici";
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

  // Exchange rates for showing a trip in the traveler's home currency (keyless public rates, cached for hours).
  configureEngine({ fxRate: async (from, to) => (await fx.rate(from, to)).rate });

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

  // The first reply has two seconds. Idle connections are kept for a minute instead of four seconds, the agent code
  // and the connection are warmed before the first task, and a free request every 45 s keeps one connection open.
  setGlobalDispatcher(new Agent({ keepAliveTimeout: 60_000, keepAliveMaxTimeout: 600_000 }));
  // The first sentence of the reply is shown as soon as it is written, about a second in.
  if (!isMock()) await enableEarlyReply();
  const warmed = Date.now();
  if (await prewarm().catch(() => false)) jsonLog("worker.warm", { ms: Date.now() - warmed });
  const warmer = setInterval(() => { if (!isMock()) void keepAlive(); }, 45_000);
  warmer.unref();
  controller.signal.addEventListener("abort", () => clearInterval(warmer), { once: true });

  // Per-agent model settings live in `agent_settings` (edited on /admin). Re-read every few seconds so a change
  // applies to the next task without a restart.
  const loadAgentSettings = async (): Promise<void> => {
    try {
      const rows = await db<{ agent: string; model: string | null; effort: string | null }[]>`select agent, model, effort from public.agent_settings`;
      setAgentOverrides(Object.fromEntries(rows.map((r) => [r.agent, { model: r.model, effort: r.effort }])));
    } catch (error) {
      jsonLog("worker.settings_failed", { error: redact(error instanceof Error ? error.message : String(error)) });
    }
  };
  await loadAgentSettings();
  const settingsTimer = setInterval(() => void loadAgentSettings(), 5_000);
  controller.signal.addEventListener("abort", () => clearInterval(settingsTimer), { once: true });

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
      earlyReply,
      earlyPrefix: EARLY_PREFIX,
      signal: controller.signal,
      concurrency: Number.isFinite(concurrency) && concurrency > 0 ? concurrency : 8,
      pollMs: 100,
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
