import "./setup";
import { afterAll, describe, expect, it } from "vitest";
import { cancelOrder, createQuote, holdOrder, payOrder, settleShare, splitShares, tripSplits, type CheckoutDeps, type MockBehavior } from "../src/index";
import { cleanup, createDb, makeTrip, makeUser } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

const MOCK: MockBehavior = { sellOutRate: 0, drift: 0 };
const holder = { firstName: "Ana", lastName: "Silva", email: "ana@trip.local" };

async function groupTrip(weights: number[] = [1, 1, 1]) {
  const organizer = await makeUser(db);
  const members = [] as string[];
  for (let i = 1; i < weights.length; i += 1) members.push(await makeUser(db));
  const trip = await makeTrip(db, organizer);
  const everyone = [organizer, ...members];
  for (const [i, user] of everyone.entries()) {
    await db`insert into profiles (user_id, handle, display_name) values (${user}, ${`c_${user.replace(/-/g, "").slice(0, 12)}`}, ${i === 0 ? "Olga" : `Member ${i}`}) on conflict do nothing`;
    await db`insert into trip_members (trip_id, user_id, role, share_weight) values (${trip.id}, ${user}, ${i === 0 ? "organizer" : "member"}, ${weights[i]!})`;
  }
  return { organizer, members, trip };
}

async function paid(organizer: string, trip: Awaited<ReturnType<typeof groupTrip>>["trip"]) {
  const deps: CheckoutDeps = { db, env: {}, mock: MOCK };
  const q = await createQuote(deps, { tripId: trip.id, userId: organizer, dossier: trip.dossier });
  await holdOrder(deps, { orderId: q.id, userId: organizer });
  return { deps, order: await payOrder(deps, { orderId: q.id, userId: organizer, holder }) };
}

describe("the group cost split", () => {
  it("splits by weight, rounding down, with the remainder on the organizer", () => {
    expect(splitShares(1_000, [{ userId: "a", weight: 1, organizer: true }, { userId: "b", weight: 1 }, { userId: "c", weight: 1 }])).toEqual([
      { userId: "a", amountMinor: 334 }, { userId: "b", amountMinor: 333 }, { userId: "c", amountMinor: 333 },
    ]);
    expect(splitShares(900, [{ userId: "a", weight: 1, organizer: true }, { userId: "b", weight: 2 }, { userId: "c", weight: 0 }])).toEqual([
      { userId: "a", amountMinor: 300 }, { userId: "b", amountMinor: 600 }, { userId: "c", amountMinor: 0 },
    ]);
  });

  it("records who owes the organizer what when a group order is paid, and tells the members", async () => {
    const { organizer, members, trip } = await groupTrip();
    const { order } = await paid(organizer, trip);
    expect(order.totals.captured.minor).toBe(90_000);
    const [split] = await tripSplits(db, { tripId: trip.id, userId: organizer });
    expect(split).toMatchObject({ orderId: order.id, total: { minor: 90_000 }, outstanding: { minor: 60_000 }, you: { role: "organizer" }, note: expect.stringContaining("doesn't move money") });
    expect(split!.shares.map((s) => [s.role, s.name, s.amount.minor, s.status])).toEqual([
      ["organizer", "Olga", 30_000, "organizer"], ["member", "Member 1", 30_000, "owed"], ["member", "Member 2", 30_000, "owed"],
    ]);
    const texts = (await db<{ data: { text: string } }[]>`select data from notifications where user_id = ${members[0]!} and kind = 'settlement'`).map((r) => r.data.text);
    expect(texts).toEqual(["Olga booked Lisbon and the coast. Your share is $300: pay Olga back directly, then mark it paid."]);
    // A member sees the split too; someone outside the group does not.
    expect((await tripSplits(db, { tripId: trip.id, userId: members[1]! }))[0]!.you.role).toBe("member");
    await expect(tripSplits(db, { tripId: trip.id, userId: await makeUser(db) })).rejects.toMatchObject({ status: 404 });
  });

  it("lets a member mark their share paid and the organizer confirm it, and nobody else", async () => {
    const { organizer, members, trip } = await groupTrip();
    const { order } = await paid(organizer, trip);
    const [m1, m2] = members as [string, string];
    await expect(settleShare(db, { orderId: order.id, userId: m1, request: { action: "paid", userId: m2 } })).rejects.toMatchObject({ code: "forbidden" });
    await expect(settleShare(db, { orderId: order.id, userId: m1, request: { action: "confirm", userId: m1 } })).rejects.toMatchObject({ code: "forbidden" });

    const marked = await settleShare(db, { orderId: order.id, userId: m1, request: { action: "paid" } });
    expect(marked.shares.find((s) => s.userId === m1)).toMatchObject({ status: "marked_paid", markedAt: expect.any(String) });
    const confirmed = await settleShare(db, { orderId: order.id, userId: organizer, request: { action: "confirm", userId: m1 } });
    expect(confirmed.shares.find((s) => s.userId === m1)).toMatchObject({ status: "confirmed", confirmedAt: expect.any(String) });
    expect(confirmed.outstanding.minor).toBe(30_000);
    const waived = await settleShare(db, { orderId: order.id, userId: organizer, request: { action: "waive", userId: m2 } });
    expect(waived.outstanding.minor).toBe(0);
    await expect(settleShare(db, { orderId: order.id, userId: m2, request: { action: "paid" } })).rejects.toMatchObject({ code: "bad_state" });
    const organizerTexts = (await db<{ data: { text: string } }[]>`select data from notifications where user_id = ${organizer} and kind = 'settlement'`).map((r) => r.data.text);
    expect(organizerTexts).toEqual(["Member 1 says they paid you back $300 for Lisbon and the coast. Confirm it when you have it."]);
  });

  it("voids the shares when the booking is cancelled", async () => {
    const { organizer, trip } = await groupTrip([1, 1]);
    const { deps, order } = await paid(organizer, trip);
    await cancelOrder(deps, { orderId: order.id, userId: organizer });
    const [split] = await tripSplits(db, { tripId: trip.id, userId: organizer });
    expect(split!.shares.every((s) => s.status === "void")).toBe(true);
    expect(split!.outstanding.minor).toBe(0);
  });

  it("records nothing for a trip with one traveler", async () => {
    const solo = await makeUser(db);
    const trip = await makeTrip(db, solo);
    await paid(solo, trip);
    expect(await tripSplits(db, { tripId: trip.id, userId: solo })).toEqual([]);
  });
});
