"use client";

import {
  CommerceConfig, KooleeOffer, OrderView, PriceComparison, TripLinks, WalletView,
  type CheckoutRequest, type Money, type PayRequest,
} from "@trip/protocol";
import { useEffect, useState } from "react";
import { z } from "zod";
import { readRefusal } from "@/lib/apiError";
import type { Result } from "./api";

/**
 * Typed calls to the commerce API (docs/commerce-api.md). Like the social calls, every call resolves: a refusal comes
 * back as `{ ok: false, error, code }` with the server's own sentence and machine code.
 */

const FAILED = "That did not go through. Nothing was charged. Try again.";

function read<T>(schema: z.ZodType<T> | null, raw: unknown, url: string): T {
  if (!schema) return raw as T;
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  if (process.env.NODE_ENV !== "production") console.warn(`[commerce] ${url} does not match its contract`, parsed.error.issues.slice(0, 3));
  return raw as T;
}

export async function call<T>(url: string, init: RequestInit & { json?: unknown } = {}, schema: z.ZodType<T> | null = null, fallback = FAILED): Promise<Result<T>> {
  const { json, ...rest } = init;
  try {
    const res = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...rest,
      headers: json !== undefined ? { "content-type": "application/json", ...(rest.headers ?? {}) } : rest.headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok || (body && typeof body === "object" && (body as { ok?: unknown }).ok === false)) {
      const r = readRefusal(res.status, body, res.headers.get("retry-after"), res.status === 404 ? "That is not here any more." : fallback);
      return { ok: false, status: res.status, error: r.message, code: r.code };
    }
    return { ok: true, data: read(schema, body, url) };
  } catch {
    return { ok: false, status: 0, error: "You seem to be offline. Nothing was charged. Try again in a moment.", code: "offline" };
  }
}

const enc = encodeURIComponent;

export const fetchCommerceConfig = () => call(`/api/commerce/config`, {}, CommerceConfig);

let configOnce: Promise<CommerceConfig | null> | null = null;
/** The mode and partner flags, fetched once per page load (they only change with a deploy). */
export function loadCommerceConfig(): Promise<CommerceConfig | null> {
  if (!configOnce) configOnce = fetchCommerceConfig().then((r) => { if (r.ok) return r.data; configOnce = null; return null; });
  return configOnce;
}
export function useCommerceConfig(): CommerceConfig | null {
  const [c, setC] = useState<CommerceConfig | null>(null);
  useEffect(() => { let live = true; void loadCommerceConfig().then((x) => { if (live) setC(x); }); return () => { live = false; }; }, []);
  return c;
}
export const fetchTripLinks = (tripId: string) => call(`/api/commerce/trips/${enc(tripId)}/links`, {}, TripLinks, "Booking links did not load.");
export const fetchShareLinks = (token: string) => call(`/api/commerce/share/${enc(token)}/links`, {}, TripLinks, "Booking links did not load.");
export const fetchComparison = (tripId: string) => call(`/api/commerce/trips/${enc(tripId)}/compare`, {}, PriceComparison);
export const fetchKoolee = (tripId: string, bags?: number) => call(`/api/commerce/trips/${enc(tripId)}/koolee${bags ? `?bags=${bags}` : ""}`, {}, KooleeOffer);

const Orders = z.object({ orders: z.array(OrderView) });
export const fetchOrders = (tripId: string) => call(`/api/commerce/trips/${enc(tripId)}/checkout`, {}, Orders, "Your bookings did not load.");
export const quoteCheckout = (tripId: string, req: CheckoutRequest) => call(`/api/commerce/trips/${enc(tripId)}/checkout`, { method: "POST", json: req }, OrderView, "Prices did not load. Nothing was charged. Try again.");
export const fetchOrder = (orderId: string) => call(`/api/commerce/orders/${enc(orderId)}`, {}, OrderView);
export const holdOrder = (orderId: string) => call(`/api/commerce/orders/${enc(orderId)}/hold`, { method: "POST" }, OrderView, "The prices could not be held. Nothing was charged. Try again.");
export const payOrder = (orderId: string, req: PayRequest) => call(`/api/commerce/orders/${enc(orderId)}/pay`, { method: "POST", json: req }, OrderView);
export const cancelOrder = (orderId: string) => call(`/api/commerce/orders/${enc(orderId)}/cancel`, { method: "POST" }, OrderView, "That did not cancel. Try again.");

export const fetchWallet = (cursor: string | null) => call(`/api/commerce/wallet${cursor ? `?cursor=${enc(cursor)}` : ""}`, {}, WalletView, "Your wallet did not load.");

/** A random key per click, so a double submit gets the same order back. */
export function idempotencyKey(): string {
  try { return crypto.randomUUID(); } catch { return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; }
}

/* ------------------------------------------------------------------ money */

const decimalsCache = new Map<string, number>();
function decimalsOf(currency: string): number {
  const hit = decimalsCache.get(currency);
  if (hit != null) return hit;
  let d = 2;
  try { d = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* unknown code */ }
  decimalsCache.set(currency, d);
  return d;
}

/**
 * Integer minor units to text, with the currency's own decimals (JPY has none). Whole amounts drop ".00" unless
 * `exact` is set, so totals read cleanly and receipts stay precise.
 */
export function money(m: Money | null | undefined, opts: { exact?: boolean; signed?: boolean } = {}): string {
  if (!m) return "—";
  const d = decimalsOf(m.currency);
  const value = m.minor / 10 ** d;
  const whole = Number.isInteger(value);
  let text: string;
  try {
    text = new Intl.NumberFormat("en-US", {
      style: "currency", currency: m.currency,
      minimumFractionDigits: whole && !opts.exact ? 0 : d, maximumFractionDigits: d,
    }).format(Math.abs(value));
  } catch {
    text = `${Math.abs(value).toFixed(d)} ${m.currency}`;
  }
  if (value < 0) return `−${text}`;
  return opts.signed && value > 0 ? `+${text}` : text;
}

export const isZero = (m: Money | null | undefined) => !m || m.minor === 0;
