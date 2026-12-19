import { DayPlan, FlightData, RouteData, StayData } from "@trip/protocol";
import type { Dossier, PricedKind } from "@trip/protocol";
import { airportOf } from "@trip/knowledge";
import { normCurrency, toMinor } from "./money";

/*
 * Reading a trip's dossier for commerce: what is priced (flights, stays, activities), when each stay is, and how the
 * traveler leaves. The plan parts are stored loosely typed, so each is parsed and anything malformed is skipped.
 */

export type PlanDossier = Pick<Dossier, "tripId" | "title" | "version" | "lockedAt" | "brief" | "route" | "flights" | "stays" | "days" | "budget"> & Partial<Pick<Dossier, "status" | "bookables" | "bookings">>;

export function readRoute(d: Pick<Dossier, "route">): RouteData | null {
  const r = RouteData.safeParse(d.route);
  return r.success ? r.data : null;
}
export function readStays(d: Pick<Dossier, "stays">): StayData[] {
  return d.stays.flatMap((x) => { const r = StayData.safeParse(x); return r.success ? [r.data] : []; });
}
export function readDays(d: Pick<Dossier, "days">): DayPlan[] {
  return d.days.flatMap((x) => { const r = DayPlan.safeParse(x); return r.success ? [r.data] : []; });
}
export function readFlights(d: Pick<Dossier, "flights">): FlightData | null {
  const r = FlightData.safeParse(d.flights);
  return r.success ? r.data : null;
}

export const partyOf = (d: Pick<Dossier, "brief">): number => Math.max(1, d.brief.travelers.adults + d.brief.travelers.children);
export const roomsOf = (d: Pick<Dossier, "brief">): number => Math.max(1, Math.ceil(d.brief.travelers.adults / 2));

const isIsoDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
export function addDays(date: string, n: number): string {
  const t = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}
export const diffDays = (a: string, b: string): number =>
  Math.round((Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, Number(b.slice(8, 10))) - Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)) - 1, Number(a.slice(8, 10)))) / 86_400_000);

/** Check-in and check-out of one base: the trip's start plus the nights of the bases before it (the engine's rule). */
export function stayWindow(d: Pick<Dossier, "brief" | "route">, baseId: string): { checkIn: string; checkOut: string; nights: number; baseName: string } | null {
  const route = readRoute(d);
  const start = d.brief.dates.start;
  if (!route || !isIsoDate(start)) return null;
  let offset = 0;
  for (const b of route.bases) {
    if (b.id === baseId) return { checkIn: addDays(start, offset), checkOut: addDays(start, offset + b.nights), nights: b.nights, baseName: b.name };
    offset += b.nights;
  }
  return null;
}

export interface StayDetails { kind: "stay"; baseId: string; baseName: string | null; name: string; area: string; lat: number; lng: number; placeId: string | null; checkIn: string | null; checkOut: string | null; adults: number; children: number; rooms: number; country: string | null; /** ISO-2, from the route's arrival airport. */ countryCode: string | null }
export interface FlightDetails { kind: "flight"; from: string; to: string; departLocal: string | null; returnFrom: string; returnTo: string; returnLocal: string | null; airline: string | null; mode: string; adults: number; children: number }
export interface ActivityDetails { kind: "activity"; activityId: string; name: string; date: string | null; dayIndex: number; lat: number | null; lng: number | null; baseId: string; baseName: string | null }
export type ItemDetails = StayDetails | FlightDetails | ActivityDetails;

/** One priced thing in a plan. Amounts are the party's total, in the trip's currency, as the trip's budget shows it. */
export interface PlanItem {
  /** "flights", "stay:<baseId>", "activity:<activityId>". */
  itemRef: string;
  kind: PricedKind;
  slotId: string;
  activityId: string | null;
  label: string;
  amountMinor: number;
  currency: string;
  nights: number | null;
  freshness: string | null;
  details: ItemDetails;
}

const lineFor = (d: Pick<Dossier, "budget">, slotId: string): { amount: number; freshness: string } | null => {
  const l = d.budget.lines.find((x) => x.slotId === slotId);
  return l ? { amount: l.amount, freshness: l.freshness } : null;
};

