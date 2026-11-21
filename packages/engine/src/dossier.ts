import { DayPlan, Dossier } from "@trip/protocol";
import { z } from "zod";
import { buildIcs } from "./algos";
import type { Db } from "./contracts";
import { displayOf } from "./fx";
import { BookingRecord } from "@trip/protocol";
import { statusFor, tripEnd } from "./lifecycle";
import { ownerDossier } from "./lock";
import { snapshot } from "./tick";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string): boolean => UUID.test(v);

/** Owner view: the dossier for the trip as it stands now (also before locking, as a preview). */
export async function getDossier(db: Db, args: { tripId: string; userId: string }): Promise<Dossier | null> {
  if (!isUuid(args.tripId)) return null;
  const s = await snapshot(db, args.tripId);
  if (!s || s.trip.ownerId !== args.userId) return null;
  return ownerDossier(s);
}

/** Public share page: only locked trips, and always the snapshot taken at the last lock (stable while amending). */
export async function getSharedDossier(db: Db, args: { shareToken: string }): Promise<Dossier | null> {
  if (!args.shareToken || args.shareToken.length < 8) return null;
  const rows = await db`
    select e.payload, t.brief->'budget' as budget, t.next_action->'fx' as fx, t.status, t.brief->'dates' as dates, t.brief->'nights' as nights,
      t.next_action->'bookings' as bookings, t.next_action->'bookingProgress' as booking_progress, t.next_action->'debrief'->>'returnedAt' as returned_at from trips t
    join trip_events e on e.trip_id = t.id and e.type = 'trip.locked'
    where t.share_token = ${args.shareToken} and t.version > 0 and t.status in ('ready', 'booked', 'traveling', 'completed')
    order by e.seq desc limit 1`;
  const payload = rows[0]?.payload as { dossier?: unknown } | undefined;
  const parsed = Dossier.safeParse(payload?.dossier);
  if (!parsed.success) return null;
  // The plan is the snapshot; the currency it is shown in is today's choice (changing it never re-locks anything).
  const budgetNow = (rows[0]?.budget ?? null) as { currency?: string; displayCurrency?: string | null } | null;
  const display = budgetNow ? displayOf({ currency: budgetNow.currency ?? "USD", displayCurrency: budgetNow.displayCurrency ?? null }, (rows[0]?.fx ?? null) as { currency: string; rate: number; asOf: string } | null) : null;
  const base = budgetNow ? { ...parsed.data, budget: { ...parsed.data.budget, display } } : parsed.data;
  const d = { ...base, ...sharedAfterPlan(rows[0] as Record<string, unknown>) };
  // Snapshots are stored without the calendar text; it is derived from the snapshot's own days.
  if (d.ics) return d;
  const days = z.array(DayPlan).safeParse(d.days);
  return { ...d, ics: days.success ? buildIcs({ tripId: d.tripId, title: d.title, version: d.version, lockedAt: d.lockedAt, days: days.data }) : "" };
}

/**
 * What the public page may know about life after the lock: the status and which items are booked. Confirmation codes,
 * traveler names, prices paid, addresses and files never leave the owner's view.
 */
function sharedAfterPlan(row: Record<string, unknown>): Pick<Dossier, "status" | "bookings" | "bookingProgress"> {
  const dates = (row.dates ?? {}) as { start?: string | null; end?: string | null };
  const progress = (row.booking_progress ?? {}) as { booked?: number; total?: number };
  const booked = Number(progress.booked ?? 0);
  const total = Number(progress.total ?? 0);
  const status = statusFor({
    status: row.status as Dossier["status"] & string, start: dates.start ?? null, end: tripEnd({ dates: { start: dates.start ?? null, end: dates.end ?? null }, nights: typeof row.nights === "number" ? row.nights : null }),
    booked, total, returned: Boolean(row.returned_at), today: new Date().toISOString().slice(0, 10),
  });
  const parsed = z.array(BookingRecord).safeParse(row.bookings ?? []);
  const bookings = (parsed.success ? parsed.data : []).filter((b) => b.status === "attached").map((b) => ({
    ...b, mismatches: [], fileId: null, fileName: null,
    booking: { ...b.booking, confirmationCode: null, travelerNames: [], pricePaid: null, currency: null, address: null, cancellation: null },
  }));
  return { status, bookings, bookingProgress: { booked, total } };
}
