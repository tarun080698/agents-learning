/** Typed failures raised by agents. `retryable` tells the worker whether re-running the task can help. */
export class AgentError extends Error {
  readonly retryable: boolean;
  readonly code: string;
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
