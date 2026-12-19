import "./setup";
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { Brief } from "@trip/protocol";
import type { Dossier } from "@trip/protocol";
import type { Db } from "../src/index";

/*
 * Test data: users, trips, posts and locked-trip dossiers created directly, each removed again after the file. The
 * engine is not involved; its public API is stood in for where the checkout needs it.
 */

export const createDb = (): Db => postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });

/** Webhook event ids made by tests start with this, so cleanup can find them. */
export const TEST_EVENT_PREFIX = "evt_ctest_";

export interface Created { users: string[]; trips: string[]; events: string[] }
export const created: Created = { users: [], trips: [], events: [] };

/** A webhook event id for a test, removed again by cleanup. */
export function testEventId(): string {
  const id = `${TEST_EVENT_PREFIX}${randomBytes(8).toString("hex")}`;
  created.events.push(id);
  return id;
}

export async function makeUser(db: Db, o: { ageDays?: number; guest?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
           values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${o.guest ? null : `commerce-${id.slice(0, 8)}@trip.local`},
                   now() - make_interval(days => ${o.ageDays ?? 30}), now(), ${o.guest ?? false})`;
  created.users.push(id);
  return id;
}

export interface StayFx { baseId: string; name: string; perNight: number; nights: number; lat?: number; lng?: number }
export interface DossierFx {
  tripId?: string;
  version?: number;
  currency?: string;
  adults?: number;
  children?: number;
  start?: string;
  origin?: string;
  entry?: string;
  depart?: string | null;
  flightTotal?: number | null;
  mode?: "flight" | "train";
  stays?: StayFx[];
  activities?: { id: string; title: string; cost: number | null; dayIndex: number }[];
  status?: Dossier["status"];
  lockedAt?: string | null;
  booked?: string[];
}

const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A locked trip's dossier: New York to Lisbon by default, two adults, Alfama 3 nights + Cascais 2 nights. */
export function dossier(o: DossierFx = {}): Dossier {
  const currency = o.currency ?? "USD";
  const start = o.start ?? "2027-05-10";
  const stays = o.stays ?? [{ baseId: "alfama", name: "Memmo Alfama", perNight: 200, nights: 3 }, { baseId: "cascais", name: "Farol Hotel", perNight: 150, nights: 2 }];
  const nights = stays.reduce((a, s) => a + s.nights, 0);
  const end = addDays(start, nights);
  const adults = o.adults ?? 2;
  const children = o.children ?? 0;
  const rooms = Math.max(1, Math.ceil(adults / 2));
  const origin = o.origin ?? "JFK";
  const entry = o.entry ?? "LIS";
  const now = new Date().toISOString();
  const brief = Brief.parse({
    rawPrompt: "Lisbon", destination: { query: "Lisbon", country: "Portugal", packId: null }, origin: { city: null, airport: origin },
    dates: { start, end, hint: null }, nights, travelers: { adults, children }, budget: { level: "mid", cap: null, currency },
  });
  const flights = o.flightTotal === null ? null : {
    kind: "flights", summary: "Nonstop", baggageNote: null,
    outbound: { from: origin, to: entry, stops: 0, via: [], departLocal: o.depart === undefined ? `${start}T19:30` : o.depart, arriveLocal: null, durationHours: 7, airline: "TAP Air Portugal", mode: o.mode ?? "flight" },
    inbound: { from: entry, to: origin, stops: 0, via: [], departLocal: `${end}T11:00`, arriveLocal: null, durationHours: 8, airline: "TAP Air Portugal", mode: o.mode ?? "flight" },
    price: { amount: o.flightTotal ?? 1440, currency, basis: "total", freshness: "recent", checkedAt: now },
  };
  const route = {
    kind: "route", name: "Lisbon and the coast", entryAirport: entry, exitAirport: entry, seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {},
    bases: stays.map((s) => ({ id: s.baseId, name: s.baseId === "alfama" ? "Lisbon" : s.baseId === "cascais" ? "Cascais" : s.baseId, nights: s.nights, lat: s.lat ?? 38.71, lng: s.lng ?? -9.13, why: "" })),
  };
  const stayData = stays.map((s) => ({
    kind: "stay", baseId: s.baseId, placeId: null, name: s.name, area: "Center", lat: s.lat ?? 38.71, lng: s.lng ?? -9.13, rating: 4.5, reviewCount: 100,
    price: { amount: s.perNight, currency, basis: "per_night", freshness: "recent", checkedAt: now }, walkMinToCenter: 5, facts: [], photos: [], traitTags: {}, bookingUrl: null,
  }));
  const acts = o.activities ?? [{ id: "act-tram", title: "Tram 28 ride", cost: 12, dayIndex: 0 }, { id: "act-pena", title: "Pena Palace", cost: 60, dayIndex: 1 }, { id: "act-walk", title: "Alfama walk", cost: null, dayIndex: 0 }];
  const days = Array.from({ length: nights + 1 }, (_, i) => ({
    index: i, date: addDays(start, i), baseId: stays[0]!.baseId, title: `Day ${i + 1}`, summary: "",
    items: acts.filter((a) => a.dayIndex === i).map((a, k) => ({ id: `${a.id}-item`, type: "activity", title: a.title, start: `${10 + k * 2}:00`, end: `${11 + k * 2}:00`, activityId: a.id, placeId: null, lat: 38.71, lng: -9.13, travelMinFromPrev: null, note: null, cost: a.cost })),
  }));
  const lines = [
    ...(flights ? [{ slotId: "flights", label: "Flights", amount: flights.price.amount, freshness: "recent" as const }] : []),
    ...stays.map((s) => ({ slotId: `stay:${s.baseId}`, label: `Stay · ${s.baseId}`, amount: s.perNight * s.nights * rooms, freshness: "recent" as const })),
    ...(acts.some((a) => (a.cost ?? 0) > 0) ? [{ slotId: "days", label: "Days", amount: acts.reduce((x, a) => x + (a.cost ?? 0), 0), freshness: "estimate" as const }] : []),
  ];
  const booked = new Set(o.booked ?? []);
  return {
    tripId: o.tripId ?? randomUUID(), title: "Lisbon and the coast", version: o.version ?? 1, lockedAt: o.lockedAt === undefined ? now : o.lockedAt,
    brief, route, flights, stays: stayData, days, dining: [], logistics: [],
    budget: { currency, cap: null, total: lines.reduce((a, l) => a + l.amount, 0), lines },
    bookingLinks: [], packing: [], taxiSheet: [], ics: "",
    status: o.status ?? "ready",
    bookables: [
      ...(flights ? [{ slotId: "flights", itemId: null, kind: "flight" as const, label: "Flights", detail: "", required: true, booked: booked.has("flights") }] : []),
      ...stays.map((s) => ({ slotId: `stay:${s.baseId}`, itemId: null, kind: "stay" as const, label: s.name, detail: "", required: true, booked: booked.has(`stay:${s.baseId}`) })),
    ],
  };
}

/** A trip row (and, for a locked one, its lock event carrying the dossier, the way the engine stores it). */
export async function makeTrip(db: Db, ownerId: string, o: { dossier?: Dossier; forkedFrom?: string | null; status?: string; version?: number; locked?: boolean } = {}): Promise<{ id: string; shareToken: string; dossier: Dossier }> {
  const d = o.dossier ?? dossier();
  const id = d.tripId;
  const shareToken = randomBytes(12).toString("base64url");
  const version = o.version ?? d.version;
  await db`insert into trips (id, owner_id, status, title, brief, version, share_token, forked_from)
           values (${id}, ${ownerId}, ${o.status ?? d.status ?? "ready"}, ${d.title}, ${db.json(d.brief as never)}, ${version}, ${shareToken}, ${o.forkedFrom ?? null})`;
  created.trips.push(id);
  if (o.locked !== false) {
    await db`select append_event(${id}::uuid, 'trip.locked', ${db.json({ kind: "user", id: ownerId } as never)}, ${db.json({ version, lockedAt: d.lockedAt, dossier: d } as never)})`;
  }
  return { id, shareToken, dossier: d };
}

/**
 * A post for the trip, published by default: the creator share is earned only through a published post. Test posts are
 * on the local timeline only while their file runs; `cleanup` removes them.
 */
export async function makePost(db: Db, tripId: string, authorId: string, o: { earns?: boolean; demo?: boolean; status?: "draft" | "published" | "hidden" | "removed" } = {}): Promise<string> {
  await db`insert into profiles (user_id, handle, display_name) values (${authorId}, ${`c_${authorId.replace(/-/g, "").slice(0, 12)}`}, 'Test author') on conflict do nothing`;
  const [p] = await db<{ id: string }[]>`
    insert into posts (trip_id, author_id, status, published_at, earns, demo)
    values (${tripId}, ${authorId}, ${o.status ?? "published"}, ${o.status === "draft" ? null : new Date()}, ${o.earns ?? true}, ${o.demo ?? false}) returning id`;
  return p!.id;
}

/** Users the commerce tests made (their email gives them away) at least `minutes` ago: what an interrupted run left. */
export async function leftoverUsers(db: Db, minutes: number): Promise<string[]> {
  const rows = await db<{ id: string }[]>`
    select id from auth.users where email like 'commerce-%@trip.local' and updated_at <= now() - make_interval(mins => ${minutes})`;
  return rows.map((r) => r.id);
}

/**
 * Deletes test users and everything hanging off them: their Price Locks, payouts, subscriptions and test webhook
 * events, their trips (posts, links, clicks, snapshots go with them), then the users (profiles, notifications, wallet
 * entries, payout accounts, group shares), then their orders and commissions. Reference columns on
 * orders, links and commissions are cleared first: deleting several users, trips and clicks in one statement sets more
 * than one of them to null on the same row, which an immediate foreign-key check refuses (see the migration's note).
 */
export async function removeTestData(db: Db, userIds: readonly string[], tripIds: readonly string[] = []): Promise<{ users: number; trips: number; orders: number; commissions: number }> {
  const none = ["00000000-0000-0000-0000-000000000000"];
  const owned = userIds.length > 0 ? (await db<{ id: string }[]>`select id from trips where owner_id in ${db(userIds as string[])}`).map((r) => r.id) : [];
  const users = [...new Set(userIds)];
  const trips = [...new Set([...tripIds, ...owned])];
  const u = users.length > 0 ? users : none;
  const t = trips.length > 0 ? trips : none;
  const orders = (await db<{ id: string }[]>`select id from orders where user_id in ${db(u)} or trip_id in ${db(t)}`).map((r) => r.id);
  const commissions = (await db<{ id: string }[]>`
    select id from commissions where trip_id in ${db(t)} or traveler_id in ${db(u)} or credit_user_id in ${db(u)}`).map((r) => r.id);
  // Phase 3 and 4 rows whose user or trip key only goes null on delete: removed with their user or trip.
  await db`delete from price_locks where user_id in ${db(u)} or trip_id in ${db(t)}`;
  await db`delete from payouts where user_id in ${db(u)}`;
  await db`delete from subscriptions where user_id in ${db(u)}`;
  // Test webhook events: this run's, and any an interrupted run left behind (older than 10 minutes).
  const events = [...created.events, "none"];
  created.events = [];
  await db`delete from stripe_events where id in ${db(events)} or (id like ${`${TEST_EVENT_PREFIX}%`} and received_at < now() - interval '10 minutes')`;
  await db`delete from koolee_events where id in ${db(events)} or (id like ${`${TEST_EVENT_PREFIX}%`} and received_at < now() - interval '10 minutes') or trip_id in ${db(t)} or user_id in ${db(u)}`;
  await db`update commerce_links set credit_user_id = null, source_trip_id = null, fork_trip_id = null, post_id = null where trip_id in ${db(t)} or credit_user_id in ${db(u)}`;
  if (orders.length > 0) await db`update orders set trip_id = null, user_id = null, source_trip_id = null, credit_user_id = null where id in ${db(orders)}`;
  if (commissions.length > 0) await db`update commissions set click_id = null, order_item_id = null, trip_id = null, traveler_id = null, credit_user_id = null where id in ${db(commissions)}`;
  if (trips.length > 0) await db`delete from trips where id in ${db(trips)}`;
  if (users.length > 0) await db`delete from auth.users where id in ${db(users)}`;
  if (orders.length > 0) await db`delete from orders where id in ${db(orders)}`;
  if (commissions.length > 0) await db`delete from commissions where id in ${db(commissions)}`;
  return { users: users.length, trips: trips.length, orders: orders.length, commissions: commissions.length };
}

/** Run in afterAll: removes everything the file created (failed tests included), and leftovers older than 10 minutes. */
export async function cleanup(db: Db): Promise<void> {
  const users = [...created.users, ...(await leftoverUsers(db, 10))];
  const trips = [...created.trips];
  created.users = [];
  created.trips = [];
  await removeTestData(db, users, trips);
}
