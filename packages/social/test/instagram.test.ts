import "./setup";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import type { Dossier } from "@trip/protocol";
import {
  addEmbed, deauthorizeInstagram, deleteInstagramData, disconnectInstagram, draftForTrip, ensureProfile, exchangeInstagramCode, fetchInstagramItem,
  fetchInstagramMedia, getDraft, importInstagramMedia, instagramAuthorizeUrl, instagramConfig, instagramConnection, instagramDeletionCode, instagramProfile,
  instagramToken, listInstagramMedia, openSecret, parseSignedRequest, readInstagramDeletionCode, refreshInstagramToken, resolveEmbed, saveInstagramConnection,
  sealSecret,
} from "../src/index";

/*
 * Instagram is never called: every request goes to a fake that answers like the Instagram API with Instagram Login
 * and records what it was asked. The stored-connection tests run the migration's own SQL against a temporary table,
 * so they work before the migration is applied and leave nothing behind.
 */

const KEY_HEX = randomBytes(32).toString("hex");
const ENV = ["IG_IMPORT", "INSTAGRAM_APP_ID", "INSTAGRAM_APP_SECRET", "APP_ENCRYPTION_KEY"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

function configure(over: Partial<Record<(typeof ENV)[number], string | undefined>> = {}): void {
  const values = { IG_IMPORT: "1", INSTAGRAM_APP_ID: "1234567890", INSTAGRAM_APP_SECRET: "app-secret-value", APP_ENCRYPTION_KEY: KEY_HEX, ...over };
  for (const k of ENV) {
    const v = values[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

beforeEach(() => configure());
afterAll(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

interface Call { url: URL; method: string; body: string }
type Answer = { status?: number; json: unknown } | ((url: URL, init: RequestInit) => { status?: number; json: unknown });

/** A fake fetch: routes on host + path, answers JSON, and keeps every call. */
function fakeIg(routes: Record<string, Answer>) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, method: init.method ?? "GET", body: typeof init.body === "string" ? init.body : "" });
    const route = routes[`${url.host}${url.pathname}`];
    if (!route) return new Response(JSON.stringify({ error: { message: "no route", code: 100 } }), { status: 404 });
    const a = typeof route === "function" ? route(url, init) : route;
    return new Response(typeof a.json === "string" ? a.json : JSON.stringify(a.json), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: fn, calls };
}

/** The error a promise rejects with (fails the test if it resolves). */
async function caught(p: Promise<unknown>): Promise<Error & { code: string; status: number }> {
  try { await p; } catch (e) { return e as Error & { code: string; status: number }; }
  throw new Error("expected a rejection");
}

const CDN = "https://scontent-lhr8-1.cdninstagram.com/v/t51.2885-15/photo.jpg?_nc_ht=x&oh=sig";
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id, caption: "Lanterns over the Thu Bon\n\nHoi An at dusk", media_type: "IMAGE", media_url: CDN,
  permalink: `https://www.instagram.com/p/C${id.slice(-8)}x/`, timestamp: "2026-11-02T11:30:00+0000", username: "wanderer", ...over,
});

