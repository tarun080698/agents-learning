import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * Webhook signatures. Both Stripe and Koolee sign `${timestamp}.${raw body}` with HMAC-SHA256: signing the timestamp
 * too is what makes the five-minute window mean anything (otherwise an old body could be replayed with a new time).
 * Comparisons are constant-time; nothing here ever logs a secret or a signature.
 */

export const hmacHex = (secret: string, payload: string): string => createHmac("sha256", secret).update(payload, "utf8").digest("hex");

/** Constant-time string comparison (false for different lengths). */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

export type SignatureCheck = { ok: true; timestamp: number } | { ok: false; reason: "missing" | "malformed" | "stale" | "mismatch" };

const fresh = (ts: number, nowMs: number, toleranceSec: number): boolean => Math.abs(nowMs / 1000 - ts) <= toleranceSec;

/** Stripe's `Stripe-Signature: t=<unix>,v1=<hex>[,v1=...]`, against one or more endpoint secrets. */
export function verifyStripeSignature(rawBody: string, header: string | null, secrets: readonly string[], nowMs = Date.now(), toleranceSec = 300): SignatureCheck {
  if (!header) return { ok: false, reason: "missing" };
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t" && /^\d{1,12}$/.test(v)) t = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/i.test(v)) v1.push(v.toLowerCase());
  }
  if (t == null || v1.length === 0) return { ok: false, reason: "malformed" };
  if (!fresh(t, nowMs, toleranceSec)) return { ok: false, reason: "stale" };
  for (const secret of secrets) {
    const expected = hmacHex(secret, `${t}.${rawBody}`);
    if (v1.some((sig) => safeEqual(sig, expected))) return { ok: true, timestamp: t };
  }
  return { ok: false, reason: "mismatch" };
}

/** A Stripe-Signature header for a body (tests and dev tools only). */
export const stripeSignatureHeader = (rawBody: string, secret: string, timestampSec = Math.floor(Date.now() / 1000)): string =>
  `t=${timestampSec},v1=${hmacHex(secret, `${timestampSec}.${rawBody}`)}`;

/** Koolee: `<signature header>: sha256=<hex>` (or bare hex) and `<timestamp header>: <unix seconds>`. */
export function verifyKooleeSignature(rawBody: string, signature: string | null, timestamp: string | null, secrets: readonly string[], nowMs = Date.now(), toleranceSec = 300): SignatureCheck {
  if (!signature || !timestamp) return { ok: false, reason: "missing" };
  const sig = signature.trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sig) || !/^\d{1,12}$/.test(timestamp.trim())) return { ok: false, reason: "malformed" };
  const t = Number(timestamp.trim());
  if (!fresh(t, nowMs, toleranceSec)) return { ok: false, reason: "stale" };
  for (const secret of secrets) if (safeEqual(sig, hmacHex(secret, `${t}.${rawBody}`))) return { ok: true, timestamp: t };
  return { ok: false, reason: "mismatch" };
}

/** Signs a Koolee webhook body (tests and the dev simulator). */
export function signKoolee(rawBody: string, secret: string, timestampSec = Math.floor(Date.now() / 1000)): { signature: string; timestamp: string } {
  return { signature: `sha256=${hmacHex(secret, `${timestampSec}.${rawBody}`)}`, timestamp: String(timestampSec) };
}
