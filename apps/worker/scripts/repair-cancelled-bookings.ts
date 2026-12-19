/**
 * Takes the bookings of cancelled checkout items back off a trip, through the engine's `booking_remove` (the same code
 * path cancelOrder now runs), for orders cancelled before cancelling did that itself. Only items that are cancelled
 * and still marked as attached are touched; nothing is refunded again.
 *
 *   pnpm --filter @trip/worker exec tsx --env-file=../../.env.local scripts/repair-cancelled-bookings.ts <tripId>
 */
import { cancelOrder, engineBookingHooks, type CheckoutDeps } from "@trip/commerce";
import { createDb, engine } from "@trip/engine";

const tripId = process.argv[2] ?? "";
if (!/^[0-9a-f-]{36}$/i.test(tripId)) {
  console.error("usage: repair-cancelled-bookings.ts <tripId>");
  process.exit(2);
}

const db = createDb();
try {
  const [trip] = await db<{ owner_id: string; status: string }[]>`select owner_id, status from trips where id = ${tripId}`;
  if (!trip) throw new Error("trip not found");
  const progress = async (): Promise<string> => {
    const d = await engine.getDossier(db, { tripId, userId: trip.owner_id });
    const p = d?.bookingProgress;
    return `${d?.status ?? "?"}, ${p ? `${p.booked} of ${p.total} booked` : "no progress"}, ${(d?.bookings ?? []).length} booking record(s)`;
  };
  console.log(`before: ${await progress()}`);
  const orders = await db<{ id: string }[]>`
    select distinct o.id from orders o join order_items i on i.order_id = o.id
    where o.trip_id = ${tripId} and o.user_id = ${trip.owner_id} and i.status = 'cancelled' and i.attached and i.kind <> 'koolee'`;
  const deps: CheckoutDeps = { db, ...engineBookingHooks(engine, db) };
  for (const o of orders) {
    const view = await cancelOrder(deps, { orderId: o.id, userId: trip.owner_id });
    console.log(`order ${o.id}: ${view.status}; still attached after cancel: ${view.items.filter((i) => i.status === "cancelled" && i.attached).length}`);
  }
  if (orders.length === 0) console.log("no cancelled items still attached");
  console.log(`after: ${await progress()}`);
} finally {
  await db.end();
}
