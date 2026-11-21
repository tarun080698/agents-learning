import { usageOfError } from "@trip/agents";
import type { AgentId, AgentRunContext, AgentRunResult } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { redact, runWorker, type ClaimedTaskLike, type CostRow, type WorkerApiLike, type WorkerDeps } from "../src/loop";

type FakeDb = { name: "fake" };
const db: FakeDb = { name: "fake" };
const usage = (usd = 0.0123): AgentRunResult["usage"] => ({ model: "claude-test", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, searches: 1, apiCalls: 2, usd });

class FakeEngine implements WorkerApiLike<FakeDb> {
  queue: { msgId: number; taskId: string }[] = [];
  tasks = new Map<string, ClaimedTaskLike>();
  archived: number[] = [];
  completed: { taskId: string; output: unknown; usage?: Record<string, unknown> }[] = [];
  failed: { taskId: string; error: string; retryable: boolean; usage?: Record<string, unknown> }[] = [];
  progress: [string, string][] = [];
  reads: { qty: number; vtSeconds: number }[] = [];
  failComplete = new Set<string>();
  private nextMsg = 1;

  add(agent: AgentId, input: unknown = {}, opts: { claimable?: boolean } = {}): string {
    const taskId = `task-${this.nextMsg}`;
    if (opts.claimable !== false) this.tasks.set(taskId, { taskId, tripId: "trip-1", agent, input, attempt: 1 });
    this.queue.push({ msgId: this.nextMsg++, taskId });
    return taskId;
  }
  async readQueue(_db: FakeDb, args: { qty: number; vtSeconds: number }) {
    this.reads.push(args);
    return this.queue.splice(0, args.qty);
  }
  async archiveMessage(_db: FakeDb, msgId: number) {
    this.archived.push(msgId);
  }
  async claimTask(_db: FakeDb, taskId: string) {
    return this.tasks.get(taskId) ?? null;
  }
  async reportProgress(_db: FakeDb, taskId: string, note: string) {
    this.progress.push([taskId, note]);
  }
  async completeTask(_db: FakeDb, args: { taskId: string; output: unknown; usage?: Record<string, unknown> }) {
    if (this.failComplete.has(args.taskId)) throw new Error("output failed validation");
    this.completed.push(args);
  }
  async failTask(_db: FakeDb, args: { taskId: string; error: string; retryable: boolean; usage?: Record<string, unknown> }) {
    this.failed.push(args);
  }
}

function harness(engine: FakeEngine, runAgent: WorkerDeps<FakeDb>["runAgent"], extra: Partial<WorkerDeps<FakeDb>> = {}) {
  const controller = new AbortController();
  const logs: [string, Record<string, unknown>][] = [];
  const costs: CostRow[] = [];
  const done = runWorker<FakeDb>({
    db, api: engine, runAgent, isMock: () => true, isRetryable: (e) => !(e instanceof Error && e.name === "Fatal"), timeoutMs: () => 1000,
    recordCost: async (_d, row) => void costs.push(row), signal: controller.signal, concurrency: 2, pollMs: 5, vtSeconds: 180, shutdownGraceMs: 50,
    log: (event, fields) => void logs.push([event, fields]), ...extra,
  });
  const until = async (cond: () => boolean, ms = 1500) => {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > ms) throw new Error("condition not met in time");
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  return { controller, logs, costs, done, until };
}

