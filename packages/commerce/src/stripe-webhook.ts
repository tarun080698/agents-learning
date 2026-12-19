import type { ProviderMode } from "@trip/protocol";
import { liveEnabled, webhookSecrets, type Env } from "./config";
import { CommerceError, type Db } from "./db";
import { onAccountUpdated, onTransferReversed, type StripeAccount } from "./payouts";
import { onPlusCheckoutCompleted, onPlusPaymentFailed, onSubscriptionChanged, type StripeSubscription } from "./plus";
import { verifyStripeSignature } from "./signing";

/*
 * One Stripe webhook endpoint for payouts (Connect) and Studio Plus (Billing). Every delivery is verified against
 * STRIPE_WEBHOOK_SECRET (comma-separated when the platform and Connect endpoints have their own secrets), stored once
 * by event id, and handled once: a retried delivery of a handled event changes nothing. Live events are ignored unless
 * live booking is enabled.
 */

interface StripeEvent { id: string; type: string; livemode?: boolean; account?: string | null; data?: { object?: Record<string, unknown> } }

export interface StripeWebhookResult { eventId: string; type: string; handled: boolean; duplicate: boolean; ignored: string | null }

/** Events older than this that never finished are taken again (a crash mid-way); newer ones may still be running. */
const RETRY_AFTER_MS = 2 * 60_000;

export const STRIPE_EVENTS = [
  "account.updated", "transfer.reversed",
  "checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "invoice.payment_failed",
] as const;

async function dispatch(db: Db, e: StripeEvent, mode: ProviderMode): Promise<boolean> {
  const obj = (e.data?.object ?? {}) as Record<string, unknown>;
  switch (e.type) {
    case "account.updated": return onAccountUpdated(db, obj as unknown as StripeAccount);
    case "transfer.reversed": return onTransferReversed(db, obj as unknown as Parameters<typeof onTransferReversed>[1]);
    case "checkout.session.completed": return onPlusCheckoutCompleted(db, obj as unknown as Parameters<typeof onPlusCheckoutCompleted>[1], mode);
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": return onSubscriptionChanged(db, obj as unknown as StripeSubscription, mode);
    case "invoice.payment_failed": return onPlusPaymentFailed(db, obj as unknown as Parameters<typeof onPlusPaymentFailed>[1]);
    default: return false;
  }
}

/**
 * Handles one delivery. Refusals: no secret configured (503 webhook_off), a missing, stale or wrong signature (400
 * bad_signature), or a body that is not an event (400 bad_payload). A handler that fails is recorded on the event and
 * rethrown, so the route answers 500 and Stripe delivers it again.
 */
export async function handleStripeWebhook(db: Db, a: { rawBody: string; signature: string | null; env?: Env; now?: Date }): Promise<StripeWebhookResult> {
  const env = a.env ?? process.env;
  const now = a.now ?? new Date();
  const secrets = webhookSecrets(env, "STRIPE_WEBHOOK_SECRET");
  if (secrets.length === 0) throw new CommerceError("webhook_off", "Stripe webhooks are not configured.", 503);
  const check = verifyStripeSignature(a.rawBody, a.signature, secrets, now.getTime());
  if (!check.ok) throw new CommerceError("bad_signature", `Signature refused (${check.reason}).`, 400);
  let e: StripeEvent;
  try {
    e = JSON.parse(a.rawBody) as StripeEvent;
  } catch {
    throw new CommerceError("bad_payload", "The body is not JSON.", 400);
  }
  if (!e || typeof e.id !== "string" || typeof e.type !== "string" || e.id.length > 255) throw new CommerceError("bad_payload", "Not a Stripe event.", 400);
  const base = { eventId: e.id, type: e.type };
  if (e.livemode && !liveEnabled(env)) return { ...base, handled: false, duplicate: false, ignored: "live_event" };
  if (!(STRIPE_EVENTS as readonly string[]).includes(e.type)) return { ...base, handled: false, duplicate: false, ignored: "event_type" };

  const [fresh] = await db<{ id: string }[]>`
    insert into stripe_events (id, type, account) values (${e.id}, ${e.type}, ${typeof e.account === "string" ? e.account : null})
    on conflict (id) do nothing returning id`;
  if (!fresh) {
    const [again] = await db<{ id: string }[]>`
      update stripe_events set received_at = now(), error = null
      where id = ${e.id} and processed_at is null and (error is not null or received_at < ${new Date(now.getTime() - RETRY_AFTER_MS)})
      returning id`;
    if (!again) return { ...base, handled: false, duplicate: true, ignored: null };
  }
  try {
    const handled = await dispatch(db, e, e.livemode ? "live" : "sandbox");
    await db`update stripe_events set processed_at = now(), error = null where id = ${e.id}`;
    return { ...base, handled, duplicate: false, ignored: null };
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 300) : "error";
    await db`update stripe_events set error = ${message} where id = ${e.id}`;
    throw err;
  }
}
