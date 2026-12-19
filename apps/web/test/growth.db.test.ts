import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/lib/server/engine";
import { loadGrowth, monthsBack, ratio, reached } from "../src/lib/server/growth";

/**
 * The phase exit numbers behind /admin/growth. The pure helpers always run; the query test runs against the local
 * Postgres and is skipped when it is not up. The counts are global, so the test reads them, adds one of each thing
 * that should count (and one demo post that should not), reads again and checks the difference. Everything it adds
 * is removed afterwards.
 */
const url = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const sql = postgres(url, { max: 2, connect_timeout: 3, onnotice: () => {} });
const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
let up = false;
let users: string[] = [];
const trips: string[] = [];
const orders: string[] = [];

beforeAll(async () => {
  try {
    await sql`select 1 from trip_forks limit 1`;
    await sql`select 1 from koolee_events limit 1`;
    users = (await sql<{ id: string }[]>`select id from auth.users order by created_at limit 2`).map((r) => r.id);
    up = users.length === 2;
  } catch {
    up = false;
  }
});
afterAll(async () => {
  if (up) {
    await sql`delete from commissions where external_id like ${`growth-${tag}%`}`;
    if (orders.length) await sql`delete from orders where id = any(${orders}::uuid[])`;
    if (trips.length) await sql`delete from trips where id = any(${trips}::uuid[])`;
  }
  await sql.end({ timeout: 2 });
});

describe("growth helpers", () => {
  it("a ratio with nothing under it has no rate, and is never reached", () => {
    expect(ratio(0, 0)).toEqual({ num: 0, den: 0, rate: null });
    expect(reached(ratio(0, 0), 0)).toBe(false);
    expect(ratio(1, 4).rate).toBe(0.25);
    expect(reached(ratio(1, 4), 0.25)).toBe(true);
    expect(reached(ratio(1, 5), 0.25)).toBe(false);
  });

  it("lists the last months oldest first, across a year boundary", () => {
    expect(monthsBack(new Date("2027-02-10T12:00:00Z"), 4)).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(monthsBack(new Date("2026-12-31T23:59:00Z"), 1)).toEqual(["2026-12"]);
  });
});

