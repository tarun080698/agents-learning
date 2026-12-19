import "./setup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import type { Dossier } from "@trip/protocol";
import {
  MAX_MEDIA_PER_POST, addEmbed, addMedia, assertCanAddMedia, avatarForServe, avatarMediaPath, clearAvatar, deleteObjects, downloadObject,
  draftForTrip, embedThumbFor, ensureProfile, getDraft, mediaForServe, postMediaPath, refreshEmbedThumb, removeMedia, resolveEmbed, scrubMedia, setAvatar,
  uploadObject,
} from "../src/index";

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const fixture = JSON.parse(readFileSync(new URL("./fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;

const AUTHOR = randomUUID();
const STRANGER = randomUUID();
const users = [AUTHOR, STRANGER];
const tag = randomBytes(3).toString("hex");
let postId = "";
const stored: string[] = [];

/** A valid 1x1 red PNG. */
const PNG = (() => {
  const hex = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082";
  return Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
})();

beforeAll(async () => {
  for (const [id, who] of [[AUTHOR, "author"], [STRANGER, "stranger"]] as const) {
    await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
             values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${who}-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
    await ensureProfile(db, { id, email: `${who}-${tag}@trip.local`, isGuest: false });
  }
  const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'ready', ${fixture.title}, ${`t_${randomBytes(9).toString("base64url")}`}) returning id`;
  postId = (await draftForTrip(db, { userId: AUTHOR, tripId: t!.id, dossier: { ...fixture, tripId: t!.id }, debrief: null })).id;
});

afterAll(async () => {
  await deleteObjects(stored).catch(() => undefined);
  await db`delete from trips where owner_id in ${db(users)}`;
  await db`delete from auth.users where id in ${db(users)}`;
  await db.end();
});

describe("post media", () => {
  it("adds photos in order for the author only, and caps a post at 20", async () => {
    const a = await addMedia(db, { userId: AUTHOR, postId, kind: "image", path: postMediaPath(postId, "image/png"), mime: "image/png", alt: "  Night market  ", dayIndex: 1, width: 1, height: 1 });
    expect(a).toMatchObject({ kind: "image", src: `/api/media/${a.id}`, alt: "Night market", dayIndex: 1, width: 1, height: 1, url: null, provider: null });
    await expect(addMedia(db, { userId: STRANGER, postId, kind: "image", path: postMediaPath(postId, "image/png"), mime: "image/png" })).rejects.toMatchObject({ code: "not_found" });
    await expect(addMedia(db, { userId: AUTHOR, postId, kind: "image", path: `posts/${randomUUID()}/${randomUUID()}.png`, mime: "image/png" })).rejects.toMatchObject({ code: "bad_path" });
    await expect(addMedia(db, { userId: AUTHOR, postId, kind: "image", path: postMediaPath(postId, "image/png"), mime: "image/png", alt: "x".repeat(301) })).rejects.toMatchObject({ code: "alt" });

    const b = await addMedia(db, { userId: AUTHOR, postId, kind: "video", path: postMediaPath(postId, "video/mp4"), mime: "video/mp4", durationMs: 4200 });
    const ords = await db<{ id: string; ord: number }[]>`select id, ord from post_media where post_id = ${postId} order by ord`;
    expect(ords.map((r) => r.id)).toEqual([a.id, b.id]);
    expect(ords.map((r) => r.ord)).toEqual([0, 1]);

    for (let i = 2; i < MAX_MEDIA_PER_POST; i++) await addMedia(db, { userId: AUTHOR, postId, kind: "image", path: postMediaPath(postId, "image/png"), mime: "image/png" });
    await expect(assertCanAddMedia(db, AUTHOR, postId)).rejects.toMatchObject({ code: "media_full", status: 409 });
    await expect(addMedia(db, { userId: AUTHOR, postId, kind: "image", path: postMediaPath(postId, "image/png"), mime: "image/png" })).rejects.toMatchObject({ code: "media_full" });
    await db`delete from post_media where post_id = ${postId} and ord >= 2`;
  });

  it("embeds a link with its ID and frame, once", async () => {
    const link = await resolveEmbed("https://youtu.be/dQw4w9WgXcQ", { fetch: (async () => new Response(JSON.stringify({ title: "Hoi An" }))) as unknown as typeof fetch });
    const m = await addEmbed(db, { userId: AUTHOR, postId, link });
    expect(m).toMatchObject({ kind: "embed", src: null, provider: "youtube", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", embed: { title: "Hoi An", author: null, thumbnail: null } });
    const [row] = await db<{ embed: Record<string, unknown> }[]>`select embed from post_media where id = ${m.id}`;
    expect(row!.embed).toMatchObject({ id: "dQw4w9WgXcQ", frame: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" });
    await expect(addEmbed(db, { userId: AUTHOR, postId, link })).rejects.toMatchObject({ code: "duplicate" });
    expect((await getDraft(db, AUTHOR, postId)).media.map((x) => x.kind)).toEqual(["image", "video", "embed"]);
    expect(await removeMedia(db, { userId: AUTHOR, postId, mediaId: m.id })).toEqual({ path: null });
  });

  it("serves a draft's media to its author only, and anyone's once the post is live", async () => {
    const [first] = await db<{ id: string; path: string }[]>`select id, path from post_media where post_id = ${postId} order by ord limit 1`;
    expect(await mediaForServe(db, first!.id, null)).toBeNull();
    expect(await mediaForServe(db, first!.id, STRANGER)).toBeNull();
    expect(await mediaForServe(db, first!.id, AUTHOR)).toEqual({ path: first!.path, mime: "image/png", kind: "image", visible: false });

    await db`update posts set status = 'published', visible_from = now() + interval '1 day' where id = ${postId}`;
    expect(await mediaForServe(db, first!.id, STRANGER)).toBeNull(); // scheduled, not yet visible
    await db`update posts set visible_from = now() - interval '1 minute' where id = ${postId}`;
    expect(await mediaForServe(db, first!.id, null)).toMatchObject({ visible: true });
    await db`update posts set status = 'hidden' where id = ${postId}`;
    expect(await mediaForServe(db, first!.id, STRANGER)).toBeNull();
    expect(await mediaForServe(db, first!.id, AUTHOR)).toMatchObject({ visible: false });
    expect(await mediaForServe(db, "not-a-uuid", AUTHOR)).toBeNull();
  });

  it("removes media for the author and hands back the file to delete", async () => {
    const [first] = await db<{ id: string; path: string }[]>`select id, path from post_media where post_id = ${postId} order by ord limit 1`;
    await expect(removeMedia(db, { userId: STRANGER, postId, mediaId: first!.id })).rejects.toMatchObject({ code: "not_found" });
    expect(await removeMedia(db, { userId: AUTHOR, postId, mediaId: first!.id })).toEqual({ path: first!.path });
    await expect(removeMedia(db, { userId: AUTHOR, postId, mediaId: first!.id })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("expiring embed thumbnails", () => {
  it("asks oEmbed again at most once an hour per item, and only for Instagram and TikTok", async () => {
    const answer = (thumb: string) => (async () => Response.json({ title: "Night market", thumbnail_url: thumb })) as unknown as typeof fetch;
    const link = await resolveEmbed("https://www.tiktok.com/@wanderer/video/7312345678901234567", { fetch: answer("https://p16-sign.tiktokcdn-us.com/old.jpeg") });
    const m = await addEmbed(db, { userId: AUTHOR, postId, link });
    const calls: string[] = [];
    const fresh = (thumb: string) => (async (url: string) => { calls.push(url); return Response.json({ title: "Night market", thumbnail_url: thumb }); }) as unknown as typeof fetch;
    const t0 = new Date("2026-12-18T10:00:00Z");

    expect(await refreshEmbedThumb(db, m.id, { fetch: fresh("https://p16-sign.tiktokcdn-us.com/new.jpeg"), now: t0 })).toBe("https://p16-sign.tiktokcdn-us.com/new.jpeg");
    expect(calls).toEqual([`https://www.tiktok.com/oembed?url=${encodeURIComponent("https://www.tiktok.com/@wanderer/video/7312345678901234567")}`]);
    expect((await embedThumbFor(db, m.id, AUTHOR))!.url).toBe("https://p16-sign.tiktokcdn-us.com/new.jpeg");

    // Within the hour: no second request, whoever asks.
    expect(await refreshEmbedThumb(db, m.id, { fetch: fresh("https://p16-sign.tiktokcdn-us.com/newer.jpeg"), now: new Date(t0.getTime() + 59 * 60_000) })).toBeNull();
    expect(calls).toHaveLength(1);
    // An hour on it may ask again; the same picture, or one from a host we do not load, changes nothing.
    expect(await refreshEmbedThumb(db, m.id, { fetch: fresh("https://p16-sign.tiktokcdn-us.com/new.jpeg"), now: new Date(t0.getTime() + 61 * 60_000) })).toBeNull();
    expect(await refreshEmbedThumb(db, m.id, { fetch: fresh("https://evil.example/x.jpeg"), now: new Date(t0.getTime() + 125 * 60_000) })).toBeNull();
    expect(calls).toHaveLength(3);
    expect((await embedThumbFor(db, m.id, AUTHOR))!.url).toBe("https://p16-sign.tiktokcdn-us.com/new.jpeg");
    // oEmbed down: nothing changes, and the hour still counts.
    expect(await refreshEmbedThumb(db, m.id, { fetch: (async () => { throw new Error("down"); }) as unknown as typeof fetch, now: new Date(t0.getTime() + 190 * 60_000) })).toBeNull();

    const yt = await addEmbed(db, { userId: AUTHOR, postId, link: await resolveEmbed("https://youtu.be/aqz-KE-bpKQ", { fetch: answer("https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg") }) });
    expect(await refreshEmbedThumb(db, yt.id, { fetch: fresh("https://i.ytimg.com/vi/other.jpg"), now: t0 })).toBeNull();
    expect(await refreshEmbedThumb(db, "not-a-uuid", { fetch: fresh("x") })).toBeNull();
    expect(calls).toHaveLength(3);
    await removeMedia(db, { userId: AUTHOR, postId, mediaId: m.id });
    await removeMedia(db, { userId: AUTHOR, postId, mediaId: yt.id });
  });
});

