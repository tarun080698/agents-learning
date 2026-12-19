import { DayPlan, DiningPick, FlightData, RouteData, StayData } from "@trip/protocol";
import type { BookingRecord, Dossier, Moment, PostSummary, SpendLine, VerifiedLevel } from "@trip/protocol";
import { airportOf } from "@trip/knowledge";
import { destinationKey, plural, titleCase } from "./text";

/* Reading the dossier: its plan parts are stored loosely typed, so each is parsed and anything malformed is skipped. */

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
export function readDining(d: Pick<Dossier, "dining">): DiningPick[] {
  return d.dining.flatMap((x) => { const r = DiningPick.safeParse(x); return r.success ? [r.data] : []; });
}
export function readFlights(d: Pick<Dossier, "flights">): FlightData | null {
  const r = FlightData.safeParse(d.flights);
  return r.success ? r.data : null;
}

export const partyOf = (d: Pick<Dossier, "brief">): number => Math.max(1, d.brief.travelers.adults + d.brief.travelers.children);

/** "Vietnam", "Lisbon": what the trip is called on a card. */
export function destinationLabel(d: Pick<Dossier, "brief" | "route" | "title">): string {
  const q = d.brief.destination?.query?.trim();
  if (q) return titleCase(q.split(",")[0]!.replace(/\b(trip|holiday|vacation)\b/gi, "").trim() || q);
  const route = readRoute(d);
  return route?.bases[0]?.name ?? d.title;
}

/** The airport (or city) the traveler leaves from. */
export function originOf(d: Pick<Dossier, "brief" | "flights">): string | null {
  const a = d.brief.origin?.airport?.trim().toUpperCase();
  if (a && /^[A-Z]{3}$/.test(a)) return a;
  const f = readFlights(d);
  return f?.outbound.from && /^[A-Z]{3}$/.test(f.outbound.from) ? f.outbound.from : null;
}

/** Bookings that count as proof: attached from a confirmation that matched the plan. */
export function verifiedBookings(bookings: readonly BookingRecord[] | undefined): BookingRecord[] {
  return (bookings ?? []).filter((b) => b.status === "attached" && b.source === "confirmation" && b.mismatches.length === 0);
}

/**
 * Planned (locked), Booked (every required item carries a booking) or Verified (booked, taken, and at least two
 * bookings checked against a confirmation).
 */
export function verifiedLevel(d: Pick<Dossier, "status" | "bookings" | "bookingProgress">): VerifiedLevel {
  const p = d.bookingProgress;
  const booked = p != null && p.total > 0 && p.booked >= p.total;
  if (!booked) return "planned";
  return d.status === "completed" && verifiedBookings(d.bookings).length >= 2 ? "verified" : "booked";
}

/** What the trip really cost the party: paid bookings in the trip's currency plus the author's spend log. Null without either. */
export function spentTotal(d: Pick<Dossier, "bookings" | "budget">, spend: readonly SpendLine[] = []): number | null {
  return spentOf(d, spend).total;
}

/** What the trip really cost and where the figure comes from (paid bookings, the author's log, or both). */
export function spentOf(d: Pick<Dossier, "bookings" | "budget">, spend: readonly SpendLine[] = []): { total: number | null; basis: "bookings" | "log" | "both" | null } {
  const currency = d.budget.currency;
  const paid = (d.bookings ?? []).filter((b) => b.status === "attached" && b.booking.pricePaid != null && (b.booking.currency ?? currency) === currency);
  if (paid.length === 0 && spend.length === 0) return { total: null, basis: null };
  const total = Math.round((paid.reduce((a, b) => a + (b.booking.pricePaid ?? 0), 0) + spend.reduce((a, s) => a + s.amount, 0)) * 100) / 100;
  return { total, basis: paid.length > 0 && spend.length > 0 ? "both" : paid.length > 0 ? "bookings" : "log" };
}

/** A trip title without the date the engine appends ("Central Vietnam · Dec 10–15" → "Central Vietnam"): cards show dates on their own line. */
export function cleanTitle(title: string): string {
  const t = title.replace(/\s+·\s+[A-Z][a-z]{2,8}\.?\s+\d{1,2}(\s*[–-]\s*([A-Z][a-z]{2,8}\.?\s+)?\d{1,2})?(,\s*\d{4})?\s*$/, "").trim();
  return t || title;
}

/** The home airport's coordinates, when the code is a known airport. */
function homeOf(code: string | null): { lat: number; lng: number } | null {
  const a = code ? airportOf(code) : null;
  return a && Number.isFinite(a.lat) && Number.isFinite(a.lng) ? { lat: a.lat, lng: a.lng } : null;
}

