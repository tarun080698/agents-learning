import type { Entitlements, PlusCheckout, PlusStatus, ProviderMode } from "@trip/protocol";
import type postgres from "postgres";
import { modeFor, PLUS, plusEnforced, providerKey, type Env } from "./config";
import { CommerceError, iso, isUuid, shortId, type Db, type Sql } from "./db";
import { notify } from "./notify";
import { stripeApi, type Fetch } from "./providers";

/*
 * Studio Plus (about $39 a year): a mock subscription, or Stripe Billing in test mode. Entitlements are read from the
 * subscription in force. With PLUS_ENFORCE off (the default) everyone gets Plus entitlements, so nothing is limited.
 */

const IN_FORCE = ["active", "trialing", "past_due"] as const;
type SubStatus = NonNullable<PlusStatus["subscription"]>["status"];

interface SubRow {
  id: string; user_id: string | null; provider: "mock" | "stripe"; mode: ProviderMode; status: SubStatus; price_minor: string; currency: string;
  interval: "month" | "year"; current_period_end: Date | null; cancel_at_period_end: boolean; customer_ref: string | null; subscription_ref: string | null;
  checkout_ref: string | null; created_at: Date; updated_at: Date;
}

export interface PlusDeps { db: Db; env?: Env; fetch?: Fetch; now?: () => Date }
const envOf = (d: { env?: Env }): Env => d.env ?? process.env;
const nowOf = (d: { now?: () => Date }): Date => (d.now ?? (() => new Date()))();

async function inForce(db: Sql, userId: string, now: Date): Promise<SubRow | null> {
  if (!isUuid(userId)) return null;
  const [r] = await db<SubRow[]>`
    select * from subscriptions where user_id = ${userId} and status in ${db([...IN_FORCE])} and (current_period_end is null or current_period_end > ${now})
    order by created_at desc limit 1`;
  return r ?? null;
}

/** What a traveler may use. Free: one watched trip, groups of 4, no offline dossier. Plus (or enforcement off): all of it. */
export async function entitlementsFor(db: Sql, userId: string, o: { env?: Env; now?: Date } = {}): Promise<Entitlements> {
  const enforced = plusEnforced(o.env ?? process.env);
  const subscribed = (await inForce(db, userId, o.now ?? new Date())) != null;
  const plus = subscribed || !enforced;
  const tier = plus ? PLUS.plus : PLUS.free;
  return { plus, subscribed, enforced, priceWatchLimit: tier.priceWatchLimit, groupMax: tier.groupMax, offlineDossier: tier.offlineDossier };
}

/** The most travelers (organizer included) a trip's organizer may have on a group trip. For @trip/social's joinGroup. */
export async function groupMaxFor(db: Sql, organizerId: string, o: { env?: Env; now?: Date } = {}): Promise<number> {
  return (await entitlementsFor(db, organizerId, o)).groupMax;
}

/** SQL condition for sweeps over many trips: the trip's owner (alias `t`) has Studio Plus in force. */
export const ownerHasPlus = (db: Sql, now: Date): postgres.PendingQuery<postgres.Row[]> =>
  db`exists (select 1 from subscriptions s where s.user_id = t.owner_id and s.status in ${db([...IN_FORCE])} and (s.current_period_end is null or s.current_period_end > ${now}))`;

function effective(r: SubRow, now: Date): SubStatus {
  if ((IN_FORCE as readonly string[]).includes(r.status) && r.current_period_end && r.current_period_end.getTime() <= now.getTime()) return r.cancel_at_period_end ? "canceled" : "expired";
  return r.status;
}

export async function plusStatus(deps: PlusDeps, userId: string): Promise<PlusStatus> {
  const { db } = deps;
  const env = envOf(deps);
  const now = nowOf(deps);
  const mode = modeFor("stripe", env);
  const [latest] = isUuid(userId) ? await db<SubRow[]>`select * from subscriptions where user_id = ${userId} and status <> 'pending' order by created_at desc limit 1` : [];
  return {
    entitlements: await entitlementsFor(db, userId, { env, now }),
    subscription: latest ? {
      status: effective(latest, now), provider: latest.provider, mode: latest.mode,
      currentPeriodEnd: latest.current_period_end ? iso(latest.current_period_end) : null, cancelAtPeriodEnd: latest.cancel_at_period_end,
    } : null,
    price: { minor: PLUS.priceMinor, currency: PLUS.currency }, interval: PLUS.interval, mode, demo: mode !== "live", features: [...PLUS.features],
  };
}

