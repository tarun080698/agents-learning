import { waitText } from "./limits";

export interface ApiRefusal {
  message: string;
  /** "rate_limited", "cost_cap", or null for an ordinary failure. */
  code: string | null;
  retryAfterSec: number | null;
  level: "soft" | "hard" | null;
}

/** Turns a failed API response into something to say: the server's own words when it sent some, and always when to retry on a 429. */
export function readRefusal(status: number, body: unknown, retryAfterHeader: string | null, fallback: string): ApiRefusal {
  const b = (body && typeof body === "object" ? body : {}) as { error?: unknown; code?: unknown; retryAfterSec?: unknown; level?: unknown };
  const fromBody = typeof b.retryAfterSec === "number" && Number.isFinite(b.retryAfterSec) ? b.retryAfterSec : null;
  const fromHeader = retryAfterHeader != null && /^\d+$/.test(retryAfterHeader.trim()) ? Number(retryAfterHeader) : null;
  const retryAfterSec = status === 429 ? (fromBody ?? fromHeader ?? 60) : null;
  const code = typeof b.code === "string" ? b.code : status === 429 ? "rate_limited" : null;
  let message = typeof b.error === "string" && b.error.trim() ? b.error : fallback;
  if (status === 429 && typeof b.error !== "string") message = `Too many requests just now. Try again in ${waitText(retryAfterSec ?? 60)}.`;
  return { message, code, retryAfterSec, level: b.level === "soft" || b.level === "hard" ? b.level : null };
}
