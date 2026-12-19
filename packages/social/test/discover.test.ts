import "./setup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { destinationKey, mute, toggleSave, tripsTo, tripsToPage } from "../src/index";

/* "Trips to …": verified first, then newest; paged by cursor; seen as the viewer (their saves and mutes apply). */

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const tag = randomBytes(3).toString("hex");
const place = `Zedland ${tag}`;
const AUTHOR = randomUUID();
const OTHER = randomUUID();
const READER = randomUUID();
const users = [AUTHOR, OTHER, READER];
const posts: Record<string, string> = {};

async function addUser(id: string, who: string): Promise<void> {
  await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
           values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${who}-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
  await db`insert into profiles (user_id, handle, display_name) values (${id}, ${`${who}_${tag}`}, ${who})`;
}

async function addPost(name: string, author: string, verified: string, hoursAgo: number, origin = "JFK"): Promise<void> {
  const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${author}, 'completed', ${name}, ${`d_${randomBytes(9).toString("base64url")}`}) returning id`;
  const [p] = await db<{ id: string }[]>`
    insert into posts (trip_id, author_id, status, verified, origin_airport, destination, destination_key, visible_from, published_at, summary)
    values (${t!.id}, ${author}, 'published', ${verified}, ${origin}, ${place}, ${destinationKey(place)}, now() - make_interval(hours => ${hoursAgo}), now(), '{}'::jsonb)
    returning id`;
  posts[name] = p!.id;
}

beforeAll(async () => {
  for (const [id, who] of [[AUTHOR, "author"], [OTHER, "other"], [READER, "reader"]] as const) await addUser(id, who);
  await addPost("planned-new", AUTHOR, "planned", 1);
  await addPost("planned-old", AUTHOR, "planned", 30);
  await addPost("booked", AUTHOR, "booked", 50, "EWR");
  await addPost("verified", AUTHOR, "verified", 90, "LAX");
  await addPost("other-verified", OTHER, "verified", 5);
});

afterAll(async () => {
  await db`delete from trips where owner_id in ${db(users)}`;
  await db`delete from auth.users where id in ${db(users)}`;
  await db.end();
});

describe("trips to a place", () => {
  it("puts verified trips first, then booked, then the newest planned ones, and pages without gaps or repeats", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const page: Awaited<ReturnType<typeof tripsToPage>> = await tripsToPage(db, { destination: place, limit: 2, cursor });
      seen.push(...page.items.map((p) => p.id));
      cursor = page.next;
      if (!cursor) break;
    }
    expect(seen).toEqual([posts["other-verified"], posts["verified"], posts["booked"], posts["planned-new"], posts["planned-old"]]);
  });

  it("narrows to where the traveler flies from", async () => {
    const items = await tripsTo(db, { destination: place, airports: ["JFK", "EWR", "LGA"], limit: 10 });
    expect(items.map((p) => p.id)).toEqual([posts["other-verified"], posts["booked"], posts["planned-new"], posts["planned-old"]]);
  });

  it("shows the reader's own saves, and leaves out authors they muted", async () => {
    await toggleSave(db, READER, posts["booked"]!);
    const before = await tripsTo(db, { destination: place, limit: 10, viewer: READER });
    expect(before.find((p) => p.id === posts["booked"])?.viewer.saved).toBe(true);
    await mute(db, READER, OTHER);
    const after = await tripsTo(db, { destination: place, limit: 10, viewer: READER });
    expect(after.some((p) => p.id === posts["other-verified"])).toBe(false);
    expect(after).toHaveLength(4);
  });

  it("ignores a cursor it did not make", async () => {
    const page = await tripsToPage(db, { destination: place, limit: 10, cursor: "not-a-cursor" });
    expect(page.items).toHaveLength(5);
    expect(page.next).toBeNull();
  });
});
