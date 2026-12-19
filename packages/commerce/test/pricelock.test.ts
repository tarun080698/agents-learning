import "./setup";
import { afterAll, describe, expect, it } from "vitest";
import { PRICE_LOCK_TERMS } from "@trip/protocol";
import {
  buyPriceLock, createQuote, holdOrder, lockCredits, payOrder, priceLockAmounts, priceLockCosts, priceLockQuote, priceLockState, priceLockSweep,
  writeSnapshot, type CheckoutDeps, type MockBehavior,
} from "../src/index";
import { cleanup, createDb, makePost, makeTrip, makeUser } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

const ON = { PRICE_LOCK: "1" };
const holder = { firstName: "Ana", lastName: "Silva", email: "ana@trip.local" };
const at = (mock: MockBehavior, now?: Date): CheckoutDeps => ({ db, env: ON, mock, ...(now ? { now: () => now } : {}) });

async function copiedTrip() {
  const author = await makeUser(db);
  const copier = await makeUser(db);
  const src = await makeTrip(db, author);
  await makePost(db, src.id, author);
  await writeSnapshot(db, src.dossier);
  const copy = await makeTrip(db, copier, { forkedFrom: src.id });
  return { author, copier, src, copy };
}

describe("Price Lock amounts", () => {
  it("charges 1% with a $5 floor and a $25 ceiling, and covers 15% up to $150", () => {
    expect(priceLockAmounts(30_000, "USD")).toEqual({ feeMinor: 500, coverMinor: 4_500 });
    expect(priceLockAmounts(90_000, "USD")).toEqual({ feeMinor: 900, coverMinor: 13_500 });
    expect(priceLockAmounts(5_000_000, "USD")).toEqual({ feeMinor: 2_500, coverMinor: 15_000 });
    // In euros at 0.9 per dollar: the floor is EUR 4.50, the ceilings EUR 22.50 and EUR 135.
    expect(priceLockAmounts(30_000, "EUR", 0.9)).toEqual({ feeMinor: 450, coverMinor: 4_500 });
    expect(priceLockAmounts(5_000_000, "EUR", 0.9)).toEqual({ feeMinor: 2_250, coverMinor: 13_500 });
  });

  it("covers each line's rise in order until the cover runs out", () => {
    const locked = [{ itemRef: "a", price: { minor: 1_000 } }, { itemRef: "b", price: { minor: 500 } }];
    expect([...lockCredits([{ itemRef: "a", amountMinor: 1_300 }, { itemRef: "b", amountMinor: 450 }, { itemRef: "c", amountMinor: 900 }], locked, 1_000)]).toEqual([["a", 300], ["b", 0], ["c", 0]]);
    expect([...lockCredits([{ itemRef: "a", amountMinor: 1_800 }, { itemRef: "b", amountMinor: 900 }], locked, 1_000)]).toEqual([["a", 800], ["b", 200]]);
  });

  it("keeps the terms short and plain", () => {
    expect(PRICE_LOCK_TERMS).toContain("72 hours");
    expect(PRICE_LOCK_TERMS).toContain("not refunded");
    expect(PRICE_LOCK_TERMS.length).toBeLessThan(800);
  });
});

