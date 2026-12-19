import "./setup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { markCopyVia, recordSocialEvent, SocialEventBody, viaFor } from "../src/index";

/* The cheap tests' taps and shares: who may record what, and tracing a copy back to the story card that brought it. */

describe("social event bodies", () => {
  it("takes a copy tap without a channel and a share with one", () => {
    expect(SocialEventBody.safeParse({ kind: "copy_tap" }).success).toBe(true);
    expect(SocialEventBody.safeParse({ kind: "share", channel: "card" }).success).toBe(true);
    expect(SocialEventBody.safeParse({ kind: "link_copy", channel: "reel" }).success).toBe(true);
  });

  it("refuses a share without a channel, a tap with one, and unknown kinds", () => {
    expect(SocialEventBody.safeParse({ kind: "share" }).success).toBe(false);
    expect(SocialEventBody.safeParse({ kind: "copy_tap", channel: "card" }).success).toBe(false);
    expect(SocialEventBody.safeParse({ kind: "like" }).success).toBe(false);
    expect(SocialEventBody.safeParse({ kind: "share", channel: "wrapped" }).success).toBe(false);
  });

  it("links a story card to story and a reel to reel", () => {
    expect(viaFor("card")).toBe("story");
    expect(viaFor("reel")).toBe("reel");
  });
});

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const tag = randomBytes(3).toString("hex");
const AUTHOR = randomUUID();
const VISITOR = randomUUID();
const users = [AUTHOR, VISITOR];
let post = "";
let draft = "";
let source = "";

async function addUser(id: string, who: string): Promise<void> {
  await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
           values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${who}-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
  await db`insert into profiles (user_id, handle, display_name) values (${id}, ${`${who}_${tag}`}, ${who})`;
}

async function addPost(status: "published" | "draft"): Promise<{ trip: string; post: string }> {
  const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'completed', ${`events ${tag}`}, ${`e_${randomBytes(9).toString("base64url")}`}) returning id`;
  const [p] = await db<{ id: string }[]>`
    insert into posts (trip_id, author_id, status, verified, published_at, summary)
    values (${t!.id}, ${AUTHOR}, ${status}, 'planned', ${status === "published" ? new Date() : null}, '{}'::jsonb) returning id`;
  return { trip: t!.id, post: p!.id };
}

const count = async (postId: string) => (await db<{ n: number }[]>`select count(*)::int as n from social_events where post_id = ${postId}`)[0]!.n;

beforeAll(async () => {
  await addUser(AUTHOR, "author");
  await addUser(VISITOR, "visitor");
  ({ trip: source, post } = await addPost("published"));
  ({ post: draft } = await addPost("draft"));
});

afterAll(async () => {
  await db`delete from trips where owner_id in ${db(users)}`;
  await db`delete from auth.users where id in ${db(users)}`;
  await db.end();
});

describe("recording taps and shares (Postgres)", () => {
  it("counts a copy tap from a visitor, signed in or not, but not from the author", async () => {
    expect(await recordSocialEvent(db, { kind: "copy_tap", postId: post, userId: VISITOR })).toBe(true);
    expect(await recordSocialEvent(db, { kind: "copy_tap", postId: post, userId: null })).toBe(true);
    expect(await recordSocialEvent(db, { kind: "copy_tap", postId: post, userId: AUTHOR })).toBe(false);
    expect(await count(post)).toBe(2);
  });

  it("counts shares only from the author, whose share kit it is", async () => {
    expect(await recordSocialEvent(db, { kind: "share", channel: "card", postId: post, userId: AUTHOR })).toBe(true);
    expect(await recordSocialEvent(db, { kind: "download", channel: "reel", postId: post, userId: AUTHOR })).toBe(true);
    expect(await recordSocialEvent(db, { kind: "share", channel: "card", postId: post, userId: VISITOR })).toBe(false);
    expect(await recordSocialEvent(db, { kind: "link_copy", channel: "card", postId: post, userId: null })).toBe(false);
    const rows = await db<{ kind: string; channel: string | null }[]>`select kind, channel from social_events where post_id = ${post} and channel is not null order by id`;
    expect(rows).toEqual([{ kind: "share", channel: "card" }, { kind: "download", channel: "reel" }]);
  });

  it("ignores drafts, unknown posts and bad ids", async () => {
    expect(await recordSocialEvent(db, { kind: "copy_tap", postId: draft, userId: VISITOR })).toBe(false);
    expect(await recordSocialEvent(db, { kind: "copy_tap", postId: randomUUID(), userId: VISITOR })).toBe(false);
    expect(await recordSocialEvent(db, { kind: "copy_tap", postId: "nope", userId: VISITOR })).toBe(false);
    expect(await count(draft)).toBe(0);
  });
});

describe("tracing a copy to its story card (Postgres)", () => {
  it("marks the caller's own copy once, and nobody else's", async () => {
    const [copy] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, forked_from) values (${VISITOR}, 'draft', ${`copy ${tag}`}, ${source}) returning id`;
    const id = copy!.id;
    expect(await markCopyVia(db, id, AUTHOR, "story")).toBe(false);
    expect(await markCopyVia(db, id, VISITOR, "story")).toBe(true);
    expect(await markCopyVia(db, id, VISITOR, "reel")).toBe(false);
    expect(await markCopyVia(db, "nope", VISITOR, "reel")).toBe(false);
    const [row] = await db<{ via: string | null }[]>`select via from trip_forks where fork_trip_id = ${id}`;
    expect(row!.via).toBe("story");
  });

  it("refuses a value the column does not know", async () => {
    const [copy] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, forked_from) values (${VISITOR}, 'draft', ${`copy2 ${tag}`}, ${source}) returning id`;
    await expect(db`update trip_forks set via = 'tiktok' where fork_trip_id = ${copy!.id}`).rejects.toThrow();
  });
});
