import "./setup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { blendTaste, feed, scoreOf, tasteMatch, viewerTaste, type TasteVector } from "../src/index";

/* The feed's taste term: a trip planned with a taste like the viewer's rises, and a profile that learned nothing changes nothing. */

const t = (mean: number, uncertainty: number) => ({ mean, uncertainty });
const SUN: TasteVector = { beach: t(0.9, 0.1), nightlife: t(0.8, 0.2), culture: t(0.2, 0.2) };
const MUSEUMS: TasteVector = { beach: t(0.1, 0.1), nightlife: t(0.15, 0.2), culture: t(0.95, 0.1) };

describe("taste match", () => {
  it("is 1 for the same taste, 0 for opposite tastes, and in between otherwise", () => {
    expect(tasteMatch(SUN, SUN)).toBeCloseTo(1);
    expect(tasteMatch(SUN, MUSEUMS)).toBe(0);
    const near = tasteMatch(SUN, { beach: t(0.7, 0.1), nightlife: t(0.6, 0.2), culture: t(0.3, 0.2) });
    expect(near).toBeGreaterThan(0.5);
    expect(near).toBeLessThan(1);
  });

  it("ignores what nobody is sure about, missing traits and bad values", () => {
    const unsure: TasteVector = { beach: t(0.9, 0.95), nightlife: t(0.8, 0.9) };
    expect(tasteMatch(unsure, SUN)).toBe(0);
    expect(tasteMatch(null, SUN)).toBe(0);
    expect(tasteMatch({ novelty: t(0.5, 0) }, SUN)).toBe(0);
    expect(tasteMatch({ beach: { mean: Number.NaN, uncertainty: 0 } } as TasteVector, SUN)).toBe(0);
  });

  it("blends several trips, leaning on the surer ones", () => {
    const b = blendTaste([{ beach: t(1, 0) }, { beach: t(0, 0.9) }])!;
    expect(b.beach!.mean).toBeCloseTo(1 / 1.1);
    expect(b.beach!.uncertainty).toBeCloseTo(0.45);
    expect(blendTaste([])).toBeNull();
  });

  it("adds up to one more share of lift, like the spec's taste_match term", () => {
    const row = { booked_copies: 0, copies: 0, saves_n: 0, views: 0, verified: "planned" as const, origin_airport: null, on_wishlist: false, viewer_follows: false };
    expect(scoreOf(row, 5, [], 1)).toBeCloseTo(scoreOf(row, 5, []) * 2);
    expect(scoreOf(row, 5, [], 0)).toBe(scoreOf(row, 5, []));
  });
});

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const tag = randomBytes(3).toString("hex");
const AIRPORT = "ZQX";
const AUTHOR = randomUUID();
const READER = randomUUID();
const STRANGER = randomUUID();
const users = [AUTHOR, READER, STRANGER];
const posts: Record<string, string> = {};

async function addUser(id: string, who: string): Promise<void> {
  await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
           values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${who}-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
  await db`insert into profiles (user_id, handle, display_name) values (${id}, ${`${who}_${tag}`}, ${who})`;
}

async function addTrip(owner: string, taste: TasteVector, evidence: boolean): Promise<string> {
  const [row] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${owner}, 'completed', ${`taste ${tag}`}, ${`k_${randomBytes(9).toString("base64url")}`}) returning id`;
  const id = row!.id;
  const ev = evidence ? [{ seq: 1, trait: "beach", delta: 0.2, why: "picked the beach hotel" }] : [];
  await db`insert into taste_profiles (trip_id, traits, evidence) values (${id}, ${db.json(taste)}, ${db.json(ev)})`;
  return id;
}

async function addPost(name: string, taste: TasteVector, minutesAgo: number): Promise<void> {
  const trip = await addTrip(AUTHOR, taste, true);
  const [p] = await db<{ id: string }[]>`
    insert into posts (trip_id, author_id, status, verified, origin_airport, visible_from, published_at, summary)
    values (${trip}, ${AUTHOR}, 'published', 'planned', ${AIRPORT}, now() - make_interval(mins => ${minutesAgo}), now(), '{}'::jsonb)
    returning id`;
  posts[name] = p!.id;
}

beforeAll(async () => {
  for (const [id, who] of [[AUTHOR, "author"], [READER, "reader"], [STRANGER, "stranger"]] as const) await addUser(id, who);
  await addPost("sun", SUN, 10);
  await addPost("museums", MUSEUMS, 1); // newer: first when taste says nothing
  await addTrip(READER, { ...SUN, beach: t(0.85, 0.15) }, true);
  await addTrip(READER, MUSEUMS, false); // a trip that learned nothing about the reader does not count
});

afterAll(async () => {
  await db`delete from trips where owner_id in ${db(users)}`;
  await db`delete from auth.users where id in ${db(users)}`;
  await db.end();
});

const order = async (viewer: string): Promise<string[]> =>
  (await feed(db, { viewer, tab: "airport", airport: AIRPORT, limit: 30 })).items.map((i) => i.id).filter((id) => Object.values(posts).includes(id));

describe("the feed's taste term (Postgres)", () => {
  it("reads the viewer's taste only from trips that learned something", async () => {
    const taste = await viewerTaste(db, READER);
    expect(taste?.beach?.mean).toBeCloseTo(0.85);
    expect(await viewerTaste(db, STRANGER)).toBeNull();
  });

  it("lifts the trip planned with a taste like the viewer's above a newer one", async () => {
    expect(await order(STRANGER)).toEqual([posts.museums, posts.sun]);
    expect(await order(READER)).toEqual([posts.sun, posts.museums]);
  });
});
