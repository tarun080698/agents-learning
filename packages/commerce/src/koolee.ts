import type { KooleeOffer } from "@trip/protocol";
import { Dossier } from "@trip/protocol";
import { KOOLEE, kooleeRef, kooleeUrl, type Env } from "./config";
import { isUuid, type Db } from "./db";
import { creditFor, mintLinks } from "./links";
import { formatMoney } from "./money";
import { notify } from "./notify";
import { addDays, departure, destinationName, partyOf, type PlanDossier } from "./plan";

/*
 * Koolee door to gate: for a locked trip whose flight leaves JFK, LGA or EWR, a booking link to Koolee's own page,
 * prefilled with the airport, the flight's date and time, a pickup date, bags and party size (never an address), plus
 * a reminder 72 hours before the flight, sent once per trip. Koolee is a separate company: the traveler books and
 * pays on Koolee's page; the link carries our referral code and UTM tags.
 */

/** $29 + $15 a bag, 10% off from three bags (launch pricing). Minor units, USD. */
export function kooleePrice(bags: number): { baseMinor: number; perBagMinor: number; totalMinor: number } {
  const n = Math.max(1, Math.floor(bags));
  const full = KOOLEE.baseMinor + KOOLEE.perBagMinor * n;
  const total = n >= KOOLEE.discountFromBags ? Math.round(full * (1 - KOOLEE.discountPct / 100)) : full;
  return { baseMinor: KOOLEE.baseMinor, perBagMinor: KOOLEE.perBagMinor, totalMinor: total };
}

/** A local wall time in a time zone as an instant (handles daylight saving by asking Intl for the zone's offset). */
export function zonedInstant(date: string, time: string, timeZone: string): Date {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const [h, mi] = time.split(":").map(Number) as [number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (t: number): number => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(t)).map((p) => [p.type, p.value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute)) - t;
  };
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return new Date(t);
}

export interface Eligibility { eligible: boolean; reason: string | null; airport: string | null; flightDate: string | null; flightTime: string | null; pickupDate: string | null; departsAt: Date | null }

/** Whether Koolee can take this trip's bags: a locked trip, not under way, flying out of JFK, LGA or EWR, not yet left. */
export function kooleeEligibility(d: PlanDossier, now: Date = new Date()): Eligibility {
  const dep = departure(d);
  const base: Eligibility = { eligible: false, reason: null, airport: dep.airport, flightDate: dep.date, flightTime: dep.time, pickupDate: null, departsAt: null };
  const no = (reason: string): Eligibility => ({ ...base, reason });
  if (!d.lockedAt) return no("Lock the trip first.");
  if (d.status && !["ready", "booked"].includes(d.status)) return no("This trip is already under way.");
  if (!dep.flight) return no("Koolee takes bags to a flight; this trip does not leave by plane.");
  if (!dep.airport || !KOOLEE.airports.includes(dep.airport)) return no("Koolee serves departures from JFK, LaGuardia and Newark.");
  if (!dep.date) return no("The flight has no date yet.");
  const departsAt = zonedInstant(dep.date, dep.time ?? "12:00", KOOLEE.timeZone);
  if (departsAt.getTime() <= now.getTime()) return no("This flight has already left.");
  const pickupDate = dep.time && dep.time < KOOLEE.earlyFlightBefore ? addDays(dep.date, -1) : dep.date;
  return { ...base, eligible: true, pickupDate, departsAt };
}

/** Koolee's booking page, prefilled. The parameter names live in KOOLEE.params (one place to change them). */
export function kooleeLink(e: Pick<Eligibility, "airport" | "flightDate" | "flightTime" | "pickupDate">, o: { bags: number; party: number; env?: Env }): string {
  const u = new URL(kooleeUrl(o.env));
  const p = KOOLEE.params;
  const set = (k: string, v: string | null | undefined): void => { if (v) u.searchParams.set(k, v); };
  set(p.airport, e.airport);
  set(p.flightDate, e.flightDate);
  set(p.flightTime, e.flightTime);
  set(p.pickupDate, e.pickupDate);
  set(p.bags, String(Math.max(1, o.bags)));
  set(p.party, String(Math.max(1, o.party)));
  set(p.ref, kooleeRef(o.env));
  set(p.utmSource, KOOLEE.utm.source);
  set(p.utmMedium, KOOLEE.utm.medium);
  set(p.utmCampaign, KOOLEE.utm.campaign);
  return u.toString();
}

/** One checked bag each for the adults, by default. */
export const defaultBags = (d: Pick<PlanDossier, "brief">): number => Math.max(1, d.brief.travelers.adults);

/**
 * The door-to-gate offer for the trip's owner, with a private /go link (it carries the flight date and party size, so
 * only the owner can open it). Anyone else gets "not eligible".
 */