describe("worker loop", () => {
  it("claims, runs, completes, records cost and archives", async () => {
    const engine = new FakeEngine();
    const taskId = engine.add("intake", { prompt: "hi" });
    const seen: { agent: AgentId; input: unknown; ctx: AgentRunContext }[] = [];
    const h = harness(engine, async (agent, input, ctx) => {
      seen.push({ agent, input, ctx });
      await ctx.onProgress?.("reading your request");
      return { output: { ok: true }, usage: usage() };
    });
    await h.until(() => engine.archived.length === 1);
    h.controller.abort();
    await expect(h.done).resolves.toEqual({ processed: 1 });

    expect(seen[0]).toMatchObject({ agent: "intake", input: { prompt: "hi" } });
    expect(seen[0]!.ctx.mock).toBe(true);
    expect(seen[0]!.ctx.signal).toBeInstanceOf(AbortSignal);
    expect(engine.reads[0]).toEqual({ qty: 2, vtSeconds: 180 });
    expect(engine.progress).toEqual([[taskId, "reading your request"]]);
    expect(engine.completed).toHaveLength(1);
    expect(engine.completed[0]).toMatchObject({ taskId, output: { ok: true }, usage: { model: "claude-test", usd: 0.0123 } });
    expect(h.costs).toEqual([{ taskId, tripId: "trip-1", agent: "intake", usage: usage() }]);
    expect(engine.failed).toHaveLength(0);
    const doneLog = h.logs.find(([e]) => e === "task.done")![1];
    expect(doneLog).toMatchObject({ agent: "intake", trip: "trip-1", task: taskId, usd: 0.0123 });
    expect(typeof doneLog.ms).toBe("number");
  });

  it("archives without running when the task cannot be claimed", async () => {
    const engine = new FakeEngine();
    engine.add("intake", {}, { claimable: false });
    let ran = 0;
    const h = harness(engine, async () => {
      ran += 1;
      return { output: {}, usage: usage() };
    });
    await h.until(() => engine.archived.length === 1);
    h.controller.abort();
    await h.done;
    expect(ran).toBe(0);
    expect(engine.completed).toHaveLength(0);
    expect(engine.failed).toHaveLength(0);
  });

  it("fails the task with the retryable flag and still archives", async () => {
    const engine = new FakeEngine();
    const a = engine.add("stay_scout");
    const b = engine.add("critic");
    const c = engine.add("composer");
    engine.failComplete.add(c);
    const h = harness(engine, async (agent) => {
      if (agent === "stay_scout") throw new Error("rate limited");
      if (agent === "critic") {
        const e = new Error("the model declined (key=sk-ant-abc123DEF)");
        e.name = "Fatal";
        throw e;
      }
      return { output: {}, usage: usage() };
    });
    await h.until(() => engine.archived.length === 3);
    h.controller.abort();
    await h.done;
    expect(engine.failed.find((f) => f.taskId === a)).toMatchObject({ retryable: true });
    expect(engine.failed.find((f) => f.taskId === b)).toMatchObject({ retryable: false });
    expect(engine.failed.find((f) => f.taskId === b)!.error).not.toContain("abc123DEF");
    expect(engine.failed.find((f) => f.taskId === c)).toMatchObject({ retryable: true });
    expect(h.costs).toHaveLength(0);
    expect(JSON.stringify(h.logs)).not.toContain("abc123DEF");
  });

  it("writes a cost row for a failed run with the usage it had accumulated", async () => {
    const engine = new FakeEngine();
    const refused = engine.add("flight_scout");
    const plain = engine.add("stay_scout");
    const h = harness(engine, async (agent) => {
      if (agent === "flight_scout") {
        // What the agents package does in real mode: the error carries the meter.
        const e = new Error("flight_scout: the model declined this request") as Error & { usage?: unknown };
        e.name = "Fatal";
        e.usage = usage(0.0421);
        throw e;
      }
      throw new Error("network down before any request");
    }, { usageOfError });
    await h.until(() => engine.archived.length === 2);
    h.controller.abort();
    await h.done;
    expect(h.costs).toEqual([{ taskId: refused, tripId: "trip-1", agent: "flight_scout", usage: usage(0.0421) }]);
    const failed = engine.failed.find((f) => f.taskId === refused);
    expect(failed).toMatchObject({ retryable: false, usage: { usd: 0.0421, inputTokens: 10, searches: 1, failed: true } });
    expect(engine.failed.find((f) => f.taskId === plain)?.usage).toBeUndefined(); // nothing was spent, nothing is recorded
    expect(h.logs.find(([event, f]) => event === "task.failed" && f.task === refused)?.[1]).toMatchObject({ usd: 0.0421 });
  });

  it("never runs more than `concurrency` tasks at once and drains the queue", async () => {
    const engine = new FakeEngine();
    for (let i = 0; i < 7; i++) engine.add("food_scout", { i });
    let active = 0, peak = 0;
    const h = harness(engine, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      return { output: {}, usage: usage(0) };
    });
    await h.until(() => engine.completed.length === 7);
    h.controller.abort();
    await expect(h.done).resolves.toEqual({ processed: 7 });
    expect(peak).toBe(2);
    expect(engine.archived.sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(engine.reads.every((r) => r.qty >= 1 && r.qty <= 2)).toBe(true);
  });

  it("times out a stuck agent as retryable", async () => {
    const engine = new FakeEngine();
    const id = engine.add("flight_scout");
    const h = harness(engine, (_a, _i, ctx) => new Promise<AgentRunResult>((_, reject) => ctx.signal?.addEventListener("abort", () => reject(new Error("aborted")))), { timeoutMs: () => -1990 });
    await h.until(() => engine.failed.length === 1);
    h.controller.abort();
    await h.done;
    expect(engine.failed[0]).toMatchObject({ taskId: id, retryable: true });
    expect(engine.failed[0]!.error).toContain("no result after");
  });

  it("on shutdown lets in-flight work finish within the grace period, then aborts and re-queues the rest", async () => {
    const engine = new FakeEngine();
    const quick = engine.add("intake");
    const stuck = engine.add("pack_builder");
    const h = harness(engine, (agent, _i, ctx) => new Promise<AgentRunResult>((resolve, reject) => {
      if (agent === "intake") setTimeout(() => resolve({ output: {}, usage: usage() }), 20);
      else ctx.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    }));
    await h.until(() => h.logs.filter(([e]) => e === "task.start").length === 2);
    h.controller.abort();
    await h.done;
    expect(engine.completed.map((c) => c.taskId)).toEqual([quick]);
    expect(engine.failed).toEqual([{ taskId: stuck, error: "worker shutting down", retryable: true }]);
    expect(engine.archived.sort()).toEqual([1, 2]);
    expect(h.logs.at(-1)![0]).toBe("worker.stop");
  });

  it("sends a heartbeat while a task runs and, when stopping, hands the task straight back instead of failing it", async () => {
    const engine = new FakeEngine();
    const stuck = engine.add("strategist");
    const beats: string[] = [];
    const released: string[] = [];
    // The agent ignores the abort signal, as a model call in flight would: the worker must not wait for it.
    const h = harness(engine, () => new Promise<AgentRunResult>(() => {}), {
      heartbeat: async (_d, msg) => void beats.push(msg.taskId), heartbeatMs: 10,
      release: async (_d, taskId) => { released.push(taskId); return true; },
      shutdownGraceMs: 0,
    });
    await h.until(() => beats.length >= 2);
    h.controller.abort();
    await h.done;
    expect(beats.every((id) => id === stuck)).toBe(true);
    expect(released).toEqual([stuck]);
    expect(engine.failed).toEqual([]); // released, not failed: no attempt is used up
    expect(engine.archived).toEqual([1]); // the old message goes; release queued a fresh one
    expect(h.logs.some(([e]) => e === "task.released")).toBe(true);
    const count = beats.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(beats.length).toBe(count); // the heartbeat stops with the task
  });

  it("routes a reply meant for the traveler to the engine at once instead of the progress log", async () => {
    const engine = new FakeEngine();
    const id = engine.add("intake");
    const early: [string, string][] = [];
    const h = harness(engine, async (_a, _i, ctx) => {
      await ctx.onProgress?.("reading your request");
      await ctx.onProgress?.("\u0001reply:Vietnam in four nights, great call.");
      return { output: {}, usage: usage() };
    }, { earlyReply: async (_d, taskId, text) => void early.push([taskId, text]), earlyPrefix: "\u0001reply:" });
    await h.until(() => engine.completed.length === 1);
    h.controller.abort();
    await h.done;
    expect(early).toEqual([[id, "Vietnam in four nights, great call."]]);
    expect(engine.progress).toEqual([[id, "reading your request"]]);
  });

  it("extends the visibility timeout for agents that can outlive it", async () => {
    const engine = new FakeEngine();
    engine.add("pack_builder");
    const extended: [number, number][] = [];
    const h = harness(engine, async () => ({ output: {}, usage: usage() }), { timeoutMs: () => 240_000, extendVisibility: async (_d, msgId, s) => void extended.push([msgId, s]) });
    await h.until(() => engine.archived.length === 1);
    h.controller.abort();
    await h.done;
    expect(extended).toEqual([[1, 300]]);
  });
});

describe("redact", () => {
  it("removes keys and connection passwords", () => {
    expect(redact("x sk-ant-api03-AAAA_bbb y")).toBe("x [redacted] y");
    expect(redact("postgresql://postgres:hunter2@127.0.0.1:54322/postgres")).toBe("postgresql://postgres:[redacted]@127.0.0.1:54322/postgres");
    expect(redact("https://x/y?key=AIzaSyA1234567890abcdefghijklmn")).not.toContain("AIzaSy");
  });
});
