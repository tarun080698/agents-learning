import { ChecklistItem, DayPlan, DaysData, DiningData, DiningPick, FlightData, LogisticsData, RouteData, StayData, type SignatureDish, type Bookable, type Booking, type BookingRecord, type Dossier, type MapFeature } from "@trip/protocol";
import { dateRange, money } from "./format";
import type { z } from "zod";

/**
 * The dossier contract leaves route / flights / stays / days / dining / logistics as `unknown` (they are built
 * from the ledger). This reads them defensively: bare option data, or a whole option with `.data`, or a wrapper.
 */
export interface DossierModel {
  route: RouteData | null;
  flights: FlightData | null;
  stays: StayData[];
  days: DayPlan[];
  dining: DiningPick[];
  /** "Dishes to try", when the dossier carries the dining option whole (older dossiers list only the picks). */
  dishes: SignatureDish[];
  logistics: ChecklistItem[];
}

function unwrap(x: unknown): unknown {
  if (x && typeof x === "object" && "data" in x && (x as { data: unknown }).data && typeof (x as { data: unknown }).data === "object") return (x as { data: unknown }).data;
  return x;
}

function one<S extends z.ZodType>(schema: S, x: unknown): z.output<S> | null {
  if (x == null) return null;
  const direct = schema.safeParse(x);
  if (direct.success) return direct.data;
  const inner = schema.safeParse(unwrap(x));
  return inner.success ? inner.data : null;
}

function many<S extends z.ZodType>(schema: S, list: unknown[]): z.output<S>[] {
  const out: z.output<S>[] = [];
  for (const x of list) {
    const v = one(schema, x);
    if (v != null) out.push(v);
  }
  return out;
}

export function readDossier(d: Dossier): DossierModel {
  let days = many(DayPlan, d.days);
  if (days.length === 0) for (const x of d.days) { const w = one(DaysData, x); if (w) days = days.concat(w.days); }
  let dining = many(DiningPick, d.dining);
  let dishes: SignatureDish[] = [];
  if (dining.length === 0) for (const x of d.dining) { const w = one(DiningData, x); if (w) { dining = dining.concat(w.picks); dishes = dishes.concat(w.signatureDishes ?? []); } }
  let logistics = many(ChecklistItem, d.logistics);
  if (logistics.length === 0) for (const x of d.logistics) { const w = one(LogisticsData, x); if (w) logistics = logistics.concat(w.items); }
  return {
    route: one(RouteData, d.route),
    flights: one(FlightData, d.flights),
    stays: many(StayData, d.stays),
    days: [...days].sort((a, b) => a.index - b.index),
    dining, dishes, logistics,
  };
}

/** Map features for a locked plan: bases, stays, each day's stops and path. */
export function dossierMap(m: DossierModel): MapFeature[] {
  const out: MapFeature[] = [];
  for (const b of m.route?.bases ?? []) out.push({ kind: "pin", id: `base-${b.id}`, role: "base", label: b.name, lat: b.lat, lng: b.lng, dayIndex: null, optionId: null });
  for (const s of m.stays) out.push({ kind: "pin", id: `stay-${s.baseId}-${s.name}`, role: "stay", label: s.name, lat: s.lat, lng: s.lng, dayIndex: null, optionId: null });
  for (const day of m.days) {
    const pts: { lat: number; lng: number }[] = [];
    for (const it of day.items) {
      if (it.lat == null || it.lng == null) continue;
      pts.push({ lat: it.lat, lng: it.lng });
      if (it.type === "activity" || it.type === "anchor") out.push({ kind: "pin", id: `it-${day.index}-${it.id}`, role: "activity", label: it.title, lat: it.lat, lng: it.lng, dayIndex: day.index, optionId: null });
    }
    if (pts.length > 1) out.push({ kind: "path", id: `day-${day.index}`, role: "day", dayIndex: day.index, points: pts });
  }
  return out;
}

/* ------------------------------------------------------------------ bookings */

/** What a booking says, as label and value lines in reading order. Only what the confirmation actually stated. */
export function bookingFacts(b: Booking): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const add = (label: string, value: string | null | undefined): void => { if (value && value.trim()) out.push({ label, value: value.trim() }); };
  add("Provider", b.provider);
  add("Confirmation", b.confirmationCode);
  const dates = dateRange(b.startDate, b.endDate && b.endDate !== b.startDate ? b.endDate : null);
  const times = [b.startTime, b.endTime].filter(Boolean).join(" – ");
  add(b.kind === "stay" ? "Check-in and check-out" : "Dates", [dates, times].filter(Boolean).join(" · "));
  const route = b.fromAirport && b.toAirport ? `${b.fromAirport} → ${b.toAirport}` : (b.fromAirport ?? b.toAirport);
  add(b.flightNumbers.length === 1 ? "Flight" : "Flights", [route, b.flightNumbers.join(", ")].filter(Boolean).join(" · "));
  add(b.kind === "stay" ? "Property" : b.kind === "flight" ? "Booked as" : "Activity", b.propertyName);
  add("Address", b.address);
  if (b.pricePaid != null && Number.isFinite(b.pricePaid)) add("Paid", b.currency ? money(b.pricePaid, b.currency, { cents: !Number.isInteger(b.pricePaid) }) : String(b.pricePaid));
  add("Cancellation", b.cancellation);
  add(b.travelerNames.length === 1 ? "Traveler" : "Travelers", b.travelerNames.join(", "));
  return out;
}

export interface BookableRow { bookable: Bookable; /** The booking attached to it, if any. */ attached: BookingRecord | null; /** Confirmations that did not match and wait for an answer. */ review: BookingRecord[] }

const sameItem = (r: { slotId: string; itemId?: string | null }, b: { slotId: string; itemId?: string | null }): boolean => r.slotId === b.slotId && (r.itemId ?? null) === (b.itemId ?? null);

/**
 * The Booking list: what must be booked first, then what is merely worth booking, each with its records.
 * `orphans` are records whose item is no longer in the plan (shown so they can still be answered or removed).
 */
export function bookingRows(bookables: Bookable[], bookings: BookingRecord[]): { required: BookableRow[]; optional: BookableRow[]; orphans: BookingRecord[] } {
  const row = (bookable: Bookable): BookableRow => ({
    bookable,
    attached: bookings.find((r) => r.status === "attached" && sameItem(r, bookable)) ?? null,
    review: bookings.filter((r) => r.status === "needs_review" && sameItem(r, bookable)),
  });
  return {
    required: bookables.filter((b) => b.required).map(row),
    optional: bookables.filter((b) => !b.required).map(row),
    orphans: bookings.filter((r) => !bookables.some((b) => sameItem(r, b))),
  };
}
