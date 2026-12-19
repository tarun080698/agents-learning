import "./setup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import type { Dossier } from "@trip/protocol";
import { addEmbed, deleteObjects, draftForTrip, ensureProfile, fetchOembed, getDraft, refreshStaleEmbedThumbs, resolveEmbed } from "../src/index";

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const fixture = JSON.parse(readFileSync(new URL("./fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;

const AUTHOR = randomUUID();
const tag = randomBytes(3).toString("hex");
const NOW = new Date("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
let postId = "";
let n = 0;

const TT_OLD = "https://p16-sign.tiktokcdn-us.com/old.jpeg";
const TT_NEW = "https://p16-sign.tiktokcdn-us.com/new.jpeg";
const YT = "https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg";
const IG_OLD = "https://scontent.cdninstagram.com/old.jpg";

/** A fake internet: oEmbed answers by provider, pictures by URL. Every request is recorded. */
function internet(o: { tiktok?: () => Response; youtube?: () => Response; instagram?: () => Response; pictures?: Record<string, number> } = {}) {
  const calls: string[] = [];
  const fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (init?.signal?.aborted) throw new Error("aborted");
    if (url.startsWith("https://www.tiktok.com/oembed")) return (o.tiktok ?? (() => Response.json({ title: "Night market", thumbnail_url: TT_NEW })))();
    if (url.startsWith("https://www.youtube.com/oembed")) return (o.youtube ?? (() => Response.json({ title: "Clip", thumbnail_url: YT })))();
    if (url.startsWith("https://graph.facebook.com/")) return (o.instagram ?? (() => Response.json({ title: "Lanterns", thumbnail_url: "https://scontent.cdninstagram.com/new.jpg" })))();
    return new Response(null, { status: o.pictures?.[url] ?? 200 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls, oembed: () => calls.filter((u) => u.includes("oembed")) };
}

/** An embed on the post, made `age` days before NOW, with a stored picture (or none). */
async function embed(link: string, thumb: string | null, age: number, extra: Record<string, unknown> = {}): Promise<string> {
  n += 1;
  const resolved = await resolveEmbed(link, { fetch: (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch, metaToken: null });
  const m = await addEmbed(db, { userId: AUTHOR, postId, link: { ...resolved, url: link } });
  await db`update post_media set created_at = ${new Date(NOW.getTime() - age * DAY)}, embed = embed || ${db.json({ thumbnail: thumb, ...extra } as never)}::jsonb where id = ${m.id}`;
  return m.id;
}

const state = async (id: string) => (await db<{ embed: Record<string, unknown> }[]>`select embed from post_media where id = ${id}`)[0]!.embed;
const tt = (id: string) => `https://www.tiktok.com/@wanderer/video/73123456789012345${String(id).padStart(2, "0")}`;
const reset = () => db`delete from post_media where post_id = ${postId}`;
const run = (fake: ReturnType<typeof internet>, o: Parameters<typeof refreshStaleEmbedThumbs>[1] = {}) =>
  refreshStaleEmbedThumbs(db, { postId, now: NOW, fetch: fake.fetch, metaToken: null, pauseMs: 0, sleep: async () => undefined, ...o });

beforeAll(async () => {
  await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
           values (${AUTHOR}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`embeds-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
  await ensureProfile(db, { id: AUTHOR, email: `embeds-${tag}@trip.local`, isGuest: false });
  const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'ready', ${fixture.title}, ${`t_${randomBytes(9).toString("base64url")}`}) returning id`;
  postId = (await draftForTrip(db, { userId: AUTHOR, tripId: t!.id, dossier: { ...fixture, tripId: t!.id }, debrief: null })).id;
});

afterAll(async () => {
  await deleteObjects([]).catch(() => undefined);
  await db`delete from trips where owner_id = ${AUTHOR}`;
  await db`delete from auth.users where id = ${AUTHOR}`;
  await db.end();
});

describe("fetchOembed", () => {
  const link = "https://www.tiktok.com/@wanderer/video/7312345678901234567";
  it("says why an answer is missing", async () => {
    const answer = (res: () => Response | Promise<Response>) => ({ fetch: (async () => res()) as unknown as typeof fetch, metaToken: null });
    expect(await fetchOembed(link, answer(() => Response.json({ title: "T", author_name: "A", thumbnail_url: TT_NEW })))).toEqual({ state: "ok", info: { title: "T", author: "A", thumbnail: TT_NEW } });
    expect(await fetchOembed(link, answer(() => Response.json({ title: "T", thumbnail_url: "http://insecure.example/x.jpg" })))).toMatchObject({ state: "ok", info: { thumbnail: null } });
    expect(await fetchOembed(link, answer(() => new Response("", { status: 404 })))).toEqual({ state: "gone", status: 404 });
    expect(await fetchOembed(link, answer(() => new Response("", { status: 410 })))).toEqual({ state: "gone", status: 410 });
    expect(await fetchOembed(link, answer(() => new Response("", { status: 429 })))).toEqual({ state: "error", status: 429 });
    expect(await fetchOembed(link, answer(() => new Response("", { status: 503 })))).toEqual({ state: "error", status: 503 });
    expect(await fetchOembed(link, answer(() => new Response("not json", { status: 200 })))).toEqual({ state: "error", status: null });
    expect(await fetchOembed(link, answer(() => { throw new Error("down"); }))).toEqual({ state: "error", status: null });
    // YouTube answers 401 for a private or not embeddable video; TikTok's 401 is not a verdict.
    expect(await fetchOembed("https://youtu.be/aqz-KE-bpKQ", answer(() => new Response("", { status: 401 })))).toEqual({ state: "gone", status: 401 });
    expect(await fetchOembed(link, answer(() => new Response("", { status: 401 })))).toEqual({ state: "error", status: 401 });
    // Instagram's oEmbed needs a Meta token; the token goes in a header, never the URL.
    expect(await fetchOembed("https://www.instagram.com/p/C00000001x/", { metaToken: null })).toEqual({ state: "skipped" });
    const seen: { url: string; headers: Record<string, string> }[] = [];
    await fetchOembed("https://www.instagram.com/p/C00000001x/", { metaToken: "meta-secret", fetch: (async (url: string, init: RequestInit) => { seen.push({ url, headers: init.headers as Record<string, string> }); return Response.json({}); }) as unknown as typeof fetch });
    expect(seen[0]!.url).not.toContain("meta-secret");
    expect(seen[0]!.headers.authorization).toBe("Bearer meta-secret");
    expect(await fetchOembed("https://example.com/video", {})).toEqual({ state: "gone", status: 400 });
  });
});

describe("refreshing stale embed thumbnails", () => {
  it("checks only embeds past their age, newest picture first on the page, and leaves YouTube to its slower clock", async () => {
    await reset();
    const stale = await embed(tt("01"), TT_OLD, 4);
    const fresh = await embed(tt("02"), TT_OLD, 1);
    const yt = await embed("https://youtu.be/aqz-KE-bpKQ", YT, 10);
    const fake = internet();
    const r = await run(fake);
    expect(r).toMatchObject({ checked: 1, refreshed: 1, failed: 0, retried: 0, paused: [] });
    expect((await state(stale)).thumbnail).toBe(TT_NEW);
    expect((await state(fresh)).thumbnail).toBe(TT_OLD);
    expect((await state(yt)).thumbnail).toBe(YT);
    expect(fake.oembed()).toHaveLength(1);
    const after = await state(stale);
    expect(after).toMatchObject({ thumbFailures: 0 });
    expect(after.thumbNextAt).toBe(new Date(NOW.getTime() + 3 * DAY).toISOString());
    // The reader sees the proxied URL, never the provider's.
    expect((await getDraft(db, AUTHOR, postId)).media.find((m) => m.id === stale)!.embed!.thumbnail).toBe(`/api/media/${stale}/thumb`);

    // Nothing is due straight after; three days on the same embed is due again, and a month on YouTube too.
    expect((await run(internet())).checked).toBe(0);
    expect((await run(internet(), { now: new Date(NOW.getTime() + 3 * DAY + 1000) })).checked).toBe(2);
    const later = internet();
    expect((await run(later, { now: new Date(NOW.getTime() + 31 * DAY) })).checked).toBe(3);
    expect(later.oembed().some((u) => u.includes("youtube.com/oembed"))).toBe(true);
  });

  it("works through a small batch at a time, with a pause between requests", async () => {
    await reset();
    for (const i of [1, 2, 3, 4]) await embed(tt(`1${i}`), TT_OLD, 4 + i);
    const pauses: number[] = [];
    const fake = internet();
    const r = await run(fake, { batch: 3, pauseMs: 250, sleep: async (ms) => { pauses.push(ms); } });
    expect(r.checked).toBe(3);
    expect(pauses).toEqual([250, 250]);
    const rest = await run(fake, { batch: 3 });
    expect(rest.checked).toBe(1);
    // The most overdue embed went first.
    expect(fake.oembed()[0]).toContain(encodeURIComponent(tt("14")));
  });

  it("stops between items when the worker is shutting down", async () => {
    await reset();
    await embed(tt("21"), TT_OLD, 5);
    await embed(tt("22"), TT_OLD, 5);
    let stop = false;
    const fake = internet({ tiktok: () => { stop = true; return Response.json({ thumbnail_url: TT_NEW }); } });
    expect((await run(fake, { shouldStop: () => stop })).checked).toBe(1);
  });

  it("holds nothing against an embed when the provider itself fails, retries in an hour, and sets a failing provider aside", async () => {
    await reset();
    const ids = [];
    for (const i of [1, 2, 3, 4]) ids.push(await embed(tt(`3${i}`), TT_OLD, 5));
    const ok = await embed("https://youtu.be/aqz-KE-bpKQ", YT, 40);
    const down = internet({ tiktok: () => new Response("", { status: 503 }) });
    const r = await run(down, { batch: 10 });
    expect(r).toMatchObject({ checked: 4, retried: 3, refreshed: 0, failed: 0, paused: ["tiktok"] });
    // Three TikTok embeds were tried, then TikTok was left alone while YouTube went on.
    expect(down.oembed().filter((u) => u.includes("tiktok.com"))).toHaveLength(3);
    expect(down.oembed().filter((u) => u.includes("youtube.com"))).toHaveLength(1);
    const tried = await Promise.all(ids.map(state));
    expect(tried.filter((s) => s.thumbCheckedAt != null)).toHaveLength(3);
    for (const s of tried.filter((x) => x.thumbCheckedAt != null)) {
      expect(s).toMatchObject({ thumbnail: TT_OLD });
      expect(s.thumbFailures).toBeUndefined();
      expect(s.thumbNextAt).toBe(new Date(NOW.getTime() + 3_600_000).toISOString());
    }
    expect((await state(ok)).thumbnail).toBe(YT);
    // A fifty-nine-minute-old attempt is left alone; an hour on, they are asked again.
    expect((await run(internet(), { now: new Date(NOW.getTime() + 59 * 60_000) })).checked).toBe(1);
    const again = await run(internet(), { now: new Date(NOW.getTime() + 61 * 60_000) });
    expect(again).toMatchObject({ checked: 3, refreshed: 3 });
  });

  it("drops the picture of a post that is gone, so the page shows a link card, and takes it back when the post returns", async () => {
    await reset();
    const id = await embed(tt("41"), TT_OLD, 5);
    const r = await run(internet({ tiktok: () => new Response("", { status: 404 }) }));
    expect(r).toMatchObject({ checked: 1, failed: 1, broken: 1 });
    expect(await state(id)).toMatchObject({ thumbnail: null, thumbBroken: true, thumbFailures: 1 });
    const media = (await getDraft(db, AUTHOR, postId)).media.find((m) => m.id === id)!;
    expect(media.embed).toMatchObject({ thumbnail: null });
    expect(media.url).toBe(tt("41"));
    // Backed off: not asked again for two ages (six days), then it is, and a good answer restores the picture.
    expect((await run(internet(), { now: new Date(NOW.getTime() + 5 * DAY) })).checked).toBe(0);
    const back = await run(internet(), { now: new Date(NOW.getTime() + 6 * DAY + 1000) });
    expect(back).toMatchObject({ checked: 1, refreshed: 1 });
    const s = await state(id);
    expect(s).toMatchObject({ thumbnail: TT_NEW, thumbFailures: 0 });
    expect(s.thumbBroken).toBeUndefined();
  });

  it("keeps a stored picture that still loads, and counts failures (doubling the wait) for one that does not, until it is dropped", async () => {
    await reset();
    const alive = await embed(tt("51"), TT_OLD, 5);
    const noPicture = { tiktok: () => Response.json({ title: "No picture" }) };
    expect(await run(internet({ ...noPicture, pictures: { [TT_OLD]: 200 } }))).toMatchObject({ checked: 1, unchanged: 1, failed: 0 });
    expect(await state(alive)).toMatchObject({ thumbnail: TT_OLD, thumbFailures: 0 });

    await reset();
    const dying = await embed(tt("52"), TT_OLD, 5);
    const dead = internet({ ...noPicture, pictures: { [TT_OLD]: 403 } });
    let at = NOW.getTime();
    expect(await run(dead, { now: new Date(at) })).toMatchObject({ failed: 1, broken: 0 });
    expect(await state(dying)).toMatchObject({ thumbnail: TT_OLD, thumbFailures: 1, thumbNextAt: new Date(at + 6 * DAY).toISOString() });
    at += 6 * DAY + 1000;
    expect(await run(dead, { now: new Date(at) })).toMatchObject({ failed: 1, broken: 0 });
    expect(await state(dying)).toMatchObject({ thumbFailures: 2, thumbNextAt: new Date(at + 12 * DAY).toISOString() });
    at += 12 * DAY + 1000;
    expect(await run(dead, { now: new Date(at) })).toMatchObject({ failed: 1, broken: 1 });
    expect(await state(dying)).toMatchObject({ thumbnail: null, thumbBroken: true, thumbFailures: 3, thumbNextAt: new Date(at + 24 * DAY).toISOString() });
  });

  it("does not ask Instagram without a Meta token, and uses it (in a header) when there is one", async () => {
    await reset();
    const ig = await embed("https://www.instagram.com/p/C00000001x/", IG_OLD, 5);
    const none = internet();
    expect(await run(none)).toMatchObject({ checked: 0 });
    expect(none.calls).toEqual([]);
    expect(await state(ig)).toMatchObject({ thumbnail: IG_OLD });
    const some = internet();
    expect(await run(some, { metaToken: "meta-token" })).toMatchObject({ checked: 1, refreshed: 1 });
    expect(some.calls.every((u) => !u.includes("meta-token"))).toBe(true);
    expect((await state(ig)).thumbnail).toBe("https://scontent.cdninstagram.com/new.jpg");
  });

  it("never refuses a picture host it would not load, and leaves removed posts alone", async () => {
    await reset();
    const odd = await embed(tt("61"), TT_OLD, 5);
    const bad = internet({ tiktok: () => Response.json({ thumbnail_url: "https://evil.example/x.jpg" }) });
    expect(await run(bad)).toMatchObject({ checked: 1, refreshed: 0, unchanged: 1 });
    expect((await state(odd)).thumbnail).toBe(TT_OLD);
    await db`update posts set status = 'removed' where id = ${postId}`;
    await db`update post_media set embed = embed - 'thumbNextAt' - 'thumbCheckedAt' where id = ${odd}`;
    expect((await run(internet())).checked).toBe(0);
    await db`update posts set status = 'draft' where id = ${postId}`;
  });

  it("takes each embed once when two passes run at the same time", async () => {
    await reset();
    for (const i of [1, 2, 3]) await embed(tt(`7${i}`), TT_OLD, 5);
    const fake = internet();
    const [a, b] = await Promise.all([run(fake, { batch: 5 }), run(fake, { batch: 5 })]);
    expect(a.checked + b.checked).toBe(3);
    expect(fake.oembed()).toHaveLength(3);
  });
});