/** The feed card for a locked trip. Built in code; carries no booking code, traveler name or single price paid. */
export function buildSummary(d: Dossier, o: { spend?: readonly SpendLine[]; showSpent?: boolean } = {}): PostSummary {
  const route = readRoute(d);
  const stays = readStays(d);
  const days = readDays(d);
  const dining = readDining(d);
  const party = partyOf(d);
  const bases = (route?.bases ?? []).map((b) => ({ name: b.name, nights: b.nights, lat: b.lat, lng: b.lng }));
  const nights = d.brief.nights ?? (bases.length > 0 ? bases.reduce((a, b) => a + b.nights, 0) : Math.max(0, days.length - 1));
  const origin = originOf(d);
  const flights = readFlights(d);
  const way = d.way?.in.mode ?? (flights ? (flights.outbound.mode ?? "flight") : null);

  // The line drawn on a card: where the traveler arrives, each base in order, where they leave from.
  const path: { lat: number; lng: number }[] = [];
  const push = (lat: number | null | undefined, lng: number | null | undefined): void => {
    if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const last = path[path.length - 1];
    if (last && Math.abs(last.lat - lat) < 1e-4 && Math.abs(last.lng - lng) < 1e-4) return;
    path.push({ lat, lng });
  };
  const entry = d.way?.in ?? null;
  const exit = d.way?.out ?? null;
  if (entry) push(entry.lat, entry.lng);
  else if (route) { const a = airportOf(route.entryAirport); push(a?.lat, a?.lng); }
  for (const b of bases) push(b.lat, b.lng);
  if (exit) push(exit.lat, exit.lng);
  else if (route) { const a = airportOf(route.exitAirport); push(a?.lat, a?.lng); }

  const photos = [...stays.flatMap((s) => s.photos), ...dining.flatMap((p) => p.photos)].filter((p, i, a) => typeof p === "string" && p.length > 0 && a.indexOf(p) === i).slice(0, 8);
  const spent = o.showSpent === false ? { total: null, basis: null } : spentOf(d, o.spend);
  const p = d.bookingProgress;
  const fullyBooked = p != null && p.total > 0 && p.booked >= p.total;
  return {
    title: cleanTitle(d.title),
    destination: destinationLabel(d),
    country: d.brief.destination?.country ?? null,
    start: d.brief.dates.start,
    end: d.brief.dates.end,
    nights,
    days: days.map((x) => ({ index: x.index, title: x.title })),
    travelers: { adults: d.brief.travelers.adults, children: d.brief.travelers.children },
    origin,
    way,
    bases,
    path,
    home: homeOf(origin),
    cost: {
      currency: d.budget.currency,
      total: Math.round(d.budget.total),
      perPerson: Math.round(d.budget.total / party),
      spentPerPerson: spent.total == null ? null : Math.round(spent.total / party),
      spentBasis: spent.basis,
      // A log alone may leave things out; only a fully booked trip's figure is a fair comparison with the plan.
      spentComplete: spent.total != null && spent.basis !== "log" && fullyBooked,
      unpriced: d.budget.unpricedCount ?? 0,
    },
    cover: photos[0] ?? null,
    photos,
    highlights: (route?.highlights ?? []).slice(0, 4),
    pace: d.brief.pace,
  };
}

export const destinationKeyOf = (d: Pick<Dossier, "brief" | "route" | "title">): string => destinationKey(destinationLabel(d));

/* Drafting the post from the trip and the debrief: words the author can keep, change or delete. */

export interface DebriefAnswers { best: string | null; bestId: string | null; issues: string[]; note: string | null }

const NEXT_TIME: Record<string, string> = {
  rushed: "Plan fewer stops a day.",
  early: "Start later in the mornings.",
  far: "Stay closer to the center.",
  crowds: "Go early, or pick quieter spots.",
  cost: "Budget a little more than the plan said.",
};

export function draftCaption(d: Dossier, debrief: DebriefAnswers | null): string {
  const route = readRoute(d);
  const label = destinationLabel(d);
  const nights = d.brief.nights ?? route?.bases.reduce((a, b) => a + b.nights, 0) ?? null;
  const names = route && route.bases.length > 1 ? `: ${route.bases.map((b) => b.name).join(", then ")}` : "";
  const head = nights != null && nights > 0 ? `${plural(nights, "night")} in ${label}${names}.` : `${label}${names}.`;
  const best = debrief?.best ? ` The best part was ${debrief.best}.` : "";
  return `${head}${best}`.slice(0, 2200);
}

export function draftMoments(d: Dossier, debrief: DebriefAnswers | null): Moment[] {
  const days = readDays(d);
  const out: Moment[] = [];
  const dayOf = (title: string): number | null => days.find((x) => x.items.some((it) => it.title === title))?.index ?? null;
  if (debrief?.best) out.push({ title: debrief.best.slice(0, 120), dayIndex: dayOf(debrief.best), note: "" });
  for (const day of days) {
    if (out.length >= 3) break;
    const top = day.items.find((it) => (it.type === "activity" || it.type === "anchor") && !out.some((m) => m.title === it.title));
    if (top) out.push({ title: top.title.slice(0, 120), dayIndex: day.index, note: "" });
  }
  return out.slice(0, 3);
}

export function draftChangeNotes(debrief: DebriefAnswers | null): string {
  if (!debrief) return "";
  const lines = debrief.issues.map((i) => NEXT_TIME[i]).filter((x): x is string => !!x);
  const note = debrief.note?.trim();
  return [...lines, ...(note ? [note] : [])].join(" ").slice(0, 1000);
}