const addInterval = (from: Date, interval: "month" | "year"): Date => {
  const d = new Date(from);
  if (interval === "year") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
};

const WELCOME = "Welcome to Studio Plus: every upcoming trip is watched for price drops, group trips take up to 12 travelers, and your dossier works offline.";

/**
 * Starts Studio Plus. Mock: active at once. Stripe (test mode): a Checkout Session for the yearly price; the traveler
 * pays on Stripe's page and the webhook (checkout.session.completed) makes it active.
 */
export async function startPlusCheckout(deps: PlusDeps, a: { userId: string; email?: string | null; successUrl: string; cancelUrl: string }): Promise<PlusCheckout> {
  const { db } = deps;
  const env = envOf(deps);
  const now = nowOf(deps);
  if (!isUuid(a.userId)) throw new CommerceError("not_found", "Sign in to continue.", 404);
  if (await inForce(db, a.userId, now)) throw new CommerceError("already_plus", "You already have Studio Plus.", 409);
  const mode = modeFor("stripe", env);

  if (mode === "mock") {
    await db`
      insert into subscriptions (user_id, provider, mode, status, price_minor, currency, interval, current_period_end, subscription_ref)
      values (${a.userId}, 'mock', 'mock', 'active', ${PLUS.priceMinor}, ${PLUS.currency}, ${PLUS.interval}, ${addInterval(now, PLUS.interval)}, ${`sub_mock_${shortId(10)}`})
      on conflict do nothing`;
    await notify(db, { userId: a.userId, kind: "plus", text: `${WELCOME} (Test mode: nothing was charged.)`, href: "/plus", data: { status: "active", mode } });
    return { status: "active", url: null, plus: await plusStatus(deps, a.userId) };
  }

  const api = stripeApi({ key: providerKey("stripe", mode, env), fetch: deps.fetch });
  const [row] = await db<{ id: string }[]>`
    insert into subscriptions (user_id, provider, mode, status, price_minor, currency, interval)
    values (${a.userId}, 'stripe', ${mode}, 'pending', ${PLUS.priceMinor}, ${PLUS.currency}, ${PLUS.interval}) returning id`;
  const price: Record<string, string> = env.STRIPE_PLUS_PRICE_ID?.trim()
    ? { "line_items[0][price]": env.STRIPE_PLUS_PRICE_ID.trim() }
    : {
      "line_items[0][price_data][currency]": PLUS.currency.toLowerCase(),
      "line_items[0][price_data][unit_amount]": String(PLUS.priceMinor),
      "line_items[0][price_data][recurring][interval]": PLUS.interval,
      "line_items[0][price_data][product_data][name]": PLUS.name,
    };
  const session = await api.post<{ id: string; url: string | null }>("/checkout/sessions", {
    mode: "subscription",
    "line_items[0][quantity]": "1",
    ...price,
    success_url: a.successUrl,
    cancel_url: a.cancelUrl,
    client_reference_id: a.userId,
    "metadata[purpose]": "plus",
    "metadata[user_id]": a.userId,
    "subscription_data[metadata][purpose]": "plus",
    "subscription_data[metadata][user_id]": a.userId,
    ...(a.email ? { customer_email: a.email } : {}),
  }, `plus:${row!.id}`);
  await db`update subscriptions set checkout_ref = ${session.id}, updated_at = now() where id = ${row!.id}`;
  return { status: "pending", url: session.url, plus: await plusStatus(deps, a.userId) };
}

