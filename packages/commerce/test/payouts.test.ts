import "./setup";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { balances, onTransferReversed, payoutBalance, payoutsView, recordCommission, refreshAccount, requestPayout, startOnboarding, type Fetch } from "../src/index";
import { cleanup, createDb, makePost, makeTrip, makeUser } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

const ON = { PAYOUTS: "1" };
const urls = { refreshUrl: "http://localhost:4100/wallet?payouts=refresh", returnUrl: "http://localhost:4100/wallet?payouts=return" };

/** An author whose published post earns, and a confirmed commission on a booking made from their trip. */
async function earningAuthor(o: { mode: "live" | "mock"; commissionMinor: number; env: Record<string, string> }) {
  const author = await makeUser(db);
  const traveler = await makeUser(db);
  const trip = await makeTrip(db, author);
  await makePost(db, trip.id, author);
  const res = await recordCommission(db, {
    partner: "booking", externalId: `test-${randomUUID()}`, status: "confirmed", commissionMinor: o.commissionMinor, currency: "USD",
    creditUserId: author, sourceTripId: trip.id, travelerId: traveler, tripId: trip.id, mode: o.mode,
  }, { env: o.env });
  return { author, traveler, trip, res };
}

async function kinds(userId: string, kind: string): Promise<{ text: string }[]> {
  return (await db<{ data: { text: string } }[]>`select data from notifications where user_id = ${userId} and kind = ${kind} order by created_at`).map((r) => r.data);
}

describe("creator payouts (mock provider)", () => {
  it("never pays out demo credit; a live commission's share is cash once payouts are on", async () => {
    const demo = await earningAuthor({ mode: "mock", commissionMinor: 30_000, env: ON });
    expect(await balances(db, demo.author)).toEqual([{ currency: "USD", demo: true, minor: 3_300 }]);
    expect(await payoutBalance(db, demo.author)).toBe(0);

    const offFlag = await earningAuthor({ mode: "live", commissionMinor: 30_000, env: {} });
    expect(await balances(db, offFlag.author)).toEqual([{ currency: "USD", demo: true, minor: 3_300 }]);

    const live = await earningAuthor({ mode: "live", commissionMinor: 30_000, env: ON });
    expect(await balances(db, live.author)).toEqual([{ currency: "USD", demo: false, minor: 3_300 }]);
    const [entry] = await db<{ kind: string; demo: boolean }[]>`select kind, demo from wallet_entries where user_id = ${live.author}`;
    expect(entry).toEqual({ kind: "creator", demo: false });
    expect(await payoutBalance(db, live.author)).toBe(3_300);
  });

  it("onboards, refuses less than the minimum, pays out once per key, and takes it out of the wallet", async () => {
    const { author } = await earningAuthor({ mode: "live", commissionMinor: 30_000, env: ON });
    const deps = { db, env: ON };
    expect(await payoutsView(deps, author)).toMatchObject({ enabled: true, provider: "mock", account: null, available: { minor: 3_300 }, canRequest: false, reason: "Connect a payout account first." });

    expect(await startOnboarding(deps, { userId: author, ...urls })).toEqual({ url: urls.returnUrl });
    const ready = await payoutsView(deps, author);
    expect(ready).toMatchObject({ account: { status: "active", payoutsEnabled: true }, canRequest: true, reason: null, minimum: { minor: 2_500, currency: "USD" } });

    await expect(requestPayout(deps, { userId: author, amountMinor: 2_000 })).rejects.toMatchObject({ code: "below_minimum", status: 409 });
    await expect(requestPayout(deps, { userId: author, amountMinor: 5_000 })).rejects.toMatchObject({ code: "insufficient" });

    const paid = await requestPayout(deps, { userId: author, idempotencyKey: "payout-key-1" });
    expect(paid).toMatchObject({ status: "paid", amount: { minor: 3_300, currency: "USD" }, failure: null });
    expect(await payoutBalance(db, author)).toBe(0);
    expect(await balances(db, author)).toEqual([{ currency: "USD", demo: false, minor: 0 }]);
    expect((await kinds(author, "payout")).map((n) => n.text)).toEqual(["$33 is on its way to your test payout account."]);

    // The same key: the same payout, nothing new in the wallet. A new key: nothing left to pay.
    expect((await requestPayout(deps, { userId: author, idempotencyKey: "payout-key-1" })).id).toBe(paid.id);
    expect((await db`select 1 from wallet_entries where user_id = ${author} and kind = 'payout'`).length).toBe(1);
    await expect(requestPayout(deps, { userId: author, idempotencyKey: "payout-key-2" })).rejects.toMatchObject({ code: "nothing_to_pay" });
    expect((await payoutsView(deps, author)).payouts.map((p) => p.id)).toEqual([paid.id]);
  });

  it("puts a refused payout back in the balance", async () => {
    const { author } = await earningAuthor({ mode: "live", commissionMinor: 30_000, env: ON });
    const deps = { db, env: { ...ON, MOCK_PAYOUT_FAIL: "1" } };
    await startOnboarding(deps, { userId: author, ...urls });
    const failed = await requestPayout(deps, { userId: author });
    expect(failed).toMatchObject({ status: "failed", failure: expect.stringContaining("refused") });
    expect(await payoutBalance(db, author)).toBe(3_300);
    const entries = await db<{ amount_minor: string }[]>`select amount_minor from wallet_entries where user_id = ${author} and kind = 'payout' order by id`;
    expect(entries.map((e) => Number(e.amount_minor))).toEqual([-3_300, 3_300]);
  });

  it("refuses everything while PAYOUTS is off", async () => {
    const { author } = await earningAuthor({ mode: "live", commissionMinor: 30_000, env: ON });
    expect(await payoutsView({ db, env: {} }, author)).toMatchObject({ enabled: false, canRequest: false });
    await expect(startOnboarding({ db, env: {} }, { userId: author, ...urls })).rejects.toMatchObject({ code: "payouts_off", status: 403 });
    await expect(requestPayout({ db, env: {} }, { userId: author })).rejects.toMatchObject({ code: "payouts_off" });
  });
});

