import "./setup";
import { afterAll, describe, expect, it } from "vitest";
import { cancelPlus, entitlementsFor, groupMaxFor, handleStripeWebhook, plusBillingPortal, plusStatus, priceWatchSweep, resumePlus, startPlusCheckout, stripeSignatureHeader, writeSnapshot, type Fetch } from "../src/index";
import { cleanup, createDb, dossier, makeTrip, makeUser, testEventId } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

const ENFORCE = { PLUS_ENFORCE: "1" };
const urls = { successUrl: "http://localhost:4100/plus?checkout=done", cancelUrl: "http://localhost:4100/plus?checkout=cancelled" };

describe("Studio Plus entitlements", () => {
  it("gives everyone Plus while enforcement is off, and the free tier when it is on", async () => {
    const user = await makeUser(db);
    expect(await entitlementsFor(db, user, { env: {} })).toEqual({ plus: true, subscribed: false, enforced: false, priceWatchLimit: null, groupMax: 12, offlineDossier: true });
    expect(await entitlementsFor(db, user, { env: ENFORCE })).toEqual({ plus: false, subscribed: false, enforced: true, priceWatchLimit: 1, groupMax: 4, offlineDossier: false });
    expect(await groupMaxFor(db, user, { env: ENFORCE })).toBe(4);
  });

  it("subscribes at once in mock mode, refuses a second subscription, and cancels at the end of the period", async () => {
    const user = await makeUser(db);
    const deps = { db, env: ENFORCE };
    const started = await startPlusCheckout(deps, { userId: user, ...urls });
    expect(started).toMatchObject({ status: "active", url: null, plus: { entitlements: { plus: true, subscribed: true, groupMax: 12 }, subscription: { status: "active", provider: "mock", cancelAtPeriodEnd: false }, price: { minor: 3_900, currency: "USD" }, interval: "year", demo: true } });
    await expect(startPlusCheckout(deps, { userId: user, ...urls })).rejects.toMatchObject({ code: "already_plus", status: 409 });
    expect(await groupMaxFor(db, user, { env: ENFORCE })).toBe(12);

    const cancelled = await cancelPlus(deps, { userId: user });
    expect(cancelled).toMatchObject({ entitlements: { plus: true }, subscription: { status: "active", cancelAtPeriodEnd: true } });
    // After the period: back to free.
    const later = new Date(Date.now() + 400 * 86_400_000);
    expect(await entitlementsFor(db, user, { env: ENFORCE, now: later })).toMatchObject({ plus: false, subscribed: false });
    expect((await plusStatus({ ...deps, now: () => later }, user)).subscription?.status).toBe("canceled");
    const kinds = await db<{ kind: string }[]>`select kind from notifications where user_id = ${user} and kind = 'plus'`;
    expect(kinds).toHaveLength(2);
  });

  it("uses Stripe Checkout in test mode, and the webhook makes it active, then ends it", async () => {
    const user = await makeUser(db);
    const env = { ...ENFORCE, BOOKING_MODE_STRIPE: "sandbox", STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_WEBHOOK_SECRET: "whsec_plus" };
    let sent: URLSearchParams | null = null;
    const fetchFake: Fetch = async (input, init) => {
      expect(new URL(String(input)).pathname).toBe("/v1/checkout/sessions");
      sent = new URLSearchParams(String(init?.body ?? ""));
      return new Response(JSON.stringify({ id: `cs_test_${user.slice(0, 8)}`, url: "https://checkout.stripe.com/c/pay/cs_test" }), { status: 200 });
    };
    const started = await startPlusCheckout({ db, env, fetch: fetchFake }, { userId: user, email: "plus@trip.local", ...urls });
    expect(started).toMatchObject({ status: "pending", url: "https://checkout.stripe.com/c/pay/cs_test", plus: { entitlements: { plus: false } } });
    expect(Object.fromEntries(sent!)).toMatchObject({
      mode: "subscription", "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": "usd", "line_items[0][price_data][unit_amount]": "3900",
      "line_items[0][price_data][recurring][interval]": "year", "metadata[purpose]": "plus", "metadata[user_id]": user, client_reference_id: user, customer_email: "plus@trip.local",
      success_url: urls.successUrl, cancel_url: urls.cancelUrl,
    });

    const deliver = async (event: Record<string, unknown>) => {
      const rawBody = JSON.stringify({ livemode: false, ...event });
      return handleStripeWebhook(db, { rawBody, signature: stripeSignatureHeader(rawBody, "whsec_plus"), env });
    };
    const subRef = `sub_test_${user.slice(0, 8)}`;
    await deliver({ id: testEventId(), type: "checkout.session.completed", data: { object: { id: `cs_test_${user.slice(0, 8)}`, mode: "subscription", subscription: subRef, customer: "cus_test", metadata: { purpose: "plus", user_id: user } } } });
    expect(await entitlementsFor(db, user, { env })).toMatchObject({ plus: true, subscribed: true });

    const end = Math.floor(Date.now() / 1000) + 365 * 86_400;
    await deliver({ id: testEventId(), type: "customer.subscription.updated", data: { object: { id: subRef, status: "active", cancel_at_period_end: true, customer: "cus_test", items: { data: [{ current_period_end: end }] } } } });
    expect((await plusStatus({ db, env }, user)).subscription).toMatchObject({ status: "active", provider: "stripe", mode: "sandbox", cancelAtPeriodEnd: true, currentPeriodEnd: new Date(end * 1000).toISOString() });

    await deliver({ id: testEventId(), type: "customer.subscription.deleted", data: { object: { id: subRef, status: "canceled" } } });
    expect(await entitlementsFor(db, user, { env })).toMatchObject({ plus: false, subscribed: false });
  });
});

