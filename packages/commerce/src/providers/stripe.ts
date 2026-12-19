import type { ProviderMode } from "@trip/protocol";
import { callJson } from "./http";
import type { Fetch, PaymentIntentInfo, PaymentProvider } from "./types";

/*
 * Payments through Stripe's REST API (form-encoded, Bearer secret key). One PaymentIntent per order, created for the
 * held total with manual capture: the browser confirms it with Stripe.js, we book each item, then capture only what
 * was confirmed (the rest of the authorization is released). A refund after capture goes through /v1/refunds.
 * Sandbox needs an sk_test_ key; an sk_live_ key is refused unless live booking is enabled (see providerKey).
 */

const BASE = "https://api.stripe.com/v1";

interface Intent { id: string; status: string; client_secret?: string | null; amount?: number; amount_capturable?: number; amount_received?: number; last_payment_error?: { message?: string } | null }

export function stripePayments(o: { key: string; mode: Exclude<ProviderMode, "mock">; fetch?: Fetch }): PaymentProvider {
  const f = o.fetch ?? fetch;
  const post = <T>(path: string, params: Record<string, string>, idem?: string): Promise<T> =>
    callJson<T>(f, "Stripe", `${BASE}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${o.key}`, "content-type": "application/x-www-form-urlencoded", ...(idem ? { "Idempotency-Key": idem } : {}) },
      body: new URLSearchParams(params).toString(),
    });
  const get = <T>(path: string): Promise<T> => callJson<T>(f, "Stripe", `${BASE}${path}`, { headers: { Authorization: `Bearer ${o.key}` } });

  return {
    name: "stripe",
    mode: o.mode,
    async create({ orderId, amountMinor, currency }): Promise<PaymentIntentInfo> {
      const pi = await post<Intent>("/payment_intents", {
        amount: String(amountMinor),
        currency: currency.toLowerCase(),
        capture_method: "manual",
        "automatic_payment_methods[enabled]": "true",
        "automatic_payment_methods[allow_redirects]": "never",
        description: "Trip Studio booking",
        "metadata[order_id]": orderId,
      }, `order:${orderId}:pi:${amountMinor}`);
      return { ref: pi.id, status: pi.status, clientSecret: pi.client_secret ?? null };
    },
    async authorize({ ref, testCard }) {
      let pi = await get<Intent>(`/payment_intents/${encodeURIComponent(ref)}`);
      // Sandbox only (checked by the caller): confirm on the server with Stripe's test card, no browser step.
      if (testCard && o.mode === "sandbox" && (pi.status === "requires_payment_method" || pi.status === "requires_confirmation")) {
        pi = await post<Intent>(`/payment_intents/${encodeURIComponent(ref)}/confirm`, { payment_method: "pm_card_visa" });
      }
      const authorized = pi.status === "requires_capture" || pi.status === "succeeded";
      return { authorized, status: pi.status, reason: authorized ? null : pi.last_payment_error?.message ?? "The payment has not been completed." };
    },
    async capture({ ref, amountMinor, orderId }) {
      const pi = await post<Intent>(`/payment_intents/${encodeURIComponent(ref)}/capture`, { amount_to_capture: String(amountMinor) }, `order:${orderId}:capture`);
      return { capturedMinor: pi.amount_received ?? amountMinor };
    },
    async release({ ref }) {
      await post<Intent>(`/payment_intents/${encodeURIComponent(ref)}/cancel`, {});
    },
    async refund({ ref, amountMinor, key }) {
      const r = await post<{ id: string; amount?: number; status?: string }>("/refunds", { payment_intent: ref, amount: String(amountMinor) }, key);
      return { refundedMinor: r.amount ?? amountMinor };
    },
  };
}

/** A bare Stripe REST client (form-encoded POST, GET) for Connect and Billing. The key is checked by the caller. */
export interface StripeApi {
  post<T>(path: string, params: Record<string, string>, idempotencyKey?: string): Promise<T>;
  get<T>(path: string): Promise<T>;
}

export function stripeApi(o: { key: string; fetch?: Fetch }): StripeApi {
  const f = o.fetch ?? fetch;
  return {
    post: <T>(path: string, params: Record<string, string>, idem?: string) =>
      callJson<T>(f, "Stripe", `${BASE}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${o.key}`, "content-type": "application/x-www-form-urlencoded", ...(idem ? { "Idempotency-Key": idem } : {}) },
        body: new URLSearchParams(params).toString(),
      }),
    get: <T>(path: string) => callJson<T>(f, "Stripe", `${BASE}${path}`, { headers: { Authorization: `Bearer ${o.key}` } }),
  };
}
