import { AGENT_META, setAgentOverrides, EARLY_PREFIX, enableEarlyReply, isMock, isRetryable, keepAlive, prewarm, runAgent, usageOfError } from "@trip/agents";
import { MONITOR, configureEngine, createDb, earlyReply, heartbeatTask, hydrateBookingInput, listenWorkerSignals, loadFlags, monitorDueTrips, recoverOrphanedTasks, releaseTask, runMonitor, workerApi } from "@trip/engine";
import { closeToolCache, fx, routes, weather } from "@trip/tools";
import type postgres from "postgres";
import { Agent, setGlobalDispatcher } from "undici";
import { startMonitorScheduler, warmHandler } from "./after";
import { startCommerceScheduler } from "./commerce";
import { withTravelerNotes } from "@trip/social";
import { startTickScheduler } from "./social";
import { startPrintScheduler } from "./print";
import { startEmbedScheduler } from "./embeds";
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

  // Real mode with a Google key: travel between a day's stops is measured too, one matrix per day of the plan
  // (cached by the routing tool; the `days.measured_travel` flag switches it off). Without it the engine estimates
  // from distance with a detour factor.
  if (!isMock() && process.env.GOOGLE_MAPS_API_KEY) {
    configureEngine({
      dayTravel: async (points) => {
        if (points.length < 2) return null;
        const result = await routes.matrixDetailed(points, points, "DRIVE");
        return result.source === "estimate" ? null : result.minutes;
      },
    });
  }

  // The Trip Monitor reads the forecast for trips about to start (keyless public API, cached). Demo mode: no network.
  if (!isMock()) configureEngine({ forecast: async (lat, lng, start, end) => (await weather.forecast(lat, lng, start, end))?.days ?? null });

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

  // "Someone is about to type" from the web app's prompt box: keep the model connection warm (see after.ts).
  const onSignal = warmHandler({ isMock, keepAlive, log: jsonLog });
  const stopListening = await listenWorkerSignals(db, (signal) => { onSignal(signal); }).catch((error: unknown) => {
    jsonLog("worker.listen_failed", { error: redact(error instanceof Error ? error.message : String(error)) });
    return null;
  });
  controller.signal.addEventListener("abort", () => { void stopListening?.().catch(() => {}); }, { once: true });

  // The Trip Monitor: locked trips are looked at every few hours (weather, deadlines, check-in, unbooked items).
  // Code only; the paid price re-check stays behind its own flag. MONITOR_SCHEDULER=off leaves it to "Check now".
  if ((process.env.MONITOR_SCHEDULER ?? "on").toLowerCase() !== "off") {
    startMonitorScheduler<Db>({
      db, isMock, log: jsonLog,
      enabled: async (d) => (await loadFlags(d))["monitor.enabled"],
      dueTrips: (d, args) => monitorDueTrips(d, { ...args, intervalHours: Number(process.env.MONITOR_INTERVAL_HOURS ?? MONITOR.intervalHours) }),
      run: (d, args) => runMonitor(d, args),
    }, { everyMs: Number(process.env.MONITOR_SCAN_MINUTES ?? 10) * 60_000, signal: controller.signal });
  }

  // Commerce: price snapshots at lock, the Koolee 72-hour reminder, price watch, mock commissions, expired checkouts.
  if ((process.env.COMMERCE_SCHEDULER ?? "on").toLowerCase() !== "off") {
    startCommerceScheduler({ db, log: jsonLog, everyMs: Number(process.env.COMMERCE_SCAN_MINUTES ?? 5) * 60_000, signal: controller.signal });
  }

  // Earned ticks (Verified traveler, Trusted guide): checked hourly, recomputed once a day after 03:00 UTC.
  startTickScheduler(db, { log: jsonLog, signal: controller.signal });

  // Printed books (PRINT_ORDERS=1 only): print files for paid orders, sending them to the printer, refunds, and
  // clearing shipping addresses 90 days after an order is final.
  startPrintScheduler(db, { log: jsonLog, signal: controller.signal });

  // Embed thumbnails (Instagram, TikTok, YouTube) expire: a few at a time, asked again from oEmbed, never in a page's way.
  startEmbedScheduler(db, { log: jsonLog, signal: controller.signal });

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
      // A real Booking Assistant run reads the uploaded PDF or image itself: its bytes are attached here, for this call only.
      // The place scouts also get what past travelers answered about these places ("Ask the traveler"), as data.
      runAgent: async (agent, input, ctx) => {
        const hydrated = agent === "booking_assistant" && !ctx.mock ? await hydrateBookingInput(db, input) : await withTravelerNotes(db, agent, input);
        return runAgent(agent, hydrated, ctx);
      },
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
