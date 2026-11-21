import type { AgentId, AgentRunContext, AgentRunResult } from "@trip/protocol";

/**
 * The worker loop, written against the WorkerApi contract with every dependency injected so it can be tested with fakes.
 * `D` is the database handle type (postgres.Sql in production).
 */
export interface ClaimedTaskLike { taskId: string; tripId: string; agent: AgentId; input: unknown; attempt: number }
export interface WorkerApiLike<D> {
  readQueue(db: D, args: { qty: number; vtSeconds: number }): Promise<{ msgId: number; taskId: string }[]>;
  archiveMessage(db: D, msgId: number): Promise<void>;
  claimTask(db: D, taskId: string): Promise<ClaimedTaskLike | null>;
  reportProgress(db: D, taskId: string, note: string): Promise<void>;
  completeTask(db: D, args: { taskId: string; output: unknown; usage?: Record<string, unknown> }): Promise<void>;
  failTask(db: D, args: { taskId: string; error: string; retryable: boolean; usage?: Record<string, unknown> }): Promise<void>;
}

export interface CostRow { taskId: string; tripId: string; agent: AgentId; usage: AgentRunResult["usage"] }
export type LogFn = (event: string, fields: Record<string, string | number | boolean | null>) => void;

export interface WorkerDeps<D> {
  db: D;
  api: WorkerApiLike<D>;
  runAgent: (agent: AgentId, input: unknown, ctx: AgentRunContext) => Promise<AgentRunResult>;
  isMock: () => boolean;
  isRetryable: (error: unknown) => boolean;
  timeoutMs: (agent: AgentId) => number;
  /** Writes one cost_ledger row. Failures are logged, never fatal. */
  recordCost?: (db: D, row: CostRow) => Promise<void>;
  /** What a failed run had spent before it failed (tokens, searches, tool calls), when the error carries it. */
  usageOfError?: (error: unknown) => AgentRunResult["usage"] | null;
  /** Pushes a message's visibility timeout out for agents that can run longer than `vtSeconds`. */
  extendVisibility?: (db: D, msgId: number, seconds: number) => Promise<void>;
  /**
   * "Still on it", sent every `heartbeatMs` for each running task (and keeps its queue message hidden). With a
   * heartbeat the visibility timeout can be short: a task whose worker dies is picked up again within seconds.
   */
  heartbeat?: (db: D, msg: { msgId: number; taskId: string }) => Promise<void>;
  heartbeatMs?: number;
  /** A progress note that starts with `earlyPrefix` is a reply for the traveler: it goes here instead of the progress log. */
  earlyReply?: (db: D, taskId: string, text: string) => Promise<void>;
  earlyPrefix?: string;
  /** Hands a running task straight back to the queue when the worker is stopping (no attempt used, no waiting). */
  release?: (db: D, taskId: string) => Promise<boolean>;
  /** Aborting this stops the loop: no new reads, in-flight tasks get `shutdownGraceMs` to finish, then are aborted. */
  signal: AbortSignal;
  concurrency?: number;
  pollMs?: number;
  vtSeconds?: number;
  shutdownGraceMs?: number;
  log?: LogFn;
}