export async function kooleeOffer(db: Db, a: { trip: { id: string; ownerId: string }; dossier: PlanDossier; viewerId: string | null; bags?: number; env?: Env; now?: Date }): Promise<KooleeOffer> {
  const e = kooleeEligibility(a.dossier, a.now);
  const bags = Math.min(12, Math.max(1, Math.floor(a.bags ?? defaultBags(a.dossier))));
  const party = partyOf(a.dossier);
  const offer: KooleeOffer = {
    eligible: false, reason: e.reason, airport: e.airport, flightDate: e.flightDate, flightTime: e.flightTime, pickupDate: e.pickupDate,
    departsAt: e.departsAt?.toISOString() ?? null, bags, party, price: null, href: null,
  };
  if (!a.viewerId || a.viewerId !== a.trip.ownerId) return { ...offer, reason: "Only the traveler who owns this trip can add Koolee." };
  if (!e.eligible || !isUuid(a.trip.id)) return offer;
  const price = kooleePrice(bags);
  const credit = await creditFor(db, { tripId: a.trip.id, ownerId: a.trip.ownerId, viewerId: a.viewerId });
  const [link] = await mintLinks(db, { tripId: a.trip.id, postId: null, viewerId: a.viewerId, credit }, [{
    partner: "koolee", product: "koolee", itemRef: "koolee", label: "Door to gate by Koolee", title: `Bags from your door to the ${e.airport} bag drop`,
    dest: kooleeLink(e, { bags, party, env: a.env }), subParam: KOOLEE.params.click, affiliate: true, dayIndex: null, slotId: "logistics", private: true,
  }]);
  return {
    ...offer, eligible: true, reason: null,
    price: { base: { minor: price.baseMinor, currency: KOOLEE.currency }, perBag: { minor: price.perBagMinor, currency: KOOLEE.currency }, total: { minor: price.totalMinor, currency: KOOLEE.currency } },
    href: link?.href ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* The 72-hour reminder (worker)                                        */
/* ------------------------------------------------------------------ */

const REMINDER_KEY = "koolee_72h";
/** Too close to the flight for a pickup to be worth offering (Koolee's surcharges climb under 24 h; 6 h is the floor). */
const LAST_CALL_HOURS = 6;

/**
 * Trips leaving JFK, LGA or EWR within the next 72 hours get one "koolee" notification each. The plan read is the one
 * stored with the trip's latest lock; a row in commerce_notices records that it was sent.
 */
export async function kooleeReminderSweep(db: Db, o: { now?: Date; limit?: number; env?: Env } = {}): Promise<number> {
  const now = o.now ?? new Date();
  const from = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const to = new Date(now.getTime() + 4 * 86_400_000).toISOString().slice(0, 10);
  const rows = await db<{ id: string; owner_id: string; payload: { dossier?: unknown } | null; status: string }[]>`
    select t.id, t.owner_id, t.status, e.payload from trips t
    join lateral (select payload from trip_events e where e.trip_id = t.id and e.type = 'trip.locked' order by e.seq desc limit 1) e on true
    where t.status in ('ready', 'booked') and t.version > 0
      and coalesce(e.payload->'dossier'->'flights'->'outbound'->>'from', t.brief->'origin'->>'airport') in ${db([...KOOLEE.airports])}
      and coalesce(substr(e.payload->'dossier'->'flights'->'outbound'->>'departLocal', 1, 10), t.brief->'dates'->>'start') between ${from} and ${to}
      and not exists (select 1 from commerce_notices n where n.trip_id = t.id and n.key = ${REMINDER_KEY})
    limit ${o.limit ?? 100}`;
  let sent = 0;
  for (const r of rows) {
    const parsed = Dossier.safeParse(r.payload?.dossier);
    if (!parsed.success) continue;
    const d = { ...parsed.data, status: r.status as PlanDossier["status"] };
    const e = kooleeEligibility(d, now);
    if (!e.eligible || !e.departsAt) continue;
    const hoursLeft = (e.departsAt.getTime() - now.getTime()) / 3_600_000;
    if (hoursLeft > KOOLEE.reminderHours || hoursLeft < LAST_CALL_HOURS) continue;
    const [claimed] = await db`insert into commerce_notices (trip_id, key) values (${r.id}, ${REMINDER_KEY}) on conflict do nothing returning trip_id`;
    if (!claimed) continue;
    const price = kooleePrice(defaultBags(d));
    const day = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: KOOLEE.timeZone }).format(e.departsAt);
    await notify(db, {
      userId: r.owner_id, kind: "koolee", tripId: r.id,
      text: `Flying from ${e.airport} on ${day}? Koolee can collect your bags at your door and drop them at the airline counter: ${formatMoney(KOOLEE.baseMinor, "USD")} plus ${formatMoney(KOOLEE.perBagMinor, "USD")} a bag.`,
      href: `/trips/${r.id}?koolee=1`,
      data: { airport: e.airport, departsAt: e.departsAt.toISOString(), pickupDate: e.pickupDate, destination: destinationName(d), totalMinor: price.totalMinor },
    });
    sent += 1;
  }
  return sent;
}