describe("creator payouts (Stripe Connect, test mode)", () => {
  it("creates an Express account, links onboarding, reads its status and transfers with an idempotency key", async () => {
    const { author } = await earningAuthor({ mode: "live", commissionMinor: 50_000, env: ON });
    const env = { ...ON, BOOKING_MODE_STRIPE: "sandbox", STRIPE_SECRET_KEY: "sk_test_fake" };
    const calls: { method: string; path: string; params: URLSearchParams; idem: string | null }[] = [];
    let ready = false;
    const fetchFake: Fetch = async (input, init) => {
      const url = new URL(String(input));
      const params = new URLSearchParams(String(init?.body ?? ""));
      const headers = new Headers(init?.headers);
      calls.push({ method: init?.method ?? "GET", path: url.pathname, params, idem: headers.get("idempotency-key") });
      expect(headers.get("authorization")).toBe("Bearer sk_test_fake");
      const account = { id: "acct_test123", details_submitted: ready, payouts_enabled: ready, capabilities: { transfers: ready ? "active" : "inactive" }, requirements: { currently_due: ready ? [] : ["individual.verification.document"], disabled_reason: null } };
      const reply = url.pathname === "/v1/accounts" || url.pathname === "/v1/accounts/acct_test123" ? account
        : url.pathname === "/v1/account_links" ? { url: "https://connect.stripe.com/setup/e/acct_test123/x" }
        : url.pathname === "/v1/transfers" ? { id: "tr_test123" } : { error: { message: "unexpected" } };
      return new Response(JSON.stringify(reply), { status: url.pathname.startsWith("/v1/") ? 200 : 404, headers: { "content-type": "application/json" } });
    };
    const deps = { db, env, fetch: fetchFake };

    expect(await startOnboarding(deps, { userId: author, ...urls })).toEqual({ url: "https://connect.stripe.com/setup/e/acct_test123/x" });
    const create = calls.find((c) => c.path === "/v1/accounts")!;
    expect(Object.fromEntries(create.params)).toMatchObject({ type: "express", country: "US", business_type: "individual", "capabilities[transfers][requested]": "true", "metadata[user_id]": author });
    expect(create.idem).toBe(`payout_account:${author}`);
    expect(Object.fromEntries(calls.find((c) => c.path === "/v1/account_links")!.params)).toEqual({ account: "acct_test123", type: "account_onboarding", refresh_url: urls.refreshUrl, return_url: urls.returnUrl });
    expect(await payoutsView(deps, author)).toMatchObject({ provider: "stripe", mode: "sandbox", account: { status: "pending", requirements: ["individual.verification.document"] }, canRequest: false });

    ready = true;
    expect(await refreshAccount(deps, author)).toMatchObject({ account: { status: "active", payoutsEnabled: true }, canRequest: true, available: { minor: 5_500 } });

    const paid = await requestPayout(deps, { userId: author, idempotencyKey: "stripe-payout-1" });
    expect(paid.status).toBe("paid");
    const transfer = calls.find((c) => c.path === "/v1/transfers")!;
    expect(Object.fromEntries(transfer.params)).toMatchObject({ amount: "5500", currency: "usd", destination: "acct_test123", "metadata[payout_id]": paid.id, transfer_group: `payout_${paid.id}` });
    expect(transfer.idem).toBe(`payout:${paid.id}`);

    // Stripe takes the transfer back: the payout is returned and the amount is back in the balance.
    expect(await onTransferReversed(db, { id: "tr_test123", amount: 5_500, amount_reversed: 5_500 })).toBe(true);
    expect((await payoutsView(deps, author)).payouts[0]).toMatchObject({ id: paid.id, status: "returned" });
    expect(await payoutBalance(db, author)).toBe(5_500);
    expect(await onTransferReversed(db, { id: "tr_test123", amount: 5_500, amount_reversed: 5_500 })).toBe(false);
  });
});
