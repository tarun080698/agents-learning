import { ToolError } from "./errors";

export const TOOL_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 300;

export interface RequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Total attempts (default 2 = one retry). */
  attempts?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Strips anything that looks like a credential from text that may end up in an error message. */
export function scrub(text: string): string {
  return text.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted]").replace(/([?&](?:key|api_key|apikey|token)=)[^&\s"]+/gi, "$1[redacted]");
}

/** fetch with an 8 s timeout, one retry on transient failures, and typed errors. Returns the Response (status already checked). */
export async function request(tool: string, url: string, opts: RequestOptions = {}): Promise<Response> {
  const attempts = Math.max(1, opts.attempts ?? 2);
  const timeoutMs = opts.timeoutMs ?? TOOL_TIMEOUT_MS;
  let lastError: ToolError | null = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (opts.signal?.aborted) throw new ToolError(tool, "aborted", "aborted", { retryable: true });
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout.signal]) : timeout.signal;
    try {
      const response = await fetch(url, {
        method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
        headers: { ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }), ...opts.headers },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal,
      });
      if (response.ok) return response;
      const text = scrub((await response.text().catch(() => "")).slice(0, 300));
      const retryable = response.status === 429 || response.status >= 500;
      lastError = new ToolError(tool, "http", `HTTP ${response.status}${text ? `: ${text}` : ""}`, { status: response.status, retryable });
      if (!retryable) throw lastError;
    } catch (error) {
      if (error instanceof ToolError) {
        if (!error.retryable) throw error;
        lastError = error;
      } else if (opts.signal?.aborted) {
        throw new ToolError(tool, "aborted", "aborted", { retryable: true, cause: error });
      } else if (timeout.signal.aborted) {
        lastError = new ToolError(tool, "timeout", `no response within ${timeoutMs} ms`, { cause: error });
      } else {
        lastError = new ToolError(tool, "network", scrub(error instanceof Error ? error.message : String(error)), { cause: error });
      }
    } finally {
      clearTimeout(timer);
    }
    if (attempt < attempts) await sleep(RETRY_DELAY_MS);
  }
  throw lastError ?? new ToolError(tool, "network", "request failed");
}

export async function requestJson<T = unknown>(tool: string, url: string, opts: RequestOptions = {}): Promise<T> {
  const response = await request(tool, url, opts);
  try {
    return (await response.json()) as T;
  } catch (error) {
    throw new ToolError(tool, "parse", "response was not valid JSON", { cause: error });
  }
}
