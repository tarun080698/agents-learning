import "./setup";
import { afterAll, describe, expect, it } from "vitest";
import {
  handleKooleeWebhook, handleStripeWebhook, kooleeTimeline, mintLinks, payoutsView, recordClick, signKoolee, simulateKooleeEvent, startOnboarding,
  stripeSignatureHeader, type Fetch,
} from "../src/index";
import { cleanup, createDb, makeTrip, makeUser, testEventId } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

const STRIPE_SECRET = "whsec_test_platform";
const KOOLEE_SECRET = "koolee_test_secret";

const stripeDelivery = (event: Record<string, unknown>, secret = STRIPE_SECRET, at = new Date()) => {
  const rawBody = JSON.stringify(event);
  return { rawBody, signature: stripeSignatureHeader(rawBody, secret, Math.floor(at.getTime() / 1000)) };
};

async function notices(userId: string, kind: string): Promise<{ text: string; href: string }[]> {
  return (await db<{ data: { text: string; href: string } }[]>`select data from notifications where user_id = ${userId} and kind = ${kind} order by created_at`).map((r) => r.data);
}

describe("the Stripe webhook", () => {
  it("refuses without a secret, and refuses a bad signature", async () => {
    const d = stripeDelivery({ id: testEventId(), type: "account.updated", data: { object: {} } });
    await expect(handleStripeWebhook(db, { ...d, env: {} })).rejects.toMatchObject({ code: "webhook_off", status: 503 });
    await expect(handleStripeWebhook(db, { ...d, env: { STRIPE_WEBHOOK_SECRET: "whsec_other" } })).rejects.toMatchObject({ code: "bad_signature", status: 400 });
    await expect(handleStripeWebhook(db, { rawBody: d.rawBody, signature: null, env: { STRIPE_WEBHOOK_SECRET: STRIPE_SECRET } })).rejects.toMatchObject({ code: "bad_signature" });
  });

  it("updates a payout account on account.updated, once per event id", async () => {
    const user = await makeUser(db);
    const env = { PAYOUTS: "1", BOOKING_MODE_STRIPE: "sandbox", STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_WEBHOOK_SECRET: `whsec_connect,${STRIPE_SECRET}` };
    const pending = { id: `acct_${user.slice(0, 8)}`, details_submitted: false, payouts_enabled: false, requirements: { currently_due: ["external_account"] } };
    const fetchFake: Fetch = async (input) => {
      const path = new URL(String(input)).pathname;
      return new Response(JSON.stringify(path === "/v1/account_links" ? { url: "https://connect.stripe.com/setup/x" } : pending), { status: 200 });
    };
    await startOnboarding({ db, env, fetch: fetchFake }, { userId: user, refreshUrl: "http://localhost/r", returnUrl: "http://localhost/w" });
    expect((await payoutsView({ db, env }, user)).account?.status).toBe("pending");

    const event = { id: testEventId(), type: "account.updated", livemode: false, account: pending.id, data: { object: { ...pending, details_submitted: true, payouts_enabled: true, capabilities: { transfers: "active" }, requirements: { currently_due: [] } } } };
    expect(await handleStripeWebhook(db, { ...stripeDelivery(event), env })).toMatchObject({ handled: true, duplicate: false });
    expect((await payoutsView({ db, env }, user)).account).toMatchObject({ status: "active", payoutsEnabled: true, requirements: [] });
    expect(await notices(user, "payout")).toHaveLength(1);
    expect(await handleStripeWebhook(db, { ...stripeDelivery(event), env })).toMatchObject({ duplicate: true });
    expect(await notices(user, "payout")).toHaveLength(1);
  });

  it("ignores live events unless live is enabled, and types it does not handle", async () => {
    const env = { STRIPE_WEBHOOK_SECRET: STRIPE_SECRET };
    expect(await handleStripeWebhook(db, { ...stripeDelivery({ id: testEventId(), type: "account.updated", livemode: true, data: { object: {} } }), env })).toMatchObject({ handled: false, ignored: "live_event" });
    expect(await handleStripeWebhook(db, { ...stripeDelivery({ id: testEventId(), type: "charge.refunded", data: { object: {} } }), env })).toMatchObject({ handled: false, ignored: "event_type" });
  });
});