describe("Price Lock", () => {
  it("is for copies only, and only while PRICE_LOCK is on", async () => {
    const { author, src, copier, copy } = await copiedTrip();
    expect(await priceLockQuote({ db, env: {} }, { tripId: copy.id, userId: copier, dossier: copy.dossier })).toMatchObject({ available: false, reason: "Price Lock is not available yet." });
    expect(await priceLockQuote({ db, env: ON }, { tripId: src.id, userId: author, dossier: src.dossier })).toMatchObject({ available: false, reason: expect.stringContaining("copied") });
    await expect(buyPriceLock({ db, env: {} }, { tripId: copy.id, userId: copier, dossier: copy.dossier })).rejects.toMatchObject({ code: "price_lock_off", status: 403 });
  });

  it("locks today's prices, then covers the rise and counts the fee at checkout, and records what it cost", async () => {
    const { copier, copy } = await copiedTrip();
    const quote = await priceLockQuote(at({ drift: 0, sellOutRate: 0 }), { tripId: copy.id, userId: copier, dossier: copy.dossier });
    expect(quote).toMatchObject({ available: true, total: { minor: 90_000 }, fee: { minor: 900 }, cover: { minor: 13_500 }, hours: 72 });
    expect(quote.items.map((i) => [i.itemRef, i.price.minor])).toEqual([["stay:alfama", 60_000], ["stay:cascais", 30_000]]);

    const lock = await buyPriceLock(at({ drift: 0, sellOutRate: 0 }), { tripId: copy.id, userId: copier, dossier: copy.dossier, holder, idempotencyKey: "lock-key-1" });
    expect(lock).toMatchObject({ status: "active", mode: "mock", demo: true, fee: { minor: 900 }, cover: { minor: 13_500 }, covered: { minor: 0 }, payment: { provider: "mock", status: "captured" } });
    expect(Date.parse(lock.expiresAt!) - Date.parse(lock.paidAt!)).toBe(72 * 3_600_000);
    expect((await buyPriceLock(at({ drift: 0 }), { tripId: copy.id, userId: copier, dossier: copy.dossier, idempotencyKey: "lock-key-1" })).id).toBe(lock.id);
    await expect(buyPriceLock(at({ drift: 0 }), { tripId: copy.id, userId: copier, dossier: copy.dossier })).rejects.toMatchObject({ code: "already_locked", status: 409 });
    expect((await priceLockState(at({ drift: 0 }), { tripId: copy.id, userId: copier, dossier: copy.dossier })).lock?.id).toBe(lock.id);

    // Prices go up 20%: Alfama $720 (+$120), Cascais $360 (+$60). The cover is $135: $120 then $15.
    const deps = at({ drift: 0.2, sellOutRate: 0 });
    const quoted = await createQuote(deps, { tripId: copy.id, userId: copier, dossier: copy.dossier });
    expect(quoted.priceLockId).toBe(lock.id);
    expect(quoted.totals).toMatchObject({ items: { minor: 108_000 }, lockCredit: { minor: 13_500 }, feeCredit: { minor: 900 }, charge: { minor: 93_600 } });
    const held = await holdOrder(deps, { orderId: quoted.id, userId: copier });
    expect(held.totals.charge.minor).toBe(93_600);
    expect(held.items.find((i) => i.itemRef === "stay:alfama")?.lockCredit).toEqual({ minor: 12_000, currency: "USD" });
    expect(held.items.find((i) => i.itemRef === "stay:cascais")?.lockCredit).toEqual({ minor: 1_500, currency: "USD" });

    const paid = await payOrder(deps, { orderId: quoted.id, userId: copier, holder });
    expect(paid).toMatchObject({ status: "confirmed", totals: { captured: { minor: 93_600 }, refunded: { minor: 0 }, feeCredit: { minor: 900 } } });
    const [used] = await db<{ status: string; covered_minor: string; order_id: string }[]>`select status, covered_minor, order_id from price_locks where id = ${lock.id}`;
    expect(used).toEqual({ status: "used", covered_minor: "13500", order_id: quoted.id });
    const claims = await db<{ kind: string; item_ref: string; locked_minor: string | null; paid_minor: string | null; covered_minor: string }[]>`
      select kind, item_ref, locked_minor, paid_minor, covered_minor from price_lock_claims where lock_id = ${lock.id} order by kind, item_ref`;
    expect(claims.map((c) => [c.kind, c.item_ref, c.locked_minor, c.paid_minor, c.covered_minor])).toEqual([
      ["fee_credit", "fee", null, null, "900"],
      ["price_rise", "stay:alfama", "60000", "60000", "12000"],
      ["price_rise", "stay:cascais", "30000", "34500", "1500"],
    ]);
    expect((await priceLockCosts(db)).find((c) => c.currency === "USD")!.locks).toBeGreaterThan(0);
  });

  it("does nothing for a checkout after the window, and the sweep ends the lock without a refund", async () => {
    const { copier, copy } = await copiedTrip();
    const bought = new Date(Date.now() - 73 * 3_600_000);
    const lock = await buyPriceLock(at({ drift: 0, sellOutRate: 0 }, bought), { tripId: copy.id, userId: copier, dossier: copy.dossier });
    const quoted = await createQuote(at({ drift: 0.1, sellOutRate: 0 }), { tripId: copy.id, userId: copier, dossier: copy.dossier });
    expect(quoted.priceLockId).toBeNull();
    expect(quoted.totals).toMatchObject({ lockCredit: { minor: 0 }, feeCredit: { minor: 0 }, charge: { minor: 99_000 } });

    const swept = await priceLockSweep({ db, env: ON });
    expect(swept.expired).toBeGreaterThanOrEqual(1);
    const [row] = await db<{ status: string }[]>`select status from price_locks where id = ${lock.id}`;
    expect(row!.status).toBe("expired");
    const texts = (await db<{ data: { text: string } }[]>`select data from notifications where user_id = ${copier} and kind = 'price_lock' order by created_at`).map((r) => r.data.text);
    expect(texts.at(-1)).toMatch(/ended without a booking, so the \$9 fee is not refunded/);
  });

  it("reminds once 12 hours before the end, and a declined fee leaves no lock", async () => {
    const { copier, copy } = await copiedTrip();
    await expect(buyPriceLock(at({ drift: 0, sellOutRate: 0 }), { tripId: copy.id, userId: copier, dossier: copy.dossier, holder: { ...holder, email: "ana+decline@trip.local" } }))
      .rejects.toMatchObject({ code: "payment_incomplete", status: 402 });
    const [declined] = await db<{ status: string }[]>`select status from price_locks where trip_id = ${copy.id}`;
    expect(declined!.status).toBe("cancelled");

    const lock = await buyPriceLock(at({ drift: 0, sellOutRate: 0 }, new Date(Date.now() - 61 * 3_600_000)), { tripId: copy.id, userId: copier, dossier: copy.dossier });
    await priceLockSweep({ db, env: ON });
    await priceLockSweep({ db, env: ON });
    const reminders = await db`select 1 from notifications where user_id = ${copier} and kind = 'price_lock' and data->>'status' = 'ending' and data->>'lockId' = ${lock.id}`;
    expect(reminders).toHaveLength(1);
  });
});