/** Cancels at the end of the period: Plus stays until then, and nothing is refunded for the rest of it. */
export async function cancelPlus(deps: PlusDeps, a: { userId: string }): Promise<PlusStatus> {
  const { db } = deps;
  const env = envOf(deps);
  const sub = await inForce(db, a.userId, nowOf(deps));
  if (!sub) throw new CommerceError("not_subscribed", "You don't have Studio Plus.", 404);
  if (sub.cancel_at_period_end) return plusStatus(deps, a.userId);
  if (sub.provider === "stripe") {
    if (!sub.subscription_ref) throw new CommerceError("not_ready", "Your subscription is still being set up. Try again in a minute.", 409);
    const api = stripeApi({ key: providerKey("stripe", sub.mode, env), fetch: deps.fetch });
    // Keyed to the row's last change, so a double click is one request but cancelling again after a resume is a new one.
    const s = await api.post<StripeSubscription>(`/subscriptions/${encodeURIComponent(sub.subscription_ref)}`, { cancel_at_period_end: "true" }, `plus_cancel:${sub.id}:${sub.updated_at.getTime()}`);
    await applySubscription(db, s, sub.mode);
  } else {
    await db`update subscriptions set cancel_at_period_end = true, canceled_at = now(), updated_at = now() where id = ${sub.id}`;
  }
  const until = sub.current_period_end ? new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(sub.current_period_end) : "the end of the period";
  await notify(db, { userId: a.userId, kind: "plus", text: `Studio Plus is cancelled. You keep it until ${until}.`, href: "/plus", data: { status: "canceled" } });
  return plusStatus(deps, a.userId);
}

/** Takes back a cancellation while Plus is still in force: it renews at the end of the period again. */
export async function resumePlus(deps: PlusDeps, a: { userId: string }): Promise<PlusStatus> {
  const { db } = deps;
  const env = envOf(deps);
  const sub = await inForce(db, a.userId, nowOf(deps));
  if (!sub) throw new CommerceError("not_subscribed", "You don't have Studio Plus.", 404);
  if (!sub.cancel_at_period_end) return plusStatus(deps, a.userId);
  if (sub.provider === "stripe") {
    if (!sub.subscription_ref) throw new CommerceError("not_ready", "Your subscription is still being set up. Try again in a minute.", 409);
    const api = stripeApi({ key: providerKey("stripe", sub.mode, env), fetch: deps.fetch });
    const s = await api.post<StripeSubscription>(`/subscriptions/${encodeURIComponent(sub.subscription_ref)}`, { cancel_at_period_end: "false" }, `plus_resume:${sub.id}:${sub.updated_at.getTime()}`);
    await applySubscription(db, s, sub.mode);
  } else {
    await db`update subscriptions set cancel_at_period_end = false, canceled_at = null, updated_at = now() where id = ${sub.id}`;
  }
  const on = sub.current_period_end ? new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(sub.current_period_end) : "the end of the period";
  await notify(db, { userId: a.userId, kind: "plus", text: `Studio Plus is back on. It renews on ${on}.`, href: "/plus", data: { status: "active" } });
  return plusStatus(deps, a.userId);
}

/**
 * Stripe's billing page, to update the card after a failed payment or read invoices. Only for a Stripe subscription;
 * a mock one has no card, so there is no page (`url: null`).
 */
export async function plusBillingPortal(deps: PlusDeps, a: { userId: string; returnUrl: string }): Promise<{ url: string | null }> {
  const { db } = deps;
  const env = envOf(deps);
  if (!isUuid(a.userId)) throw new CommerceError("not_subscribed", "You don't have Studio Plus.", 404);
  const [sub] = await db<SubRow[]>`select * from subscriptions where user_id = ${a.userId} and status <> 'pending' order by created_at desc limit 1`;
  if (!sub) throw new CommerceError("not_subscribed", "You don't have Studio Plus.", 404);
  if (sub.provider !== "stripe") return { url: null };
  if (!sub.customer_ref) throw new CommerceError("not_ready", "Your subscription is still being set up. Try again in a minute.", 409);
  const api = stripeApi({ key: providerKey("stripe", sub.mode, env), fetch: deps.fetch });
  const session = await api.post<{ url: string }>("/billing_portal/sessions", { customer: sub.customer_ref, return_url: a.returnUrl });
  return { url: session.url };
}

/* ------------------------------------------------------------------ */
/* Stripe Billing webhooks                                              */
/* ------------------------------------------------------------------ */

export interface StripeSubscription {
  id: string; status: string; cancel_at_period_end?: boolean; current_period_end?: number | null; customer?: string | null;
  items?: { data?: { current_period_end?: number | null }[] }; metadata?: Record<string, string>;
}

const STATUS: Record<string, SubStatus> = {
  active: "active", trialing: "trialing", past_due: "past_due", unpaid: "past_due", canceled: "canceled",
  incomplete: "incomplete", incomplete_expired: "expired", paused: "past_due",
};

