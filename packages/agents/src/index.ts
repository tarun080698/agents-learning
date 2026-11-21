import { AGENT_IO, type AgentId, type AgentRunContext, type AgentRunResult } from "@trip/protocol";
import { AgentAbortedError, AgentConfigError, AgentError, AgentInputError, AgentTimeoutError, attachUsage, usageOfError } from "./errors";
import { AGENT_META, agentConfig } from "./meta";
import { runMock } from "./mocks";

export { AGENT_META, ALLOWED_EFFORTS, ALLOWED_MODELS, MODEL_LABELS, MODEL_PRICES, agentConfig, getAgentOverrides, setAgentOverrides, type AgentMeta, type AgentOverride, type Effort, type ModelId } from "./meta";
/** The marker on a progress note that carries the first reply (see `enableEarlyReply`). Kept in step with claude.ts. */
export const EARLY_PREFIX = "\u0001reply:";
/** Lets the intake show its first sentence while the rest of the brief is still being written. */
export async function enableEarlyReply(on = true): Promise<void> {
  const { setEarlyReply } = await import("./claude");
  setEarlyReply(on);
}
export * from "./errors";
export { MOCKS } from "./mocks";

/** MOCK_AGENTS=true|false forces the mode; `auto` (default) mocks when ANTHROPIC_API_KEY is empty. */
export function isMock(env: Record<string, string | undefined> = process.env): boolean {
  const mode = (env.MOCK_AGENTS ?? "auto").trim().toLowerCase();
  if (mode === "true" || mode === "1" || mode === "yes") return true;
  if (mode === "false" || mode === "0" || mode === "no") return false;
  return !(env.ANTHROPIC_API_KEY ?? "").trim();
}

/**
 * Loads the real-agent code and opens the connection to the API before the first task arrives, so the first trip
 * after a start does not pay for it (imports and a TLS handshake are most of a second on a two-second budget).
 * Costs nothing: no model is called. Safe to call in mock mode (it does nothing then).
 */
export async function prewarm(env: Record<string, string | undefined> = process.env): Promise<boolean> {
  if (isMock(env)) return false;
  await import("./real");
  await keepAlive();
  // One real intake on a canned message (a fraction of a cent): the API compiles a structured-output schema the first
  // time it sees it, which made the first trip after every start or schema change wait four seconds instead of two.
  try {
    await runAgent("intake", { prompt: "A weekend in Lisbon from Boston in May", today: new Date().toISOString().slice(0, 10), memories: [] }, { mock: false, signal: AbortSignal.timeout(12_000) });
  } catch {
    // only a warm-up
  }
  return true;
}

/** One free request to the API host: opens (or keeps open) the connection the agents use. */
export async function keepAlive(): Promise<void> {
  try {
    await fetch("https://api.anthropic.com/", { method: "HEAD", signal: AbortSignal.timeout(5_000) });
  } catch {
    // only a warm-up
  }
}

/** True when re-running the task could succeed (timeouts, rate limits, transient failures). */
export function isRetryable(error: unknown): boolean {
  if (error instanceof AgentError) return error.retryable;
  if (error && typeof error === "object") {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status === 408 || status === 409 || status === 429 || status >= 500;
    if ((error as { name?: unknown }).name === "AbortError") return true;
  }
  return true;
}

/**
 * Runs one agent. Input is validated against AGENT_IO[agent].in and the output against AGENT_IO[agent].out.
 * In real mode the run is bounded by the agent's hard timeout and by `ctx.signal`.
 */
export async function runAgent<A extends AgentId>(agent: A, input: unknown, ctx: AgentRunContext): Promise<AgentRunResult> {
  const io = AGENT_IO[agent];
  const meta = agentConfig(agent);
  if (!io || !meta) throw new AgentConfigError(`unknown agent "${String(agent)}"`);
  const parsed = io.in.safeParse(input);
  if (!parsed.success) throw new AgentInputError(agent, parsed.error.message.slice(0, 600));
  if (ctx.signal?.aborted) throw new AgentAbortedError(agent);

  if (ctx.mock) return runMock(agent, parsed.data, ctx);

  const { runReal } = await import("./real");
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  ctx.signal?.addEventListener("abort", onAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, meta.timeoutMs);
  try {
    return await runReal(agent, parsed.data, { ...ctx, signal: controller.signal });
  } catch (error) {
    const spent = usageOfError(error);
    const wrapped = timedOut ? new AgentTimeoutError(agent, meta.timeoutMs) : ctx.signal?.aborted ? new AgentAbortedError(agent) : null;
    if (wrapped && spent) attachUsage(wrapped, spent);
    throw wrapped ?? error;
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener("abort", onAbort);
  }
}