/** Every priced item of the plan: the flights, each stay, and each activity that has a cost. */
export function planItems(d: PlanDossier): PlanItem[] {
  const currency = normCurrency(d.budget.currency);
  const route = readRoute(d);
  const baseName = (id: string): string | null => route?.bases.find((b) => b.id === id)?.name ?? null;
  const { adults, children } = d.brief.travelers;
  const out: PlanItem[] = [];

  const f = readFlights(d);
  if (f) {
    const line = lineFor(d, "flights");
    const party = partyOf(d);
    const amount = line?.amount ?? (f.price.basis === "per_person" ? f.price.amount * party : f.price.amount);
    if (amount > 0) {
      const mode = f.outbound.mode ?? "flight";
      out.push({
        itemRef: "flights", kind: "flight", slotId: "flights", activityId: null,
        label: mode === "flight" ? `Flights ${f.outbound.from} to ${f.outbound.to}` : `${mode[0]!.toUpperCase()}${mode.slice(1)} ${f.outbound.from} to ${f.outbound.to}`,
        amountMinor: toMinor(amount, currency), currency, nights: null, freshness: line?.freshness ?? f.price.freshness,
        details: { kind: "flight", from: f.outbound.from, to: f.outbound.to, departLocal: f.outbound.departLocal, returnFrom: f.inbound.from, returnTo: f.inbound.to, returnLocal: f.inbound.departLocal, airline: f.outbound.airline, mode, adults, children },
      });
    }
  }

  for (const s of readStays(d)) {
    const slotId = `stay:${s.baseId}`;
    const w = stayWindow(d, s.baseId);
    const nights = w?.nights ?? null;
    const line = lineFor(d, slotId);
    const rooms = roomsOf(d);
    const fallback = s.price.basis === "total" ? s.price.amount : s.price.basis === "per_person" ? s.price.amount * Math.max(1, adults) * Math.max(1, nights ?? 1) : s.price.amount * Math.max(1, nights ?? 1) * rooms;
    const amount = line?.amount ?? fallback;
    if (!(amount > 0)) continue;
    out.push({
      itemRef: slotId, kind: "stay", slotId, activityId: null, label: s.name,
      amountMinor: toMinor(amount, currency), currency, nights, freshness: line?.freshness ?? s.price.freshness,
      details: { kind: "stay", baseId: s.baseId, baseName: w?.baseName ?? baseName(s.baseId), name: s.name, area: s.area, lat: s.lat, lng: s.lng, placeId: s.placeId, checkIn: w?.checkIn ?? null, checkOut: w?.checkOut ?? null, adults, children, rooms, country: d.brief.destination?.country ?? null, countryCode: airportOf(route?.entryAirport)?.country ?? null },
    });
  }

  const seen = new Set<string>();
  for (const day of readDays(d)) {
    for (const it of day.items) {
      if (it.type !== "activity" && it.type !== "anchor") continue;
      if (!it.activityId || seen.has(it.activityId) || !(typeof it.cost === "number" && it.cost > 0)) continue;
      seen.add(it.activityId);
      out.push({
        itemRef: `activity:${it.activityId}`, kind: "activity", slotId: "days", activityId: it.activityId, label: it.title,
        amountMinor: toMinor(it.cost, currency), currency, nights: null, freshness: "estimate",
        details: { kind: "activity", activityId: it.activityId, name: it.title, date: isIsoDate(day.date) ? day.date : null, dayIndex: day.index, lat: it.lat, lng: it.lng, baseId: day.baseId, baseName: baseName(day.baseId) },
      });
    }
  }
  return out;
}

/** Item refs that already carry a booking on the trip. */
export function bookedRefs(d: Pick<Dossier, "bookables">): Set<string> {
  const out = new Set<string>();
  for (const b of d.bookables ?? []) {
    if (!b.booked) continue;
    out.add(b.kind === "flight" ? "flights" : b.kind === "stay" ? b.slotId : `activity:${b.itemId ?? ""}`);
  }
  return out;
}

/** Every activity in the day plan (priced or not), once, in day order: what activity links are made for. */
export function planActivities(d: PlanDossier): ActivityDetails[] {
  const route = readRoute(d);
  const seen = new Set<string>();
  const out: ActivityDetails[] = [];
  for (const day of readDays(d)) {
    for (const it of day.items) {
      if ((it.type !== "activity" && it.type !== "anchor") || !it.activityId || seen.has(it.activityId)) continue;
      seen.add(it.activityId);
      out.push({ kind: "activity", activityId: it.activityId, name: it.title, date: isIsoDate(day.date) ? day.date : null, dayIndex: day.index, lat: it.lat, lng: it.lng, baseId: day.baseId, baseName: route?.bases.find((b) => b.id === day.baseId)?.name ?? null });
    }
  }
  return out;
}

/** "Lisbon", "Vietnam": where the trip goes, for search queries. */
export function destinationName(d: Pick<Dossier, "brief" | "route" | "title">): string {
  const q = d.brief.destination?.query?.trim();
  if (q) return q.split(",")[0]!.replace(/\b(trip|holiday|vacation)\b/gi, "").trim() || q;
  return readRoute(d)?.bases[0]?.name ?? d.title;
}

/** The way out: departure airport, local date and time, and whether it is a flight. */
export function departure(d: Pick<Dossier, "brief" | "flights">): { airport: string | null; date: string | null; time: string | null; flight: boolean; airline: string | null } {
  const f = readFlights(d);
  const local = f?.outbound.departLocal ?? null;
  const date = local && /^\d{4}-\d{2}-\d{2}/.test(local) ? local.slice(0, 10) : (isIsoDate(d.brief.dates.start) ? d.brief.dates.start : null);
  const time = local && /T\d{2}:\d{2}/.test(local) ? local.slice(11, 16) : null;
  const airport = (f?.outbound.from ?? d.brief.origin?.airport ?? null)?.trim().toUpperCase() || null;
  return { airport, date, time, flight: f ? (f.outbound.mode ?? "flight") === "flight" : false, airline: f?.outbound.airline ?? null };
}
