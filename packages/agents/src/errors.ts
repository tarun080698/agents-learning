export interface AgentUsage { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; searches: number; apiCalls: number; usd: number }

/** Typed failures raised by agents. `retryable` tells the worker whether re-running the task can help. */
export class AgentError extends Error {
  readonly retryable: boolean;
  readonly code: string;
  /** What the run had spent when it failed (set in real mode), so failed work is still accounted for. */
  usage?: AgentUsage;
  constructor(code: string, message: string, retryable: boolean, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AgentError";
    this.code = code;
    this.retryable = retryable;
  }
}

/** The model declined the request (stop_reason "refusal"). Re-running the same input will not help. */
export class AgentRefusalError extends AgentError {
  readonly category: string | null;
  constructor(agent: string, category: string | null) {
    super("refusal", `${agent}: the model declined this request${category ? ` (${category})` : ""}`, false);
    this.name = "AgentRefusalError";
    this.category = category;
  }
}

/** The agent ran past its hard timeout. */
export class AgentTimeoutError extends AgentError {
  constructor(agent: string, ms: number) {
    super("timeout", `${agent}: timed out after ${ms} ms`, true);
    this.name = "AgentTimeoutError";
  }
}

/** The caller aborted the run (shutdown or cancellation). */
export class AgentAbortedError extends AgentError {
  constructor(agent: string) {
    super("aborted", `${agent}: aborted`, true);
    this.name = "AgentAbortedError";
  }
}

/** Output still failed schema validation after the repair turn. */
export class AgentOutputError extends AgentError {
  constructor(agent: string, detail: string) {
    super("invalid_output", `${agent}: output failed validation: ${detail}`, true);
    this.name = "AgentOutputError";
  }
}

/** The task input did not match AGENT_IO[agent].in. Retrying cannot fix it. */
export class AgentInputError extends AgentError {
  constructor(agent: string, detail: string) {
    super("invalid_input", `${agent}: input failed validation: ${detail}`, false);
    this.name = "AgentInputError";
  }
}

/** Configuration problem (missing key, unknown agent). */
export class AgentConfigError extends AgentError {
  constructor(message: string) {
    super("config", message, false);
    this.name = "AgentConfigError";
  }
}

/** Usage a failed run had accumulated, when the error carries it. */
export function usageOfError(error: unknown): AgentUsage | null {
  if (!error || typeof error !== "object") return null;
  const u = (error as { usage?: unknown }).usage;
  if (!u || typeof u !== "object") return null;
  const n = (k: string): number => { const v = (u as Record<string, unknown>)[k]; return typeof v === "number" && Number.isFinite(v) ? v : 0; };
  const model = (u as { model?: unknown }).model;
  return { model: typeof model === "string" ? model : "unknown", inputTokens: n("inputTokens"), outputTokens: n("outputTokens"), cacheReadTokens: n("cacheReadTokens"), searches: n("searches"), apiCalls: n("apiCalls"), usd: n("usd") };
}

export function attachUsage(error: unknown, usage: AgentUsage): void {
  if (error && typeof error === "object" && !(error as { usage?: unknown }).usage) {
    try {
      (error as { usage?: AgentUsage }).usage = usage;
    } catch {
      // frozen error objects keep no usage
    }
  }
}
