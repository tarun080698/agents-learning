import "./setup";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { Dossier } from "@trip/protocol";
import { cancelOrder, createQuote, engineBookingHooks, holdOrder, payOrder, type CheckoutDeps, type EngineBookings, type MockBehavior } from "../src/index";
import { cleanup, createDb, makeTrip, makeUser } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

const MOCK: MockBehavior = { sellOutRate: 0, drift: 0.05 };
const holder = { firstName: "Ana", lastName: "Silva", email: "ana@trip.local" };

/**
 * Stands in for the engine's booking path: `booking_mark` stores one booking per slot (a newer one replaces it),
 * `booking_remove` takes one off by id, and the dossier's bookables say which slots are booked, as the engine's do.
 */
function fakeEngine(base: Dossier, o: { refuseRemove?: () => boolean } = {}) {
  let bookings: { id: string; slotId: string; itemId: string | null; booking: { confirmationCode: string | null } }[] = [];
  const actions: string[] = [];
  const engine: EngineBookings = {
    async dispatch(_db, { action }) {
      if (action.type === "booking_mark") {
        if (!(base.bookables ?? []).some((b) => b.slotId === action.slotId)) return { ok: false, error: "That part of the plan is not something to book yet." };
        bookings = bookings.filter((b) => !(b.slotId === action.slotId && b.itemId === (action.itemId ?? null)));
        bookings.push({ id: randomUUID(), slotId: action.slotId, itemId: action.itemId ?? null, booking: { confirmationCode: action.code ?? null } });
      } else {
        if (o.refuseRemove?.()) return { ok: false, error: "busy" };
        if (!bookings.some((b) => b.id === action.bookingId)) return { ok: false, error: "That booking is not on this trip." };
        bookings = bookings.filter((b) => b.id !== action.bookingId);
      }
      actions.push(action.type);
      return { ok: true, seq: actions.length };
    },
    async getDossier() {
      return { bookings };
    },
  };
  const dossier = (): Dossier => ({ ...base, bookables: (base.bookables ?? []).map((b) => ({ ...b, booked: bookings.some((x) => x.slotId === b.slotId) })) });
  return { engine, dossier, actions, booked: () => bookings.map((b) => b.slotId).sort() };
}

async function paidTrip(mock: MockBehavior = MOCK, o: { refuseRemove?: () => boolean } = {}) {
  const user = await makeUser(db);
  const trip = await makeTrip(db, user);
  const fake = fakeEngine(trip.dossier, o);
  const deps: CheckoutDeps = { db, env: {}, mock, ...engineBookingHooks(fake.engine, db) };
  const quoted = await createQuote(deps, { tripId: trip.id, userId: user, dossier: fake.dossier() });
  await holdOrder(deps, { orderId: quoted.id, userId: user });
  const paid = await payOrder(deps, { orderId: quoted.id, userId: user, holder });
  return { user, trip, fake, deps, quoted, paid };
}

describe("cancelling a paid order", () => {
  it("takes its bookings off the trip through the engine, and a new quote offers the same stays again", async () => {
    const { user, trip, fake, deps, quoted, paid } = await paidTrip();
    expect(paid.status).toBe("confirmed");
    expect(fake.booked()).toEqual(["stay:alfama", "stay:cascais"]);
    expect(fake.dossier().bookables!.every((b) => b.slotId === "flights" || b.booked)).toBe(true);
    await expect(createQuote(deps, { tripId: trip.id, userId: user, dossier: fake.dossier() })).rejects.toMatchObject({ code: "nothing_to_book" });

    const cancelled = await cancelOrder(deps, { orderId: quoted.id, userId: user });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.totals.refunded.minor).toBe(cancelled.totals.captured.minor);
    expect(cancelled.items.filter((i) => i.kind === "stay").every((i) => i.status === "cancelled" && !i.attached)).toBe(true);
    expect(fake.booked()).toEqual([]);
    expect(fake.actions.filter((a) => a === "booking_remove")).toHaveLength(2);

    const again = await createQuote(deps, { tripId: trip.id, userId: user, dossier: fake.dossier() });
    expect(again.items.map((i) => i.itemRef).sort()).toEqual(quoted.items.map((i) => i.itemRef).sort());
    expect(again.totals.charge.minor).toBe(quoted.totals.charge.minor);
  });

  it("removes only the cancelled item's booking when the hotel refuses to cancel the other one", async () => {
    const { user, trip, fake, deps, quoted, paid } = await paidTrip({ ...MOCK, failCancel: ["stay:cascais"] });
    const alfama = paid.items.find((i) => i.itemRef === "stay:alfama")!;

    const after = await cancelOrder(deps, { orderId: quoted.id, userId: user });
    // One item still confirmed: the order stays confirmed, only Alfama was refunded and taken off the trip.
    expect(after.status).toBe("confirmed");
    expect(after.items.find((i) => i.itemRef === "stay:alfama")).toMatchObject({ status: "cancelled", attached: false });
    expect(after.items.find((i) => i.itemRef === "stay:cascais")).toMatchObject({ status: "confirmed", attached: true, error: expect.stringContaining("would not cancel") });
    expect(after.totals.refunded.minor).toBe(alfama.price.minor);
    expect(fake.booked()).toEqual(["stay:cascais"]);

    const again = await createQuote(deps, { tripId: trip.id, userId: user, dossier: fake.dossier() });
    expect(again.items.map((i) => i.itemRef)).toEqual(["stay:alfama"]);
  });

  it("finishes taking the bookings off when the order is cancelled again after the engine refused", async () => {
    let refuse = true;
    const { user, fake, deps, quoted } = await paidTrip(MOCK, { refuseRemove: () => refuse });
    const first = await cancelOrder(deps, { orderId: quoted.id, userId: user });
    expect(first.status).toBe("cancelled");
    expect(first.items.filter((i) => i.kind === "stay").every((i) => i.attached)).toBe(true);
    expect(fake.booked()).toEqual(["stay:alfama", "stay:cascais"]);
    const events = await db<{ type: string }[]>`select type from order_events where order_id = ${quoted.id} and type = 'detach_failed'`;
    expect(events).toHaveLength(2);

    refuse = false;
    const second = await cancelOrder(deps, { orderId: quoted.id, userId: user });
    expect(second.items.filter((i) => i.kind === "stay").every((i) => i.status === "cancelled" && !i.attached)).toBe(true);
    expect(fake.booked()).toEqual([]);
    // Refunds are not repeated.
    expect(second.totals.refunded.minor).toBe(first.totals.refunded.minor);
  });
});