describe("sealed secrets", () => {
  it("round-trips, with a fresh nonce each time", () => {
    const a = sealSecret("IGAA-token", "instagram-token:u1");
    const b = sealSecret("IGAA-token", "instagram-token:u1");
    expect(a).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(a).not.toEqual(b);
    expect(a).not.toContain("IGAA");
    expect(openSecret(a, "instagram-token:u1")).toBe("IGAA-token");
  });

  it("opens only in the context it was sealed for, and only untouched", () => {
    const s = sealSecret("IGAA-token", "instagram-token:u1");
    expect(() => openSecret(s, "instagram-token:u2")).toThrow(expect.objectContaining({ code: "sealed" }));
    const [v, iv, body, tag] = s.split(".");
    const flipped = Buffer.from(body!, "base64url");
    flipped[0] = flipped[0]! ^ 1;
    expect(() => openSecret([v, iv, flipped.toString("base64url"), tag].join("."), "instagram-token:u1")).toThrow(expect.objectContaining({ code: "sealed" }));
    expect(() => openSecret("v1.abc", "instagram-token:u1")).toThrow(expect.objectContaining({ code: "sealed" }));
  });

  it("refuses to run without a 32-byte key, and takes one in base64 too", () => {
    configure({ APP_ENCRYPTION_KEY: undefined });
    expect(() => sealSecret("x", "c")).toThrow(expect.objectContaining({ code: "not_configured", status: 503 }));
    configure({ APP_ENCRYPTION_KEY: "abcd" });
    expect(() => sealSecret("x", "c")).toThrow(expect.objectContaining({ code: "not_configured" }));
    configure({ APP_ENCRYPTION_KEY: Buffer.from(KEY_HEX, "hex").toString("base64") });
    const s = sealSecret("x", "c");
    configure();
    expect(openSecret(s, "c")).toBe("x");
  });
});

describe("Instagram configuration and sign-in", () => {
  it("is off without the flag, and refuses to run half set up", () => {
    configure({ IG_IMPORT: undefined });
    expect(() => instagramConfig()).toThrow(expect.objectContaining({ code: "not_found", status: 404 }));
    configure({ INSTAGRAM_APP_SECRET: undefined });
    expect(() => instagramConfig()).toThrow(expect.objectContaining({ code: "not_configured", status: 503 }));
    configure({ APP_ENCRYPTION_KEY: undefined });
    expect(() => instagramConfig()).toThrow(expect.objectContaining({ code: "not_configured" }));
    configure();
    expect(instagramConfig()).toEqual({ appId: "1234567890", appSecret: "app-secret-value" });
  });

  it("sends the traveler to Instagram's consent screen for basic access only", () => {
    const u = new URL(instagramAuthorizeUrl({ redirectUri: "https://trip.example/api/instagram/callback", state: "st4te" }));
    expect(`${u.origin}${u.pathname}`).toBe("https://www.instagram.com/oauth/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: "1234567890", redirect_uri: "https://trip.example/api/instagram/callback", response_type: "code", scope: "instagram_business_basic", state: "st4te",
    });
  });

  it.each([
    ["the current shape", { data: [{ access_token: "SHORT-TOKEN", user_id: "17841400000000001", permissions: ["instagram_business_basic"] }] }],
    // Raw text: the id is a JSON number too large for a double, as Instagram sends it.
    ["the older flat shape", '{"access_token":"SHORT-TOKEN","user_id":17841400000000001,"permissions":"instagram_business_basic"}'],
  ])("trades the code for a long-lived token (%s)", async (_label, short) => {
    const ig = fakeIg({
      "api.instagram.com/oauth/access_token": { json: short },
      "graph.instagram.com/access_token": { json: { access_token: "LONG-TOKEN", token_type: "bearer", expires_in: 5_183_944 } },
    });
    const t = await exchangeInstagramCode("AQBx-code_value#_", "https://trip.example/api/instagram/callback", ig);
    expect(t).toMatchObject({ token: "LONG-TOKEN", igUserId: "17841400000000001", scopes: "instagram_business_basic" });
    expect(t.expiresAt.getTime() - Date.now()).toBeGreaterThan(59 * 24 * 3600 * 1000);
    const [first, second] = ig.calls;
    expect(first!.method).toBe("POST");
    expect(Object.fromEntries(new URLSearchParams(first!.body))).toEqual({
      client_id: "1234567890", client_secret: "app-secret-value", grant_type: "authorization_code", redirect_uri: "https://trip.example/api/instagram/callback", code: "AQBx-code_value",
    });
    expect(Object.fromEntries(second!.url.searchParams)).toEqual({ grant_type: "ig_exchange_token", client_secret: "app-secret-value", access_token: "SHORT-TOKEN" });
  });

  it("fails in its own words, never repeating a token or secret", async () => {
    await expect(exchangeInstagramCode("short", "https://x/cb", fakeIg({}))).rejects.toMatchObject({ code: "bad_code", status: 400 });
    const rejected = fakeIg({ "api.instagram.com/oauth/access_token": { status: 400, json: { error_type: "OAuthException", code: 400, error_message: "Invalid authorization code" } } });
    const err = await caught(exchangeInstagramCode("AQBx-code_value", "https://x/cb", rejected));
    expect(err.code).toBe("ig_failed");
    const leaky = fakeIg({
      "api.instagram.com/oauth/access_token": { json: { data: [{ access_token: "SHORT-TOKEN", user_id: "1784" }] } },
      "graph.instagram.com/access_token": { status: 400, json: { error: { message: "Error validating access token", type: "OAuthException", code: 190 } } },
    });
    const expired = await caught(exchangeInstagramCode("AQBx-code_value", "https://x/cb", leaky));
    expect(expired).toMatchObject({ code: "ig_expired", status: 409 });
    expect(JSON.stringify(expired) + expired.message).not.toMatch(/SHORT-TOKEN|app-secret-value/);
    const down = { fetch: (async () => { throw new TypeError("fetch failed for https://graph.instagram.com/?access_token=SECRET"); }) as unknown as typeof fetch };
    const failed = await caught(refreshInstagramToken("SECRET", down));
    expect(failed.code).toBe("ig_failed");
    expect(failed.message).not.toContain("SECRET");
  });

  it("refreshes a token and reads the profile", async () => {
    const ig = fakeIg({
      "graph.instagram.com/refresh_access_token": { json: { access_token: "FRESH", token_type: "bearer", expires_in: 5_184_000 } },
      "graph.instagram.com/v22.0/me": { json: { user_id: "17841400000000001", username: "wanderer", account_type: "MEDIA_CREATOR", id: "999" } },
    });
    expect((await refreshInstagramToken("OLD", ig)).token).toBe("FRESH");
    expect(Object.fromEntries(ig.calls[0]!.url.searchParams)).toEqual({ grant_type: "ig_refresh_token", access_token: "OLD" });
    expect(await instagramProfile("FRESH", ig)).toEqual({ igUserId: "17841400000000001", username: "wanderer", accountType: "MEDIA_CREATOR" });
  });
});

