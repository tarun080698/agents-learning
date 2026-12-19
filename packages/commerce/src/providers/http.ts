import { ProviderError, type Fetch } from "./types";

/** A JSON (or form) call to a provider with a timeout. Errors become ProviderErrors with the provider's own short message. */
export async function callJson<T>(f: Fetch, provider: string, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs = 20_000, ...rest } = init;
  let res: Response;
  try {
    res = await f(url, { ...rest, signal: rest.signal ?? AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new ProviderError("unavailable", `${provider} did not answer${timeout ? " in time" : ""}.`, true);
  }
  const text = await res.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    const msg = errorMessage(body);
    const code = res.status === 402 ? "declined" : res.status === 409 || res.status === 410 ? "expired" : res.status >= 500 || res.status === 429 ? "unavailable" : res.status === 404 ? "unavailable" : "bad_request";
    throw new ProviderError(code, `${provider}: ${msg ?? `request failed (${res.status})`}`.slice(0, 300), res.status >= 500 || res.status === 429);
  }
  return body as T;
}

/** The short message a provider puts in its error body (Stripe, Duffel and LiteAPI shapes). */
function errorMessage(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const e = b.error;
  if (e && typeof e === "object") {
    const m = (e as Record<string, unknown>).message ?? (e as Record<string, unknown>).description;
    if (typeof m === "string") return m;
  }
  if (typeof e === "string") return e;
  if (Array.isArray(b.errors) && b.errors[0] && typeof b.errors[0] === "object") {
    const m = (b.errors[0] as Record<string, unknown>).message ?? (b.errors[0] as Record<string, unknown>).title;
    if (typeof m === "string") return m;
  }
  if (typeof b.message === "string") return b.message;
  return null;
}