export const jsonLog: LogFn = (event, fields) => {
  process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), event, ...fields })}\n`);
};

/** Never let a secret reach the logs, whatever an upstream error message contains. */
export function redact(text: string): string {
  return text
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted]")
    .replace(/(postgres(?:ql)?:\/\/[^:\s/]+):[^@\s]+@/g, "$1:[redacted]@")
    .replace(/((?:key|token|secret|password|authorization)["']?\s*[=:]\s*["']?)[^\s"'&]+/gi, "$1[redacted]");
}

const errorText = (error: unknown): string => redact(error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 1000);

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

class TaskTimeout extends Error {
  constructor(agent: string, ms: number) {
    super(`${agent}: no result after ${ms} ms`);
    this.name = "TaskTimeout";
  }
}

export async function runWorker<D>(deps: WorkerDeps<D>): Promise<{ processed: number }> {
  const { db, api, signal } = deps;
  const concurrency = Math.max(1, Math.floor(deps.concurrency ?? 8));
  const pollMs = deps.pollMs ?? 250;
  const vtSeconds = deps.vtSeconds ?? 180;
  const graceMs = deps.shutdownGraceMs ?? 10_000;
  const log = deps.log ?? jsonLog;
  const inFlight = new Map<Promise<void>, AbortController>();
  let processed = 0;

  async function archive(msgId: number): Promise<void> {
    try {
      await api.archiveMessage(db, msgId);
    } catch (error) {
      log("queue.archive_failed", { msgId, error: errorText(error) });
    }
  }

  async function handle(msg: { msgId: number; taskId: string }, controller: AbortController): Promise<void> {
    let claimed: ClaimedTaskLike | null;
    try {
      claimed = await api.claimTask(db, msg.taskId);
    } catch (error) {
      // Leave the message alone: it becomes visible again after the visibility timeout.
      log("task.claim_failed", { task: msg.taskId, error: errorText(error) });
      return;
    }
    if (!claimed) {
      await archive(msg.msgId);
      log("task.skipped", { task: msg.taskId });
      return;
    }
    const { taskId, tripId, agent, attempt } = claimed;
    const mock = deps.isMock();
    const limit = deps.timeoutMs(agent);
    const started = Date.now();
    log("task.start", { agent, trip: tripId, task: taskId, attempt, mock });

    const beat = deps.heartbeat
      ? setInterval(() => {
          deps.heartbeat?.(db, msg).catch((error) => log("task.heartbeat_failed", { task: taskId, error: errorText(error) }));
        }, deps.heartbeatMs ?? 5_000)
      : undefined;
    if (!deps.heartbeat && deps.extendVisibility && limit + 20_000 > vtSeconds * 1000) {
      try {
        await deps.extendVisibility(db, msg.msgId, Math.ceil(limit / 1000) + 60);
      } catch (error) {
        log("queue.extend_failed", { task: taskId, error: errorText(error) });
      }
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const backstop = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new TaskTimeout(agent, limit + 2_000));
          controller.abort();
        }, limit + 2_000);
      });
      // A stopping worker does not wait for a model call to come back: the race ends the moment it is aborted.
      const stopped = new Promise<never>((_, reject) => {
        const onAbort = (): void => reject(new Error("worker shutting down"));
        if (controller.signal.aborted) onAbort();
        else controller.signal.addEventListener("abort", onAbort, { once: true });
      });
      stopped.catch(() => {});
      const result = await Promise.race([
        stopped,
        deps.runAgent(agent, claimed.input, {
          mock,
          signal: controller.signal,
          onProgress: async (note) => {
            try {
              if (deps.earlyReply && deps.earlyPrefix && note.startsWith(deps.earlyPrefix)) {
                await deps.earlyReply(db, taskId, note.slice(deps.earlyPrefix.length));
                return;
              }
              await api.reportProgress(db, taskId, note.slice(0, 200));
            } catch {
              // progress is best effort
            }
          },
        }),
        backstop,
      ]);
      clearTimeout(timer);
      clearInterval(beat);
      await api.completeTask(db, { taskId, output: result.output, usage: { ...result.usage, ms: Date.now() - started } });
      if (deps.recordCost) {
        try {
          await deps.recordCost(db, { taskId, tripId, agent, usage: result.usage });
        } catch (error) {
          log("cost.write_failed", { task: taskId, error: errorText(error) });
        }
      }
      await archive(msg.msgId);
      processed += 1;
      log("task.done", { agent, trip: tripId, task: taskId, ms: Date.now() - started, usd: Number(result.usage.usd.toFixed(5)), model: result.usage.model, attempt, mock });
    } catch (error) {
      clearTimeout(timer);
      clearInterval(beat);
      const shuttingDown = signal.aborted && controller.signal.aborted && !(error instanceof TaskTimeout);
      if (shuttingDown && deps.release) {
        // Hand the task straight back: another worker (or this one after a restart) picks it up at once.
        try {
          const released = await deps.release(db, taskId);
          await archive(msg.msgId);
          log("task.released", { agent, trip: tripId, task: taskId, ms: Date.now() - started, released });
          return;
        } catch (releaseError) {
          log("task.release_failed", { task: taskId, error: errorText(releaseError) });
        }
      }
      const retryable = shuttingDown || error instanceof TaskTimeout || deps.isRetryable(error);
      const text = shuttingDown ? "worker shutting down" : errorText(error);
      // A failed run still cost something: the usage it had accumulated goes on the ledger like any other.
      const spent = deps.usageOfError?.(error) ?? null;
      try {
        await api.failTask(db, { taskId, error: text, retryable, ...(spent ? { usage: { ...spent, ms: Date.now() - started, failed: true } } : {}) });
        await archive(msg.msgId);
      } catch (failError) {
        log("task.fail_write_failed", { task: taskId, error: errorText(failError) });
      }
      if (spent && deps.recordCost) {
        try {
          await deps.recordCost(db, { taskId, tripId, agent, usage: spent });
        } catch (costError) {
          log("cost.write_failed", { task: taskId, error: errorText(costError) });
        }
      }
      processed += 1;
      log("task.failed", { agent, trip: tripId, task: taskId, ms: Date.now() - started, retryable, attempt, mock, usd: spent ? Number(spent.usd.toFixed(5)) : 0, error: text });
    }
  }

  log("worker.start", { concurrency, pollMs, vtSeconds, mock: deps.isMock() });
  while (!signal.aborted) {
    const free = concurrency - inFlight.size;
    if (free <= 0) {
      await Promise.race(inFlight.keys());
      continue;
    }
    let messages: { msgId: number; taskId: string }[] = [];
    try {
      messages = await api.readQueue(db, { qty: free, vtSeconds });
    } catch (error) {
      log("queue.read_failed", { error: errorText(error) });
      await sleep(Math.max(pollMs, 1000), signal);
      continue;
    }
    for (const msg of messages) {
      const controller = new AbortController();
      const run: Promise<void> = handle(msg, controller)
        .catch((error) => log("task.unhandled", { task: msg.taskId, error: errorText(error) }))
        .finally(() => inFlight.delete(run));
      inFlight.set(run, controller);
    }
    if (messages.length === 0) await sleep(pollMs, signal);
  }

  if (inFlight.size > 0) {
    log("worker.draining", { inFlight: inFlight.size, graceMs });
    const drained = Promise.allSettled([...inFlight.keys()]);
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<"grace">((resolve) => {
      graceTimer = setTimeout(() => resolve("grace"), graceMs);
    });
    if ((await Promise.race([drained, grace])) === "grace") {
      for (const controller of inFlight.values()) controller.abort();
      await drained;
    }
    clearTimeout(graceTimer);
  }
  log("worker.stop", { processed });
  return { processed };
}
