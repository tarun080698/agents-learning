import "./setup";
import { afterAll, describe, expect, it } from "vitest";
import type { OrderItemView, OrderView } from "@trip/protocol";
import {
  balances, cancelOrder, createQuote, getOrder, holdOrder, payOrder, setCommissionStatus, writeSnapshot,
  type CheckoutDeps, type Fetch, type MockBehavior,
} from "../src/index";
import { cleanup, createDb, dossier, makePost, makeTrip, makeUser } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

/** Prices 5% above plan, nothing sells out by chance. */
const MOCK: MockBehavior = { sellOutRate: 0, drift: 0.05 };
const holder = { firstName: "Ana", lastName: "Silva", email: "ana@trip.local" };

type Attached = Parameters<NonNullable<CheckoutDeps["attachBooking"]>>[0];
function setup(o: Partial<CheckoutDeps> = {}): { deps: CheckoutDeps; attached: Attached[] } {
  const attached: Attached[] = [];
  return { attached, deps: { db, env: {}, mock: MOCK, attachBooking: async (a) => { attached.push(a); return { ok: true }; }, ...o } };
}
const item = (o: OrderView, ref: string): OrderItemView => {
  const found = o.items.find((i) => i.itemRef === ref);
  if (!found) throw new Error(`no ${ref} in the order`);
  return found;
};
async function kinds(userId: string): Promise<string[]> {
  return (await db<{ kind: string }[]>`select kind from notifications where user_id = ${userId} order by created_at`).map((r) => r.kind);
}

/** An author's trip with a post that earns and a snapshot, and someone's copy of it. */
async function copiedTrip() {
  const author = await makeUser(db);
  const copier = await makeUser(db);
  const src = await makeTrip(db, author);
  await makePost(db, src.id, author);
  await writeSnapshot(db, src.dossier);
  const copy = await makeTrip(db, copier, { forkedFrom: src.id });
  return { author, copier, src, copy };
}

