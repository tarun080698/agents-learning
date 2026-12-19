import "../../../packages/social/test/setup";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import type { Dossier } from "@trip/protocol";
import { addEmbed, draftForTrip, ensureProfile, resolveEmbed } from "@trip/social";
import { embedSchedule, runEmbedPass, startEmbedScheduler } from "../src/embeds";

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const fixture = JSON.parse(readFileSync(new URL("../../../packages/social/test/fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;
const AUTHOR = randomUUID();
const tag = randomBytes(3).toString("hex");
let postId = "";

beforeAll(async () => {
  await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
           values (${AUTHOR}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`embeds-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
  await ensureProfile(db, { id: AUTHOR, email: `embeds-${tag}@trip.local`, isGuest: false });
  const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'ready', ${fixture.title}, ${`t_${randomBytes(9).toString("base64url")}`}) returning id`;
  postId = (await draftForTrip(db, { userId: AUTHOR, tripId: t!.id, dossier: { ...fixture, tripId: t!.id }, debrief: null })).id;
});

afterAll(async () => {
  await db`delete from trips where owner_id = ${AUTHOR}`;
  await db`delete from auth.users where id = ${AUTHOR}`;
  await db.end();
});

afterEach(() => { vi.useRealTimers(); delete process.env.EMBED_REFRESH; });

describe("the refresh schedule", () => {
  it("is small by default and can be tuned, within limits", () => {
    expect(embedSchedule({})).toEqual({ everyMs: 15 * 60_000, batch: 10, ageDays: { signed: 3, youtube: 30 } });
    expect(embedSchedule({ EMBED_REFRESH_MINUTES: "5", EMBED_REFRESH_BATCH: "4", EMBED_REFRESH_DAYS: "7" })).toEqual({ everyMs: 5 * 60_000, batch: 4, ageDays: { signed: 7, youtube: 70 } });
    expect(embedSchedule({ EMBED_REFRESH_BATCH: "5000", EMBED_REFRESH_MINUTES: "0", EMBED_REFRESH_DAYS: "9999" })).toEqual({ everyMs: 60_000, batch: 50, ageDays: { signed: 60, youtube: 365 } });
    expect(embedSchedule({ EMBED_REFRESH_BATCH: "lots", EMBED_REFRESH_MINUTES: "", EMBED_REFRESH_DAYS: undefined })).toEqual({ everyMs: 15 * 60_000, batch: 10, ageDays: { signed: 3, youtube: 30 } });
  });
});

describe("an embed refresh pass", () => {
  it("asks oEmbed again for a stale embed, stores the new picture, and logs counts only", async () => {
    const link = "https://www.tiktok.com/@wanderer/video/7312345678901234567";
    const resolved = await resolveEmbed(link, { fetch: (async () => Response.json({ title: "Night market in Hoi An", thumbnail_url: "https://p16-sign.tiktokcdn-us.com/old.jpeg" })) as unknown as typeof fetch });
    const m = await addEmbed(db, { userId: AUTHOR, postId, link: resolved });
    await db`update post_media set created_at = now() - interval '5 days' where id = ${m.id}`;
    const asked: string[] = [];
    const fetch = (async (url: string) => { asked.push(url); return Response.json({ title: "Night market in Hoi An", thumbnail_url: "https://p16-sign.tiktokcdn-us.com/new.jpeg" }); }) as unknown as typeof globalThis.fetch;
    const logs: { event: string; data: Record<string, unknown> }[] = [];
    const r = await runEmbedPass(db, { postId, fetch, metaToken: null, pauseMs: 0, log: (event, data) => logs.push({ event, data }) });
    expect(r).toMatchObject({ checked: 1, refreshed: 1, failed: 0 });
    expect(asked).toEqual([`https://www.tiktok.com/oembed?url=${encodeURIComponent(link)}`]);
    const [row] = await db<{ embed: { thumbnail: string } }[]>`select embed from post_media where id = ${m.id}`;
    expect(row!.embed.thumbnail).toBe("https://p16-sign.tiktokcdn-us.com/new.jpeg");
    expect(logs).toEqual([{ event: "embeds.refresh", data: { checked: 1, refreshed: 1, unchanged: 0, failed: 0, broken: 0, retried: 0, paused: null } }]);
    expect(JSON.stringify(logs)).not.toMatch(/tiktok|Hoi An|wanderer/);

    // Nothing is due straight after, and a quiet pass says nothing.
    const quiet: unknown[] = [];
    expect((await runEmbedPass(db, { postId, fetch, metaToken: null, log: (e) => quiet.push(e) })).checked).toBe(0);
    expect(quiet).toEqual([]);
    await db`delete from post_media where id = ${m.id}`;
  });
});

describe("the scheduler", () => {
  const schedule = { everyMs: 5 * 60_000, batch: 5, ageDays: { signed: 3, youtube: 30 } };
  // A stand-in for the pool: callable as a tag or as a helper, with the two helpers the query builder uses.
  const stub = (fn: (...args: unknown[]) => unknown) => Object.assign(fn, { json: (x: unknown) => x, array: (x: unknown) => x }) as unknown as postgres.Sql;
  const brokenDb = stub(() => { throw new Error("postgres://user:secret@host/db"); });

  it("runs a minute after start and then on its interval, survives a failing pass without leaking why, and stops on abort", async () => {
    vi.useFakeTimers();
    const logs: { event: string; data: Record<string, unknown> }[] = [];
    const ctl = new AbortController();
    startEmbedScheduler(brokenDb, { log: (event, data) => logs.push({ event, data }), signal: ctl.signal, schedule });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(logs).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(logs).toEqual([{ event: "embeds.refresh_failed", data: { error: "Error" } }]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(logs).toHaveLength(2);
    expect(JSON.stringify(logs)).not.toMatch(/secret|postgres/);
    ctl.abort();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(logs).toHaveLength(2);
  });

  it("is off with EMBED_REFRESH=0", async () => {
    vi.useFakeTimers();
    process.env.EMBED_REFRESH = "0";
    const logs: unknown[] = [];
    startEmbedScheduler(brokenDb, { log: (e) => logs.push(e), signal: new AbortController().signal, schedule });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(logs).toEqual([]);
  });

  it("does not start a second pass while one is still running", async () => {
    vi.useFakeTimers();
    let release: () => void = () => undefined;
    const slow = stub((first) => (Array.isArray(first) && "raw" in first ? new Promise<never>((_, reject) => { release = () => reject(new Error("done")); }) : {}));
    const logs: unknown[] = [];
    const ctl = new AbortController();
    startEmbedScheduler(slow, { log: (e) => logs.push(e), signal: ctl.signal, schedule });
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(logs).toEqual([]);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(logs).toHaveLength(1);
    ctl.abort();
  });
});