describe("Instagram media", () => {
  it("lists the account's posts with a known-host thumbnail and drops anything malformed", async () => {
    const ig = fakeIg({
      "graph.instagram.com/v22.0/me/media": {
        json: {
          data: [
            item("18000000000000001"),
            item("18000000000000002", { media_type: "VIDEO", media_url: "https://video.cdninstagram.com/v.mp4", thumbnail_url: "https://scontent.cdninstagram.com/reel.jpg", permalink: "https://www.instagram.com/reel/DAbCdEfGhIj/" }),
            item("18000000000000003", { media_url: "https://evil.example/pixel.jpg", caption: undefined, timestamp: "garbage" }),
            item("not-a-number"),
            item("18000000000000005", { permalink: "https://evil.example/p/abc/" }),
            item("18000000000000006", { permalink: undefined }),
          ],
          paging: { cursors: { after: "x" } },
        },
      },
    });
    const items = await fetchInstagramMedia("TOKEN", { ...ig, limit: 500 });
    expect(items).toEqual([
      { id: "18000000000000001", permalink: "https://www.instagram.com/p/C00000001x/", thumbnail: CDN, caption: "Lanterns over the Thu Bon\n\nHoi An at dusk", timestamp: "2026-11-02T11:30:00.000Z", type: "IMAGE" },
      { id: "18000000000000002", permalink: "https://www.instagram.com/reel/DAbCdEfGhIj/", thumbnail: "https://scontent.cdninstagram.com/reel.jpg", caption: "Lanterns over the Thu Bon\n\nHoi An at dusk", timestamp: "2026-11-02T11:30:00.000Z", type: "VIDEO" },
      { id: "18000000000000003", permalink: "https://www.instagram.com/p/C00000003x/", thumbnail: null, caption: "", timestamp: null, type: "IMAGE" },
    ]);
    const q = ig.calls[0]!.url.searchParams;
    expect(q.get("limit")).toBe("50");
    expect(q.get("fields")).toContain("permalink");
    expect(ig.calls.every((c) => c.url.host === "graph.instagram.com")).toBe(true);
  });

  it("reads one post, treating a refusal as not found but an expired token as expired", async () => {
    const ok = fakeIg({ "graph.instagram.com/v22.0/18000000000000001": { json: item("18000000000000001") } });
    expect(await fetchInstagramItem("TOKEN", "18000000000000001", ok)).toMatchObject({ id: "18000000000000001", username: "wanderer" });
    const none = fakeIg({});
    expect(await fetchInstagramItem("TOKEN", "../me", none)).toBeNull();
    expect(none.calls).toHaveLength(0);
    expect(await fetchInstagramItem("TOKEN", "18000000000000009", none)).toBeNull();
    const expired = fakeIg({ "graph.instagram.com/v22.0/18000000000000001": { status: 400, json: { error: { type: "OAuthException", code: 190 } } } });
    await expect(fetchInstagramItem("TOKEN", "18000000000000001", expired)).rejects.toMatchObject({ code: "ig_expired" });
  });

  it("checks the picked ids before touching anything", async () => {
    const db = (() => { throw new Error("no database expected"); }) as unknown as postgres.Sql;
    for (const mediaIds of [[], Array.from({ length: 21 }, (_, i) => `1800000000000${1000 + i}`), ["18000000000000001", "1 or 1=1"]]) {
      await expect(importInstagramMedia(db, { userId: randomUUID(), postId: randomUUID(), mediaIds })).rejects.toMatchObject({ code: "invalid", status: 400 });
    }
  });
});

