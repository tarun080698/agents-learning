export type ToolErrorCode = "config" | "timeout" | "network" | "http" | "parse" | "invalid_input" | "unsupported" | "aborted";

/** Typed failure from a tool. `retryable` is true for transient conditions (timeouts, 429, 5xx, network). */
export class ToolError extends Error {
  readonly tool: string;
  readonly code: ToolErrorCode;
  readonly status: number | null;
  readonly retryable: boolean;
  constructor(tool: string, code: ToolErrorCode, message: string, opts: { status?: number | null; retryable?: boolean; cause?: unknown } = {}) {
    super(`${tool}: ${message}`, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = "ToolError";
    this.tool = tool;
    this.code = code;
    this.status = opts.status ?? null;
    this.retryable = opts.retryable ?? (code === "timeout" || code === "network");
  }
}