describe("taking back a cancellation, and the billing page", () => {
  it("resumes a cancelled mock subscription while it is still in force, once", async () => {
    const user = await makeUser(db);
    const deps = { db, env: ENFORCE };
    await expect(resumePlus(deps, { userId: user })).rejects.toMatchObject({ code: "not_subscribed", status: 404 });
    await startPlusCheckout(deps, { userId: user, ...urls });
    // Not cancelled: nothing to take back, and no notification.
    expect((await resumePlus(deps, { userId: user })).subscription).toMatchObject({ cancelAtPeriodEnd: false });
    await cancelPlus(deps, { userId: user });
    const resumed = await resumePlus(deps, { userId: user });
    expect(resumed).toMatchObject({ entitlements: { plus: true, subscribed: true }, subscription: { status: "active", cancelAtPeriodEnd: false } });
    // It can be cancelled again afterwards.
    expect((await cancelPlus(deps, { userId: user })).subscription).toMatchObject({ cancelAtPeriodEnd: true });
    const texts = (await db<{ text: string }[]>`select data->>'text' as text from notifications where user_id = ${user} and kind = 'plus' order by created_at`).map((r) => r.text);
    expect(texts).toHaveLength(4);
    // A mock subscription has no card, so no billing page.
    expect(await plusBillingPortal(deps, { userId: user, returnUrl: "http://localhost:4100/plus" })).toEqual({ url: null });
  });

  it("tells Stripe to renew again, and opens Stripe's billing page for the card", async () => {
    const user = await makeUser(db);
    const env = { ...ENFORCE, BOOKING_MODE_STRIPE: "sandbox", STRIPE_SECRET_KEY: "sk_test_fake" };
    const subRef = `sub_test_r${user.slice(0, 8)}`;
    await db`insert into subscriptions (user_id, provider, mode, status, price_minor, currency, interval, current_period_end, cancel_at_period_end, customer_ref, subscription_ref)
             values (${user}, 'stripe', 'sandbox', 'active', 3900, 'USD', 'year', now() + interval '300 days', true, 'cus_resume', ${subRef})`;
    const calls: { path: string; body: Record<string, string>; idem: string | null }[] = [];
    const fetchFake: Fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      const body = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
      calls.push({ path, body, idem: new Headers(init?.headers).get("idempotency-key") });
      if (path === "/v1/billing_portal/sessions") return new Response(JSON.stringify({ url: "https://billing.stripe.com/p/session/test" }), { status: 200 });
      return new Response(JSON.stringify({ id: subRef, status: "active", cancel_at_period_end: body.cancel_at_period_end === "true", customer: "cus_resume" }), { status: 200 });
    };
    const deps = { db, env, fetch: fetchFake };

    expect((await resumePlus(deps, { userId: user })).subscription).toMatchObject({ provider: "stripe", cancelAtPeriodEnd: false });
    expect(calls[0]).toMatchObject({ path: `/v1/subscriptions/${subRef}`, body: { cancel_at_period_end: "false" } });
    expect(calls[0]!.idem).toMatch(/^plus_resume:/);
    // Cancelling after the resume is a new request to Stripe, not a replay of an older one.
    await cancelPlus(deps, { userId: user });
    expect(calls[1]).toMatchObject({ body: { cancel_at_period_end: "true" } });
    expect(calls[1]!.idem).toMatch(/^plus_cancel:/);

    expect(await plusBillingPortal(deps, { userId: user, returnUrl: "http://localhost:4100/plus" })).toEqual({ url: "https://billing.stripe.com/p/session/test" });
    expect(calls[2]).toMatchObject({ path: "/v1/billing_portal/sessions", body: { customer: "cus_resume", return_url: "http://localhost:4100/plus" } });
  });

  it("has no billing page for someone who never subscribed", async () => {
    const user = await makeUser(db);
    await expect(plusBillingPortal({ db, env: ENFORCE }, { userId: user, returnUrl: "http://localhost:4100/plus" })).rejects.toMatchObject({ code: "not_subscribed", status: 404 });
  });
});

describe("the price-watch limit", () => {
  it("watches only a free traveler's next trip when enforced, and every trip with Plus", async () => {
    const owner = await makeUser(db);
    const soon = await makeTrip(db, owner, { dossier: dossier({ start: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10) }) });
    const later = await makeTrip(db, owner, { dossier: dossier({ start: new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10) }) });
    await writeSnapshot(db, soon.dossier);
    await writeSnapshot(db, later.dossier);
    const only = [soon.id, later.id];
    const watched = async () => (await db<{ trip_id: string }[]>`select distinct trip_id from price_watch where trip_id = any(${only}::uuid[])`).map((r) => r.trip_id).sort();
    const deps = { db, env: ENFORCE, mock: { drift: 0, sellOutRate: 0 } };

    await priceWatchSweep(deps, { only, limit: 10 });
    expect(await watched()).toEqual([soon.id]);

    await startPlusCheckout({ db, env: ENFORCE }, { userId: owner, ...urls });
    await priceWatchSweep(deps, { only, limit: 10 });
    expect(await watched()).toEqual([soon.id, later.id].sort());
  });
});