/* ------------------------------------------------------------------ */
/* The stored connection, against a temporary copy of the migration     */
/* ------------------------------------------------------------------ */

// One connection, so the temporary table (which shadows public tables of the same name) is seen by every query.
const db = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
const fixture = JSON.parse(readFileSync(new URL("./fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;
const migration = readFileSync(new URL("../../../supabase/migrations/20261218140000_instagram.sql", import.meta.url), "utf8");
// The later migration's statements for this table (the app-scoped id column and its index).
const scopedMigration = readFileSync(new URL("../../../supabase/migrations/20261218170000_print_orders.sql", import.meta.url), "utf8")
  .split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter((x) => x.includes("public.instagram_connections")).join(";\n");
const AUTHOR = randomUUID();
const STRANGER = randomUUID();
const users = [AUTHOR, STRANGER];
const tag = randomBytes(3).toString("hex");
let postId = "";
const LONG = "IGAA-long-lived-token-value";
/** The token exchange's app-scoped id (the one Meta's callbacks name); the profile's is the professional account id. */
const SCOPED = "9000000000000001";

describe("the stored connection", () => {
  beforeAll(async () => {
    configure();
    // A temporary table cannot reference auth.users, so the copy drops that one constraint.
    await db.unsafe(migration.replaceAll("public.instagram_connections", "pg_temp.instagram_connections").replace(/references auth\.users\(id\) on delete cascade/, ""));
    await db.unsafe(scopedMigration.replaceAll("public.instagram_connections", "pg_temp.instagram_connections"));
    for (const [id, who] of [[AUTHOR, "author"], [STRANGER, "stranger"]] as const) {
      await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
               values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${who}-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
      await ensureProfile(db, { id, email: `${who}-${tag}@trip.local`, isGuest: false });
    }
    const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'ready', ${fixture.title}, ${`t_${randomBytes(9).toString("base64url")}`}) returning id`;
    postId = (await draftForTrip(db, { userId: AUTHOR, tripId: t!.id, dossier: { ...fixture, tripId: t!.id }, debrief: null })).id;
  });

  afterEach(async () => { await db`delete from pg_temp.instagram_connections`; });

  afterAll(async () => {
    await db`delete from trips where owner_id in ${db(users)}`;
    await db`delete from auth.users where id in ${db(users)}`;
    await db.end();
  });

  const connect = (userId: string, days = 60) =>
    saveInstagramConnection(db, userId, { token: LONG, expiresAt: new Date(Date.now() + days * 24 * 3600 * 1000), igUserId: SCOPED, scopes: "instagram_business_basic" },
      { igUserId: "17841400000000001", username: "wanderer", accountType: "BUSINESS" });

  it("keeps the token sealed, one account per traveler", async () => {
    const c = await connect(AUTHOR);
    expect(c).toMatchObject({ igUserId: "17841400000000001", username: "wanderer", accountType: "BUSINESS" });
    const [row] = await db<{ token_sealed: string }[]>`select token_sealed from pg_temp.instagram_connections where user_id = ${AUTHOR}`;
    expect(row!.token_sealed).not.toContain(LONG);
    expect(() => openSecret(row!.token_sealed, `instagram-token:${STRANGER}`)).toThrow();
    await connect(AUTHOR);
    expect((await db`select 1 from pg_temp.instagram_connections`).length).toBe(1);
    expect(await instagramConnection(db, STRANGER)).toBeNull();
    expect(await disconnectInstagram(db, AUTHOR)).toBe(true);
    expect(await disconnectInstagram(db, AUTHOR)).toBe(false);
  });

  it("hands out the token, refreshing it in its last ten days, and forgets an expired one", async () => {
    await expect(instagramToken(db, AUTHOR)).rejects.toMatchObject({ code: "ig_not_connected", status: 409 });
    await connect(AUTHOR);
    const none = fakeIg({});
    expect(await instagramToken(db, AUTHOR, none)).toEqual({ token: LONG, username: "wanderer", igUserId: "17841400000000001", igScopedId: SCOPED });
    expect(none.calls).toHaveLength(0);

    await db`update pg_temp.instagram_connections set token_expires_at = now() + interval '5 days', updated_at = now() - interval '50 days'`;
    const down = fakeIg({ "graph.instagram.com/refresh_access_token": { status: 500, json: { error: { message: "down", code: 2 } } } });
    expect((await instagramToken(db, AUTHOR, down)).token).toBe(LONG);
    const ig = fakeIg({ "graph.instagram.com/refresh_access_token": { json: { access_token: "IGAA-refreshed", expires_in: 5_184_000 } } });
    expect((await instagramToken(db, AUTHOR, ig)).token).toBe("IGAA-refreshed");
    expect(ig.calls[0]!.url.searchParams.get("access_token")).toBe(LONG);
    expect((await instagramConnection(db, AUTHOR))!.expiresAt > new Date(Date.now() + 59 * 24 * 3600 * 1000).toISOString()).toBe(true);
    expect((await instagramToken(db, AUTHOR, fakeIg({}))).token).toBe("IGAA-refreshed");

    await db`update pg_temp.instagram_connections set token_expires_at = now() - interval '1 minute'`;
    await expect(instagramToken(db, AUTHOR)).rejects.toMatchObject({ code: "ig_expired" });
    expect(await instagramConnection(db, AUTHOR)).toBeNull();
  });

  it("lists the traveler's posts, and drops a connection Instagram has revoked", async () => {
    await connect(AUTHOR);
    const ig = fakeIg({ "graph.instagram.com/v22.0/me/media": { json: { data: [item("18000000000000001")] } } });
    expect(await listInstagramMedia(db, AUTHOR, ig)).toMatchObject({ username: "wanderer", items: [{ id: "18000000000000001" }] });
    const revoked = fakeIg({ "graph.instagram.com/v22.0/me/media": { status: 401, json: { error: { type: "OAuthException", code: 190 } } } });
    await expect(listInstagramMedia(db, AUTHOR, revoked)).rejects.toMatchObject({ code: "ig_expired" });
    expect(await instagramConnection(db, AUTHOR)).toBeNull();
  });

  it("embeds the traveler's own posts, once each, and nobody else's", async () => {
    await connect(AUTHOR);
    const ig = fakeIg({
      "graph.instagram.com/v22.0/18000000000000001": { json: item("18000000000000001") },
      "graph.instagram.com/v22.0/18000000000000002": { json: item("18000000000000002", { media_type: "VIDEO", thumbnail_url: "https://scontent.cdninstagram.com/r.jpg", permalink: "https://www.instagram.com/reel/DAbCdEfGhIj/" }) },
      "graph.instagram.com/v22.0/18000000000000003": { json: item("18000000000000003", { username: "someone_else" }) },
    });
    const first = await importInstagramMedia(db, { userId: AUTHOR, postId, mediaIds: ["18000000000000001", "18000000000000002", "18000000000000003", "18000000000000004"], ...ig });
    expect(first.skipped).toEqual(["18000000000000003", "18000000000000004"]);
    expect(first.added).toHaveLength(2);
    expect(first.added[0]).toMatchObject({ kind: "embed", provider: "instagram", url: "https://www.instagram.com/p/C00000001x/", embed: { title: "Lanterns over the Thu Bon Hoi An at dusk", author: "wanderer" } });
    expect(first.added[1]).toMatchObject({ provider: "instagram", url: "https://www.instagram.com/reel/DAbCdEfGhIj/" });
    const stored = await db<{ embed: Record<string, unknown> }[]>`select embed from post_media where post_id = ${postId} order by ord`;
    expect(stored.map((r) => r.embed.frame)).toEqual(["https://www.instagram.com/p/C00000001x/embed", "https://www.instagram.com/reel/DAbCdEfGhIj/embed"]);
    expect(stored[0]!.embed.thumbnail).toBe(CDN);
    expect(stored[0]!.embed.imported).toEqual({ from: "instagram", igUser: "17841400000000001", igScoped: SCOPED, media: "18000000000000001" });

    const again = await importInstagramMedia(db, { userId: AUTHOR, postId, mediaIds: ["18000000000000001"], ...ig });
    expect(again).toEqual({ added: [], skipped: ["18000000000000001"] });
    expect((await getDraft(db, AUTHOR, postId)).media).toHaveLength(2);

    await expect(importInstagramMedia(db, { userId: STRANGER, postId, mediaIds: ["18000000000000001"], ...ig })).rejects.toMatchObject({ code: "not_found" });
    expect(ig.calls.every((c) => c.url.host === "graph.instagram.com" && c.url.searchParams.get("access_token") === LONG)).toBe(true);
  });
  it("answers Meta's deauthorize and data-deletion callbacks, verified with the app secret", async () => {
    const signed = (payload: object, secret = "app-secret-value") => {
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      return `${createHmac("sha256", secret).update(body).digest("base64url")}.${body}`;
    };
    const now = Math.floor(Date.now() / 1000);
    expect(parseSignedRequest(signed({ algorithm: "HMAC-SHA256", issued_at: now, user_id: SCOPED }))).toEqual({ userId: SCOPED, issuedAt: now });
    // A long numeric id arrives as a JSON number; it must not lose digits.
    const raw = `{"algorithm":"HMAC-SHA256","issued_at":${now},"user_id":17841400000000001}`;
    const b64 = Buffer.from(raw).toString("base64url");
    expect(parseSignedRequest(`${createHmac("sha256", "app-secret-value").update(b64).digest("base64url")}.${b64}`)).toMatchObject({ userId: "17841400000000001" });
    expect(parseSignedRequest(signed({ algorithm: "HMAC-SHA256", user_id: SCOPED }, "wrong-secret"))).toBeNull();
    expect(parseSignedRequest(signed({ algorithm: "PLAINTEXT", user_id: SCOPED }))).toBeNull();
    expect(parseSignedRequest(signed({ algorithm: "HMAC-SHA256", user_id: "1; drop" }))).toBeNull();
    for (const bad of [null, "", "abc", "a.b.c", `${"x".repeat(5000)}`]) expect(parseSignedRequest(bad)).toBeNull();

    // Deauthorize removes the connection; the imported embeds stay until deletion is asked for.
    await connect(AUTHOR);
    const ig = fakeIg({ "graph.instagram.com/v22.0/18000000000000005": { json: item("18000000000000005", { permalink: "https://www.instagram.com/p/C00000005x/" }) } });
    const imported = await importInstagramMedia(db, { userId: AUTHOR, postId, mediaIds: ["18000000000000005"], ...ig });
    expect(imported.added).toHaveLength(1);
    const pasted = await addEmbed(db, { userId: AUTHOR, postId, link: await resolveEmbed("https://www.instagram.com/p/C00000009x/", { fetch: (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch, metaToken: null }) });
    expect(await deauthorizeInstagram(db, "not-an-id")).toEqual({ connections: 0 });
    expect(await deauthorizeInstagram(db, SCOPED)).toEqual({ connections: 1 });
    expect(await instagramConnection(db, AUTHOR)).toBeNull();
    const before = (await getDraft(db, AUTHOR, postId)).media.length;

    // Deletion: every imported embed (all of them, including earlier imports), never one the traveler pasted.
    await connect(AUTHOR);
    const removed = await deleteInstagramData(db, "17841400000000001");
    expect(removed.connections).toBe(1);
    expect(removed.embeds).toBeGreaterThanOrEqual(1);
    const after = (await getDraft(db, AUTHOR, postId)).media;
    expect(after).toHaveLength(before - removed.embeds);
    expect(after.some((m) => m.id === pasted.id)).toBe(true);
    expect(after.some((m) => m.id === imported.added[0]!.id)).toBe(false);
    expect(await deleteInstagramData(db, "17841400000000001")).toEqual({ connections: 0, embeds: 0 });

    // The confirmation code vouches for when and how much, and nothing else.
    const at = new Date("2026-12-18T10:20:30Z");
    const code = instagramDeletionCode({ at, removed: 3 });
    expect(code).toMatch(/^[a-z0-9]+$/);
    expect(readInstagramDeletionCode(code)).toEqual({ at, removed: 3 });
    expect(readInstagramDeletionCode(code.replace(/n3s/, "n4s"))).toBeNull();
    expect(readInstagramDeletionCode(`${code}0`)).toBeNull();
    expect(readInstagramDeletionCode("<script>")).toBeNull();
    configure({ INSTAGRAM_APP_SECRET: "rotated" });
    expect(readInstagramDeletionCode(code)).toBeNull();
    // The callbacks outlive the import: switching IG_IMPORT off must not leave Meta's deletion requests unanswered.
    configure({ IG_IMPORT: undefined });
    expect(parseSignedRequest(signed({ algorithm: "HMAC-SHA256", user_id: SCOPED }))).toMatchObject({ userId: SCOPED });
    expect(readInstagramDeletionCode(instagramDeletionCode({ at, removed: 1 }))).toEqual({ at, removed: 1 });
    // With no secret there is nothing to verify against: not found while import is off, not configured when it is on.
    configure({ IG_IMPORT: undefined, INSTAGRAM_APP_SECRET: undefined });
    expect(() => parseSignedRequest("a.b")).toThrow(expect.objectContaining({ status: 404 }));
    configure({ INSTAGRAM_APP_SECRET: undefined });
    expect(() => parseSignedRequest("a.b")).toThrow(expect.objectContaining({ status: 503 }));
    configure();
  });
});