describe("checkout in mock mode", () => {
  it("books a copied trip's stays, pays the difference as match credit and credits the author", async () => {
    const { author, copier, copy } = await copiedTrip();
    const { deps, attached } = setup();

    const quoted = await createQuote(deps, { tripId: copy.id, userId: copier, dossier: copy.dossier, request: { koolee: { bags: 2 } } });
    expect(quoted).toMatchObject({ status: "quoted", mode: "mock", demo: true, currency: "USD", creditsUserId: author, payment: null });
    expect(quoted.items.map((i) => i.itemRef).sort()).toEqual(["koolee", "stay:alfama", "stay:cascais"]);
    // $630 against the author's $600: the gap is $30, half our 6% commission is $18.90, the cap is $25.
    expect(item(quoted, "stay:alfama")).toMatchObject({ status: "quoted", provider: "liteapi", price: { minor: 63_000 }, authorPrice: { minor: 60_000 }, matchCredit: { minor: 1_890 }, payOn: "checkout" });
    expect(item(quoted, "stay:cascais")).toMatchObject({ price: { minor: 31_500 }, authorPrice: { minor: 30_000 }, matchCredit: { minor: 945 } });
    expect(item(quoted, "koolee")).toMatchObject({ status: "quoted", price: { minor: 5_900, currency: "USD" }, payOn: "partner", partnerHref: expect.stringMatching(/^\/go\/[\w-]+$/) });
    expect(quoted.totals).toMatchObject({ charge: { minor: 94_500 }, partner: { minor: 5_900 }, matchCredit: { minor: 2_835 } });

    const held = await holdOrder(deps, { orderId: quoted.id, userId: copier });
    expect(held).toMatchObject({ status: "held", totals: { charge: { minor: 94_500 } }, payment: { provider: "mock", clientSecret: null } });
    expect(item(held, "stay:alfama").holdExpiresAt).not.toBeNull();

    const paid = await payOrder(deps, { orderId: quoted.id, userId: copier, holder });
    expect(paid).toMatchObject({ status: "confirmed", totals: { captured: { minor: 94_500 }, refunded: { minor: 0 }, matchCredit: { minor: 2_835 } } });
    for (const ref of ["stay:alfama", "stay:cascais"]) expect(item(paid, ref)).toMatchObject({ status: "confirmed", attached: true, confirmationCode: expect.stringMatching(/^TEST-/) });
    expect(item(paid, "koolee").status).toBe("handoff");
    expect(attached.map((a) => a.slotId).sort()).toEqual(["stay:alfama", "stay:cascais"]);
    expect(attached.every((a) => a.tripId === copy.id && a.userId === copier && a.code.startsWith("TEST-"))).toBe(true);

    expect(await balances(db, copier)).toEqual([{ currency: "USD", demo: true, minor: 2_835 }]);

    // Our commissions wait for the stay; once confirmed, the author gets 11% of each.
    const commissions = await db<{ id: string; status: string; mode: string; credit_user_id: string; commission_minor: string; creator_share_minor: string }[]>`
      select c.id, c.status, c.mode, c.credit_user_id, c.commission_minor, c.creator_share_minor from commissions c join order_items i on i.id = c.order_item_id
      where i.order_id = ${quoted.id} order by c.commission_minor desc`;
    expect(commissions.map((c) => [c.status, c.mode, c.credit_user_id, Number(c.commission_minor), Number(c.creator_share_minor)])).toEqual([
      ["pending", "mock", author, 3_780, 415],
      ["pending", "mock", author, 1_890, 207],
    ]);
    expect(await balances(db, author)).toEqual([]);
    for (const c of commissions) await setCommissionStatus(db, c.id, "confirmed");
    expect(await balances(db, author)).toEqual([{ currency: "USD", demo: true, minor: 622 }]);

    // Cancelled after paying: refunded in full, commissions reversed with the author's share, match credit taken back.
    const cancelled = await cancelOrder(deps, { orderId: quoted.id, userId: copier });
    expect(cancelled).toMatchObject({ status: "cancelled", totals: { refunded: { minor: 94_500 } } });
    expect(item(cancelled, "stay:alfama").status).toBe("cancelled");
    expect((await balances(db, copier))[0]?.minor).toBe(0);
    expect((await balances(db, author))[0]?.minor).toBe(0);

    expect(await kinds(author)).toEqual(["credit", "credit"]);
    expect(await kinds(copier), "credit and booking notifications (booking comes with 20261218130000_groups.sql)").toEqual(["credit", "booking"]);
  });

  it("charges only what was confirmed when one booking fails", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner);
    const { deps, attached } = setup({ mock: { ...MOCK, failBook: ["stay:cascais"] } });
    const quoted = await createQuote(deps, { tripId: trip.id, userId: owner, dossier: trip.dossier });
    expect(quoted.creditsUserId).toBeNull();
    await holdOrder(deps, { orderId: quoted.id, userId: owner });
    const paid = await payOrder(deps, { orderId: quoted.id, userId: owner, holder });

    expect(paid).toMatchObject({ status: "partial", totals: { charge: { minor: 94_500 }, captured: { minor: 63_000 }, refunded: { minor: 31_500 }, matchCredit: { minor: 0 } } });
    expect(item(paid, "stay:alfama")).toMatchObject({ status: "confirmed", attached: true });
    expect(item(paid, "stay:cascais")).toMatchObject({ status: "failed", attached: false, error: expect.stringMatching(/could not confirm/) });
    expect(attached.map((a) => a.slotId)).toEqual(["stay:alfama"]);
    const commissions = await db<{ credit_user_id: string | null; commission_minor: string }[]>`
      select c.credit_user_id, c.commission_minor from commissions c join order_items i on i.id = c.order_item_id where i.order_id = ${quoted.id}`;
    expect(commissions.map((c) => [c.credit_user_id, Number(c.commission_minor)])).toEqual([[null, 3_780]]);
    expect(await balances(db, owner)).toEqual([]);
    const [notice] = await db<{ data: { text: string } }[]>`select data from notifications where user_id = ${owner} and kind = 'booking'`;
    expect(notice?.data.text, "a booking notification (the kind comes with 20261218130000_groups.sql)").toBe("Booked 1 of 2. $315 for the rest was not charged.");
  });

  it("charges nothing when every booking fails", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner);
    const { deps, attached } = setup({ mock: { ...MOCK, failBook: ["*"] } });
    const quoted = await createQuote(deps, { tripId: trip.id, userId: owner, dossier: trip.dossier });
    await holdOrder(deps, { orderId: quoted.id, userId: owner });
    const paid = await payOrder(deps, { orderId: quoted.id, userId: owner, holder });
    expect(paid).toMatchObject({ status: "failed", totals: { captured: { minor: 0 }, refunded: { minor: 94_500 } }, payment: { status: "released" } });
    expect(attached).toEqual([]);
  });

  it("keeps the order held after a declined card, and pays on the next try", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner);
    const { deps } = setup();
    const quoted = await createQuote(deps, { tripId: trip.id, userId: owner, dossier: trip.dossier });
    await holdOrder(deps, { orderId: quoted.id, userId: owner });
    await expect(payOrder(deps, { orderId: quoted.id, userId: owner, holder: { ...holder, email: "ana+decline@trip.local" } })).rejects.toMatchObject({ code: "payment_incomplete", status: 402 });
    expect((await getOrder(db, { orderId: quoted.id, userId: owner })).status).toBe("held");
    expect((await payOrder(deps, { orderId: quoted.id, userId: owner, holder })).status).toBe("confirmed");
  });

  it("marks sold-out stays unavailable and holds the rest; nothing held fails the order", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner);
    const soldOut = setup({ mock: { ...MOCK, soldOut: ["stay:cascais"] } });
    const quoted = await createQuote(soldOut.deps, { tripId: trip.id, userId: owner, dossier: trip.dossier });
    expect(item(quoted, "stay:cascais")).toMatchObject({ status: "unavailable", error: expect.stringMatching(/sold out/) });
    expect(quoted.totals.charge.minor).toBe(63_000);
    expect((await holdOrder(soldOut.deps, { orderId: quoted.id, userId: owner })).totals.charge.minor).toBe(63_000);

    const noHold = setup({ mock: { ...MOCK, failHold: ["*"] } });
    const other = await createQuote(noHold.deps, { tripId: trip.id, userId: owner, dossier: trip.dossier });
    expect(await holdOrder(noHold.deps, { orderId: other.id, userId: owner })).toMatchObject({ status: "failed", error: "Nothing in this order could be held." });
  });

  it("cancels an unpaid order without charging anything", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner);
    const { deps } = setup();
    const quoted = await createQuote(deps, { tripId: trip.id, userId: owner, dossier: trip.dossier });
    await holdOrder(deps, { orderId: quoted.id, userId: owner });
    const cancelled = await cancelOrder(deps, { orderId: quoted.id, userId: owner });
    expect(cancelled).toMatchObject({ status: "cancelled", totals: { captured: { minor: 0 } } });
    expect(cancelled.items.every((i) => i.status === "cancelled")).toBe(true);
  });

  it("refuses what it cannot book", async () => {
    const owner = await makeUser(db);
    const stranger = await makeUser(db);
    const trip = await makeTrip(db, owner);
    const { deps } = setup();
    const quote = (o: Partial<Parameters<typeof createQuote>[1]>) => createQuote(deps, { tripId: trip.id, userId: owner, dossier: trip.dossier, ...o });

    await expect(quote({ dossier: dossier({ tripId: trip.id, lockedAt: null }) })).rejects.toMatchObject({ code: "not_bookable", status: 409 });
    await expect(quote({ dossier: dossier({ tripId: trip.id, status: "traveling" }) })).rejects.toMatchObject({ code: "not_bookable" });
    await expect(quote({ request: { items: ["activity:act-pena"] } })).rejects.toMatchObject({ code: "not_in_checkout" });
    await expect(quote({ request: { items: ["flights"] } })).rejects.toMatchObject({ code: "not_in_checkout" });
    await expect(quote({ request: { items: ["stay:nowhere"] } })).rejects.toMatchObject({ code: "unknown_item" });
    await expect(quote({ dossier: dossier({ tripId: trip.id, booked: ["stay:alfama", "stay:cascais"] }) })).rejects.toMatchObject({ code: "nothing_to_book" });
    await expect(createQuote({ ...deps, env: { BOOKING_MODE: "live" } }, { tripId: trip.id, userId: owner, dossier: trip.dossier })).rejects.toMatchObject({ code: "live_refused" });

    const a = await quote({ request: { idempotencyKey: "same-click" } });
    const b = await quote({ request: { idempotencyKey: "same-click" } });
    expect(b.id).toBe(a.id);
    await expect(getOrder(db, { orderId: a.id, userId: stranger })).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(payOrder(deps, { orderId: a.id, userId: owner, holder })).rejects.toMatchObject({ code: "bad_state" });
    await holdOrder(deps, { orderId: a.id, userId: owner });
    await expect(payOrder(deps, { orderId: a.id, userId: owner, holder, testCard: true })).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("checkout in sandbox mode (LiteAPI and Stripe test APIs, faked)", () => {
  interface Call { url: string; method: string; headers: Record<string, string>; body: string | null }

  function fakeApis(): { fetch: Fetch; calls: Call[] } {
    const calls: Call[] = [];
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const fetch: Fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: typeof init?.body === "string" ? init.body : null });
      if (url.startsWith("https://api.liteapi.travel/v3.0/data/hotels?")) return json({ data: [{ id: "lp1", name: "Memmo Alfama Hotel", latitude: 38.71, longitude: -9.13 }, { id: "lp2", name: "Far Away Inn", latitude: 38.9, longitude: -9.4 }] });
      if (url === "https://api.liteapi.travel/v3.0/hotels/rates") return json({ data: [{ hotelId: "lp1", roomTypes: [{ offerId: "off-dear", offerRetailRate: { amount: 700, currency: "USD" } }, { offerId: "off-1", offerRetailRate: { amount: 612.5, currency: "USD" } }] }] });
      if (url === "https://book.liteapi.travel/v3.0/rates/prebook") return json({ data: { prebookId: "pb-1", price: 612.5, currency: "USD" } });
      if (url === "https://book.liteapi.travel/v3.0/rates/book") return json({ data: { bookingId: "bk-1", status: "CONFIRMED", hotelConfirmationCode: "HC-123", price: 612.5, currency: "USD" } });
      if (url === "https://api.stripe.com/v1/payment_intents" && method === "POST") return json({ id: "pi_test_1", status: "requires_payment_method", client_secret: "pi_test_1_secret_abc" });
      if (url === "https://api.stripe.com/v1/payment_intents/pi_test_1" && method === "GET") return json({ id: "pi_test_1", status: "requires_capture" });
      if (url === "https://api.stripe.com/v1/payment_intents/pi_test_1/capture") return json({ id: "pi_test_1", status: "succeeded", amount_received: 61_250 });
      return json({ error: { message: `unexpected ${method} ${url}` } }, 400);
    };
    return { fetch, calls };
  }
  const ENV = { BOOKING_MODE: "sandbox", LITEAPI_KEY: "sand_fake_key", STRIPE_SECRET_KEY: "sk_test_fake" };
  const oneStay = () => dossier({ stays: [{ baseId: "alfama", name: "Memmo Alfama", perNight: 200, nights: 3 }] });

  it("sends LiteAPI and Stripe the requests their docs describe", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner, { dossier: oneStay() });
    const { fetch, calls } = fakeApis();
    const { deps, attached } = setup({ env: ENV, fetch });

    const quoted = await createQuote(deps, { tripId: trip.id, userId: owner, dossier: trip.dossier });
    expect(quoted).toMatchObject({ mode: "sandbox", demo: true });
    expect(item(quoted, "stay:alfama")).toMatchObject({ provider: "liteapi", price: { minor: 61_250 } });

    const held = await holdOrder(deps, { orderId: quoted.id, userId: owner });
    expect(held).toMatchObject({ status: "held", payment: { provider: "stripe", clientSecret: "pi_test_1_secret_abc" }, totals: { charge: { minor: 61_250 } } });
    await expect(payOrder(deps, { orderId: quoted.id, userId: owner, holder })).rejects.toMatchObject({ code: "phone_needed" });
    const paid = await payOrder(deps, { orderId: quoted.id, userId: owner, holder: { ...holder, phone: "+15555550100" } });
    expect(paid).toMatchObject({ status: "confirmed", totals: { captured: { minor: 61_250 } } });
    expect(item(paid, "stay:alfama")).toMatchObject({ confirmationCode: "HC-123", attached: true });
    expect(attached[0]).toMatchObject({ slotId: "stay:alfama", code: "HC-123", provider: "Trip Studio (LiteAPI)" });

    const find = (prefix: string, method = "POST") => calls.find((c) => c.url.startsWith(prefix) && c.method === method)!;
    const search = new URL(find("https://api.liteapi.travel/v3.0/data/hotels", "GET").url);
    expect(Object.fromEntries(search.searchParams)).toMatchObject({ countryCode: "PT", radius: "1000", hotelName: "Memmo Alfama" });
    expect(find("https://api.liteapi.travel/v3.0/data/hotels", "GET").headers["x-api-key"]).toBe("sand_fake_key");
    expect(JSON.parse(find("https://api.liteapi.travel/v3.0/hotels/rates").body!)).toEqual({
      hotelIds: ["lp1"], checkin: "2027-05-10", checkout: "2027-05-13", currency: "USD", guestNationality: "US", occupancies: [{ adults: 2, children: [] }],
    });
    expect(JSON.parse(find("https://book.liteapi.travel/v3.0/rates/prebook").body!)).toEqual({ offerId: "off-1", usePaymentSdk: false });
    const book = JSON.parse(find("https://book.liteapi.travel/v3.0/rates/book").body!);
    expect(book).toMatchObject({ prebookId: "pb-1", holder: { firstName: "Ana", lastName: "Silva", email: "ana@trip.local", phone: "+15555550100" }, payment: { method: "ACC_CREDIT_CARD" }, clientReference: item(paid, "stay:alfama").id });
    expect(book.guests).toEqual([{ occupancyNumber: 1, firstName: "Ana", lastName: "Silva", email: "ana@trip.local" }]);

    const create = find("https://api.stripe.com/v1/payment_intents");
    expect(create.headers.authorization).toBe("Bearer sk_test_fake");
    expect(create.headers["idempotency-key"]).toBe(`order:${quoted.id}:pi:61250`);
    expect(Object.fromEntries(new URLSearchParams(create.body!))).toMatchObject({ amount: "61250", currency: "usd", capture_method: "manual", "metadata[order_id]": quoted.id });
    expect(Object.fromEntries(new URLSearchParams(find("https://api.stripe.com/v1/payment_intents/pi_test_1/capture").body!))).toEqual({ amount_to_capture: "61250" });
    expect(calls.every((c) => c.url.startsWith("https://api.liteapi.travel/") || c.url.startsWith("https://book.liteapi.travel/") || c.url.startsWith("https://api.stripe.com/"))).toBe(true);
  });

  it("refuses a live Stripe key in sandbox before holding anything or calling Stripe", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner, { dossier: oneStay() });
    const { fetch, calls } = fakeApis();
    const { deps } = setup({ env: { ...ENV, STRIPE_SECRET_KEY: "sk_live_fake" }, fetch });
    const quoted = await createQuote(deps, { tripId: trip.id, userId: owner, dossier: trip.dossier });
    await expect(holdOrder(deps, { orderId: quoted.id, userId: owner })).rejects.toMatchObject({ code: "live_key_refused" });
    expect(calls.some((c) => c.url.includes("stripe.com") || c.url.includes("prebook"))).toBe(false);
    expect((await getOrder(db, { orderId: quoted.id, userId: owner })).status).toBe("quoted");
  });
});
