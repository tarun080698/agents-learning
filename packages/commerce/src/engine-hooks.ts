import type { CheckoutDeps } from "./checkout";
import type { Db } from "./db";

/*
 * Bookings go onto the trip, and come off it, only through the engine's public actions: `booking_mark` when checkout
 * confirms an item, `booking_remove` when it is cancelled. Commerce does not depend on @trip/engine, so the engine is
 * passed in (the web's engine, or the worker's in a script); only the two calls below are used.
 */

type BookingAction =
  | { type: "booking_mark"; slotId: string; itemId?: string; code?: string; provider?: string }
  | { type: "booking_remove"; bookingId: string };

export interface EngineBookings {
  dispatch(db: Db, args: { tripId: string; userId: string; action: BookingAction }): Promise<{ ok: true; seq: number } | { ok: false; error: string }>;
  getDossier(db: Db, args: { tripId: string; userId: string }): Promise<{ bookings?: { id: string; slotId: string; itemId?: string | null; booking: { confirmationCode?: string | null } }[] } | null>;
}

/** The checkout's `attachBooking` and `detachBooking`, through the engine. */
export function engineBookingHooks(engine: EngineBookings, db: Db): Pick<CheckoutDeps, "attachBooking" | "detachBooking"> {
  return {
    attachBooking: async (a) => {
      const r = await engine.dispatch(db, {
        tripId: a.tripId, userId: a.userId,
        action: { type: "booking_mark", slotId: a.slotId, ...(a.itemId ? { itemId: a.itemId } : {}), code: a.code.slice(0, 80), provider: a.provider.slice(0, 120) },
      });
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    },
    // The booking checkout attached: same slot, item and confirmation code. Already gone (the traveler removed or
    // replaced it) counts as done.
    detachBooking: async (a) => {
      const dossier = await engine.getDossier(db, { tripId: a.tripId, userId: a.userId });
      if (!dossier) return { ok: false, error: "trip not found" };
      const code = a.code.slice(0, 80);
      const matches = (dossier.bookings ?? []).filter((b) => b.slotId === a.slotId && (b.itemId ?? null) === (a.itemId ?? null) && (b.booking.confirmationCode ?? "") === code);
      for (const b of matches) {
        const r = await engine.dispatch(db, { tripId: a.tripId, userId: a.userId, action: { type: "booking_remove", bookingId: b.id } });
        if (!r.ok) return { ok: false, error: r.error };
      }
      return { ok: true };
    },
  };
}