async function applySubscription(db: Sql, s: StripeSubscription, mode: ProviderMode): Promise<{ userId: string | null; status: SubStatus } | null> {
  const status = STATUS[s.status] ?? "incomplete";
  const endSec = s.current_period_end ?? s.items?.data?.[0]?.current_period_end ?? null;
  const end = endSec ? new Date(endSec * 1000) : null;
  const [u] = await db<{ user_id: string | null }[]>`
    update subscriptions set status = ${status}, current_period_end = coalesce(${end}, current_period_end), cancel_at_period_end = ${s.cancel_at_period_end ?? false},
      customer_ref = coalesce(${s.customer ?? null}, customer_ref), canceled_at = case when ${status}::text = 'canceled' then coalesce(canceled_at, now()) else canceled_at end, updated_at = now()
    where subscription_ref = ${s.id} returning user_id`;
  if (u) return { userId: u.user_id, status };
  const userId = s.metadata?.user_id;
  if (s.metadata?.purpose !== "plus" || !isUuid(userId)) return null;
  await db`
    insert into subscriptions (user_id, provider, mode, status, price_minor, currency, interval, current_period_end, cancel_at_period_end, customer_ref, subscription_ref)
    values (${userId}, 'stripe', ${mode}, ${status}, ${PLUS.priceMinor}, ${PLUS.currency}, ${PLUS.interval}, ${end}, ${s.cancel_at_period_end ?? false}, ${s.customer ?? null}, ${s.id})
    on conflict do nothing`;
  return { userId, status };
}

/** checkout.session.completed for a Plus checkout: the subscription is in force. */
export async function onPlusCheckoutCompleted(db: Sql, session: { id: string; mode?: string; subscription?: string | null; customer?: string | null; client_reference_id?: string | null; metadata?: Record<string, string> }, mode: ProviderMode): Promise<boolean> {
  if (session.mode !== "subscription" || session.metadata?.purpose !== "plus") return false;
  const [u] = await db<{ user_id: string | null }[]>`
    update subscriptions set status = 'active', subscription_ref = coalesce(${session.subscription ?? null}, subscription_ref), customer_ref = coalesce(${session.customer ?? null}, customer_ref), updated_at = now()
    where checkout_ref = ${session.id} and status = 'pending' returning user_id`;
  let userId = u?.user_id ?? null;
  if (!u) {
    const meta = session.metadata?.user_id ?? session.client_reference_id ?? null;
    const [exists] = await db`select 1 from subscriptions where checkout_ref = ${session.id} or (${session.subscription ?? null}::text is not null and subscription_ref = ${session.subscription ?? null})`;
    if (exists || !isUuid(meta)) return true;
    await db`
      insert into subscriptions (user_id, provider, mode, status, price_minor, currency, interval, customer_ref, subscription_ref, checkout_ref)
      values (${meta}, 'stripe', ${mode}, 'active', ${PLUS.priceMinor}, ${PLUS.currency}, ${PLUS.interval}, ${session.customer ?? null}, ${session.subscription ?? null}, ${session.id})
      on conflict do nothing`;
    userId = meta;
  }
  if (userId) await notify(db, { userId, kind: "plus", text: WELCOME, href: "/plus", data: { status: "active", mode } });
  return true;
}

/** customer.subscription.created / updated / deleted. */
export async function onSubscriptionChanged(db: Sql, s: StripeSubscription, mode: ProviderMode): Promise<boolean> {
  return (await applySubscription(db, s, mode)) != null;
}

/** invoice.payment_failed: the subscription is past due; Stripe retries the card. */
export async function onPlusPaymentFailed(db: Sql, invoice: { subscription?: string | null; parent?: { subscription_details?: { subscription?: string | null } | null } | null }): Promise<boolean> {
  const ref = invoice.subscription ?? invoice.parent?.subscription_details?.subscription ?? null;
  if (!ref) return false;
  const [u] = await db<{ user_id: string | null }[]>`update subscriptions set status = 'past_due', updated_at = now() where subscription_ref = ${ref} and status in ('active', 'trialing', 'past_due') returning user_id`;
  if (u?.user_id) {
    await notify(db, { userId: u.user_id, kind: "plus", text: "Your Studio Plus payment did not go through. Stripe will try the card again; you can update the card from Studio Plus.", href: "/plus", data: { status: "past_due" } });
  }
  return !!u;
}