describe("phase exit numbers (Postgres)", () => {
  it("counts real posts, copies, Copy taps, story shares, Koolee taps, live bookings and commission, and ignores demo posts", async (ctx) => {
    if (!up) return ctx.skip();
    const db = sql as unknown as Db;
    const [author, fan] = users as [string, string];
    const before = await loadGrowth(db);

    const trip = async (owner: string, status: string, brief: object = {}, forkedFrom: string | null = null) => {
      const [row] = await sql<{ id: string }[]>`insert into trips (owner_id, status, title, brief, forked_from) values (${owner}, ${status}, ${`growth ${tag}`}, ${sql.json(brief as postgres.JSONValue)}, ${forkedFrom}) returning id`;
      const id = row!.id;
      trips.push(id);
      return id;
    };
    // A completed trip, posted, viewed 50 times, and copied once by someone else, who locked the copy.
    const source = await trip(author, "completed");
    const [postRow] = await sql<{ id: string }[]>`insert into posts (trip_id, author_id, status, views, published_at, visible_from) values (${source}, ${author}, 'published', 50, now(), now()) returning id`;
    const post = postRow!.id;
    const copy = await trip(fan, "ready", {}, source);
    // Inserting the copy records the fork (a trigger); counting toward stars is decided later in code, so set it here.
    // The fan came through the author's story card link.
    await sql`update trip_forks set counts = true, locked_at = now(), via = 'story' where fork_trip_id = ${copy}`;
    // Cheap tests: one Copy tap; the same card shared twice in a day (one share) and a reel downloaded (a second).
    await sql`insert into social_events (kind, channel, post_id, user_id) values
      ('copy_tap', null, ${post}, ${fan}), ('share', 'card', ${post}, ${author}), ('share', 'card', ${post}, ${author}), ('download', 'reel', ${post}, ${author}),
      ('link_copy', 'card', ${post}, ${author})`;
    // A demo post (on a draft trip): its views and the post count must not move.
    const demo = await trip(author, "draft");
    const [demoRow] = await sql<{ id: string }[]>`insert into posts (trip_id, author_id, status, views, demo, published_at, visible_from) values (${demo}, ${author}, 'published', 900, true, now(), now()) returning id`;
    await sql`insert into social_events (kind, channel, post_id, user_id) values ('copy_tap', null, ${demoRow!.id}, ${fan}), ('share', 'card', ${demoRow!.id}, ${author})`;
    // A trip from JFK (lower case in the brief on purpose) where Koolee reported a pickup, booked live and confirmed.
    const ny = await trip(author, "booked", { origin: { airport: "jfk" } });
    await sql`insert into koolee_events (id, type, trip_id, occurred_at) values (${`growth-${tag}`}, 'picked_up', ${ny}, now())`;
    const [orderRow] = await sql<{ id: string }[]>`insert into orders (trip_id, user_id, status, mode, currency) values (${ny}, ${author}, 'confirmed', 'live', 'USD') returning id`;
    const order = orderRow!.id;
    orders.push(order);
    // A partner click and a confirmed live commission from Viator.
    const link = `g${tag}`.slice(0, 32);
    await sql`insert into commerce_links (id, trip_id, viewer_key, partner, product, dest) values (${link}, ${ny}, ${`u:${author}`}, 'viator', 'activity', 'https://www.viator.com/')`;
    await sql`insert into commerce_clicks (id, link_id) values (${`c${tag}`}, ${link})`;
    await sql`insert into commissions (partner, external_id, status, mode, commission_minor, currency, trip_id, confirmed_at) values ('viator', ${`growth-${tag}`}, 'confirmed', 'live', 1234, 'USD', ${ny}, now())`;

    const after = await loadGrowth(db);

    expect(after.social.realPosts - before.social.realPosts).toBe(1);
    expect(after.social.postRate.num - before.social.postRate.num).toBe(1);
    expect(after.social.postRate.den - before.social.postRate.den).toBe(1);
    expect(after.social.copyRate.num - before.social.copyRate.num).toBe(1);
    expect(after.social.copyRate.den - before.social.copyRate.den).toBe(50);
    expect(after.social.lockedCopies - before.social.lockedCopies).toBe(1);

    expect(after.tests.copyTaps.num - before.tests.copyTaps.num).toBe(1);
    expect(after.tests.copyTaps.den - before.tests.copyTaps.den).toBe(50);
    expect(after.tests.storyShares - before.tests.storyShares).toBe(2);
    expect(after.tests.storyCopies - before.tests.storyCopies).toBe(1);

    expect(after.checkout.koolee.num - before.checkout.koolee.num).toBe(1);
    expect(after.checkout.koolee.den - before.checkout.koolee.den).toBe(1);
    expect(after.checkout.kooleeBooked.num - before.checkout.kooleeBooked.num).toBe(1);

    expect(after.live.last30 - before.live.last30).toBe(1);
    expect(after.live.months.at(-1)!.trips - before.live.months.at(-1)!.trips).toBe(1);
    expect(after.live.months).toHaveLength(6);

    const usd = (g: typeof after) => g.linking.live.find((m) => m.currency === "USD")?.minor ?? 0;
    expect(usd(after) - usd(before)).toBe(1234);
    expect(after.linking.firstLiveAt).not.toBeNull();
    const viator = (g: typeof after) => g.linking.partners.find((p) => p.partner === "viator") ?? { clicks: 0, bookings: 0 };
    expect(viator(after).clicks - viator(before).clicks).toBe(1);
    expect(viator(after).bookings - viator(before).bookings).toBe(1);
  });
});