describe("avatars", () => {
  it("swap and clear, returning the old file each time", async () => {
    const p1 = avatarMediaPath(AUTHOR, "image/webp");
    const p2 = avatarMediaPath(AUTHOR, "image/jpeg");
    const first = await setAvatar(db, AUTHOR, p1);
    expect(first.previous).toBeNull();
    expect(first.avatarUrl).toMatch(new RegExp(`^/api/media/avatar/${AUTHOR}\\?v=`));
    expect((await setAvatar(db, AUTHOR, p2)).previous).toBe(p1);
    expect(await avatarForServe(db, AUTHOR)).toEqual({ path: p2, mime: "image/jpeg" });
    await expect(setAvatar(db, AUTHOR, avatarMediaPath(STRANGER, "image/png"))).rejects.toMatchObject({ code: "bad_path" });
    expect(await clearAvatar(db, AUTHOR)).toEqual({ previous: p2 });
    expect(await avatarForServe(db, AUTHOR)).toBeNull();
  });
});

describe("storage (local Supabase)", () => {
  it("uploads a scrubbed file, serves byte ranges, and deletes it", async () => {
    const clean = scrubMedia(PNG, "image/png");
    const path = postMediaPath(postId, clean.mime);
    stored.push(path);
    await uploadObject(path, clean.bytes, clean.mime);

    const all = await downloadObject(path);
    expect(all?.status).toBe(200);
    expect(new Uint8Array(await new Response(all!.body).arrayBuffer())).toEqual(clean.bytes);

    const part = await downloadObject(path, { range: "bytes=0-7" });
    expect(part?.status).toBe(206);
    expect(part?.headers["content-range"]).toBe(`bytes 0-7/${clean.bytes.length}`);
    expect([...new Uint8Array(await new Response(part!.body).arrayBuffer())]).toEqual([...clean.bytes.subarray(0, 8)]);

    await expect(uploadObject(path, clean.bytes, clean.mime)).rejects.toMatchObject({ code: "storage_failed" }); // never overwrites
    await deleteObjects([path]);
    expect(await downloadObject(path)).toBeNull();
  });
});