describe("the Koolee webhook", () => {
  async function kooleeTrip() {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner);
    const [link] = await mintLinks(db, { tripId: trip.id, postId: null, viewerId: owner, credit: { userId: null, sourceTripId: null, forkTripId: null, earns: false } }, [{
      partner: "koolee", product: "koolee", itemRef: "koolee", label: "Door to gate", title: "Door to gate", dest: "https://getkoolee.com", subParam: "ts_click",
      affiliate: true, dayIndex: null, slotId: "logistics", private: true,
    }]);
    const click = await recordClick(db, { linkId: link!.id, viewerId: owner });
    return { owner, trip, reference: click!.clickId };
  }
  const delivery = (event: Record<string, unknown>, at: Date, secret = KOOLEE_SECRET) => {
    const rawBody = JSON.stringify(event);
    return { rawBody, ...signKoolee(rawBody, secret, Math.floor(at.getTime() / 1000)) };
  };
  const env = { KOOLEE_WEBHOOK_SECRET: KOOLEE_SECRET };

  it("stores each event once, tells the traveler, and builds the trip's timeline", async () => {
    const { owner, trip, reference } = await kooleeTrip();
    const now = new Date();
    const picked = { id: testEventId(), type: "picked_up", created_at: new Date(now.getTime() - 60_000).toISOString(), data: { reference, booking_id: "KL-1001", bags: 2, airport: "JFK" } };
    const r = await handleKooleeWebhook(db, { ...delivery(picked, now), env, now });
    expect(r).toEqual({ eventId: picked.id, type: "picked_up", duplicate: false, matched: true, tripId: trip.id });
    expect(await notices(owner, "koolee")).toEqual([{ text: "Koolee has your 2 bags.", href: `/trips/${trip.id}?koolee=1`, event: "picked_up", eventId: picked.id, bookingRef: "KL-1001" }]);

    // The same event again: acknowledged, nothing new.
    expect(await handleKooleeWebhook(db, { ...delivery(picked, now), env, now })).toMatchObject({ duplicate: true });
    expect(await notices(owner, "koolee")).toHaveLength(1);

    const checked = { id: testEventId(), type: "checked_in", created_at: now.toISOString(), data: { reference, booking_id: "KL-1001", bags: 2, airport: "JFK", airline: "TAP Air Portugal" } };
    await handleKooleeWebhook(db, { ...delivery(checked, now), env, now });
    const t = await kooleeTimeline(db, trip.id);
    expect(t.status).toMatchObject({ id: checked.id, type: "checked_in", text: "Your 2 bags are checked in with TAP Air Portugal at JFK. Collect them at your destination.", bookingRef: "KL-1001" });
    expect(t.timeline.map((e) => e.type)).toEqual(["checked_in", "picked_up"]);
  });

  it("refuses without a secret, with a wrong signature, and when older than five minutes", async () => {
    const { reference } = await kooleeTrip();
    const now = new Date();
    const event = { id: testEventId(), type: "picked_up", data: { reference } };
    await expect(handleKooleeWebhook(db, { ...delivery(event, now), env: {}, now })).rejects.toMatchObject({ code: "webhook_off", status: 503 });
    await expect(handleKooleeWebhook(db, { ...delivery(event, now, "wrong"), env, now })).rejects.toMatchObject({ code: "bad_signature", status: 401 });
    await expect(handleKooleeWebhook(db, { ...delivery(event, new Date(now.getTime() - 6 * 60_000)), env, now })).rejects.toMatchObject({ code: "bad_signature", message: expect.stringContaining("stale") });
    await expect(handleKooleeWebhook(db, { ...delivery({ id: "x", type: "teleported" }, now), env, now })).rejects.toMatchObject({ code: "bad_payload", status: 400 });
  });

  it("keeps an event it cannot tie to a trip, unmatched", async () => {
    const now = new Date();
    const event = { id: testEventId(), type: "pickup_scheduled", data: { reference: "unknown-ref-123" } };
    expect(await handleKooleeWebhook(db, { ...delivery(event, now), env, now })).toMatchObject({ matched: false, tripId: null, duplicate: false });
    const [row] = await db<{ trip_id: string | null }[]>`select trip_id from koolee_events where id = ${event.id}`;
    expect(row).toEqual({ trip_id: null });
  });

  it("simulates a signed event for a trip in development, with a throwaway secret when none is set", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner);
    const r = await simulateKooleeEvent(db, { tripId: trip.id, ownerId: owner, type: "pickup_scheduled", env: {} });
    expect(r).toMatchObject({ matched: true, tripId: trip.id, duplicate: false });
    const again = await simulateKooleeEvent(db, { tripId: trip.id, ownerId: owner, type: "at_airport", airport: "EWR", env: {} });
    expect(again.matched).toBe(true);
    const t = await kooleeTimeline(db, trip.id);
    expect(t.timeline).toHaveLength(2);
    expect(t.status?.text).toBe("Your 2 bags are at Newark.");
    expect(new Set(t.timeline.map((e) => e.bookingRef)).size).toBe(1);
  });
});
