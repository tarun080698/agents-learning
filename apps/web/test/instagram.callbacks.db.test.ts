import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import type { Dossier } from "@trip/protocol";
import { addEmbed, draftForTrip, ensureProfile, getDraft, instagramConnection, resolveEmbed, saveInstagramConnection } from "@trip/social";
import { deletionStatusPage, handleDataDeletion, handleDeauthorize } from "../src/lib/server/instagram";

/*
 * Meta's deauthorize and data-deletion callbacks, called as Meta calls them: a form POST carrying `signed_request`.
 * Instagram is never contacted. The connections table is a temporary copy of the migration's own SQL, so the test
 * works before the migration is applied and leaves nothing behind (one connection, so every query sees it).
 */

const url = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const sql = postgres(url, { max: 1, connect_timeout: 3, onnotice: () => {} });
const read = (name: string) => readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), "utf8");
const fixture = JSON.parse(readFileSync(new URL("../../../packages/social/test/fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;

const SECRET = "callback-test-app-secret";
const SCOPED = "9000000000000042";
const OTHER_SCOPED = "9000000000000043";
const ORIGIN = "https://trips.example";
const ENV = ["IG_IMPORT", "INSTAGRAM_APP_SECRET", "APP_ENCRYPTION_KEY"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const AUTHOR = randomUUID();
const NEIGHBOUR = randomUUID();
const tag = randomBytes(3).toString("hex");
let up = false;
let postId = "";

function env(over: Partial<Record<(typeof ENV)[number], string | undefined>> = {}): void {
  const values = { IG_IMPORT: "1", INSTAGRAM_APP_SECRET: SECRET, APP_ENCRYPTION_KEY: randomBytes(32).toString("hex"), ...over };
  for (const k of ENV) { const v = values[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}

const sign = (payload: object | string, secret = SECRET): string => {
  const body = Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload)).toString("base64url");
  return `${createHmac("sha256", secret).update(body).digest("base64url")}.${body}`;
};
/** How Meta delivers it: a form POST. */
const metaPost = (signed: string | null, path = "/api/instagram/deauthorize"): Request =>
  new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: signed === null ? "" : new URLSearchParams({ signed_request: signed }).toString() });
const valid = (id = SCOPED) => sign({ algorithm: "HMAC-SHA256", issued_at: Math.floor(Date.now() / 1000), user_id: id });
const db = () => sql;

async function connect(userId: string, scoped: string): Promise<void> {
  await saveInstagramConnection(sql, userId, { token: "IGAA-token-that-must-never-leak", expiresAt: new Date(Date.now() + 60 * 86_400_000), igUserId: scoped, scopes: "instagram_business_basic" },
    { igUserId: `1784140000000${scoped.slice(-4)}`, username: "wanderer", accountType: "BUSINESS" });
}

/** An embed brought in by the import, as the importer marks it. */
const imported = async (scoped: string, id: string) => addEmbed(sql, {
  userId: AUTHOR, postId, link: { ...(await resolveEmbed(`https://www.instagram.com/p/C${id}x/`, { metaToken: null, fetch: (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch })), info: { title: "Imported", author: "wanderer", thumbnail: null } },
  imported: { from: "instagram", igUser: `1784140000000${scoped.slice(-4)}`, igScoped: scoped, media: `1800000000${id}` },
});

beforeAll(async () => {
  try {
    await sql`select 1 from post_media limit 1`;
    env();
    await sql.unsafe(read("20261218140000_instagram.sql").replaceAll("public.instagram_connections", "pg_temp.instagram_connections").replace(/references auth\.users\(id\) on delete cascade/, ""));
    await sql.unsafe(read("20261218170000_print_orders.sql").split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter((x) => x.includes("public.instagram_connections")).join(";\n").replaceAll("public.instagram_connections", "pg_temp.instagram_connections"));
    for (const [id, who] of [[AUTHOR, "author"], [NEIGHBOUR, "neighbour"]] as const) {
      await sql`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
                values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${who}-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
      await ensureProfile(sql, { id, email: `${who}-${tag}@trip.local`, isGuest: false });
    }
    const [t] = await sql<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'ready', ${fixture.title}, ${`t_${randomBytes(9).toString("base64url")}`}) returning id`;
    postId = (await draftForTrip(sql, { userId: AUTHOR, tripId: t!.id, dossier: { ...fixture, tripId: t!.id }, debrief: null })).id;
    up = true;
  } catch {
    up = false;
  }
});

beforeEach(async () => {
  env();
  if (up) await sql`delete from post_media where post_id = ${postId}`;
});

afterAll(async () => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  if (up) {
    await sql`delete from trips where owner_id in ${sql([AUTHOR, NEIGHBOUR])}`;
    await sql`delete from auth.users where id in ${sql([AUTHOR, NEIGHBOUR])}`;
  }
  await sql.end();
});

const it_ = (name: string, fn: () => Promise<void>) => it(name, async (ctx) => { if (!up) return ctx.skip(); await fn(); });

describe("Meta's deauthorize callback", () => {
  it_("forgets the connection named by a verified request, and leaves imported embeds and other travelers alone", async () => {
    await connect(AUTHOR, SCOPED);
    await connect(NEIGHBOUR, OTHER_SCOPED);
    const embed = await imported(SCOPED, "11111111");
    const res = await handleDeauthorize(metaPost(valid()), db);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await instagramConnection(sql, AUTHOR)).toBeNull();
    expect(await instagramConnection(sql, NEIGHBOUR)).not.toBeNull();
    expect((await getDraft(sql, AUTHOR, postId)).media.some((m) => m.id === embed.id)).toBe(true);
    // Meta retries: the second one is still a success.
    expect((await handleDeauthorize(metaPost(valid()), db)).status).toBe(200);
  });

  it_("refuses anything it cannot verify, and deletes nothing", async () => {
    await connect(AUTHOR, SCOPED);
    const refused = [
      metaPost(sign({ algorithm: "HMAC-SHA256", user_id: SCOPED }, "someone-elses-secret")),
      metaPost(sign({ algorithm: "PLAINTEXT", user_id: SCOPED })),
      metaPost(sign({ algorithm: "HMAC-SHA1", user_id: SCOPED })),
      metaPost(sign({ algorithm: "HMAC-SHA256" })),
      metaPost(sign({ algorithm: "HMAC-SHA256", user_id: "1; drop table x" })),
      metaPost(sign("not json")),
      metaPost(`${valid().split(".")[0]}.${Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: SCOPED })).toString("base64url")}`),
      metaPost("no-dot"),
      metaPost(null),
      new Request(`${ORIGIN}/api/instagram/deauthorize`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ signed_request: valid() }) }),
      new Request(`${ORIGIN}/api/instagram/deauthorize`, { method: "POST", body: `signed_request=${"a".repeat(9000)}` }),
    ];
    for (const req of refused) {
      const res = await handleDeauthorize(req, db);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).not.toContain(SECRET);
    }
    expect(await instagramConnection(sql, AUTHOR)).not.toBeNull();
  });

  it_("answers without IG_IMPORT (the import can be off while deletions are still owed), and is not there without the app secret", async () => {
    await connect(AUTHOR, SCOPED);
    env({ IG_IMPORT: undefined });
    expect((await handleDeauthorize(metaPost(valid()), db)).status).toBe(200);
    expect(await instagramConnection(sql, AUTHOR)).toBeNull();
    env({ IG_IMPORT: undefined, INSTAGRAM_APP_SECRET: undefined });
    expect((await handleDeauthorize(metaPost(valid()), db)).status).toBe(404);
    env({ INSTAGRAM_APP_SECRET: undefined });
    expect((await handleDeauthorize(metaPost(valid()), db)).status).toBe(503);
  });

  it_("reports a database failure as a server error, not a refusal, and says nothing about it", async () => {
    const res = await handleDeauthorize(metaPost(valid()), () => { throw new Error("connection string postgres://secret@host"); });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/postgres|secret/);
  });
});

describe("Meta's data-deletion callback and its status page", () => {
  it_("deletes the connection and every imported embed, keeps pasted links, and answers { url, confirmation_code }", async () => {
    await connect(AUTHOR, SCOPED);
    await connect(NEIGHBOUR, OTHER_SCOPED);
    const a = await imported(SCOPED, "22222221");
    const b = await imported(SCOPED, "22222222");
    const theirs = await imported(OTHER_SCOPED, "22222223");
    const pasted = await addEmbed(sql, { userId: AUTHOR, postId, link: await resolveEmbed("https://www.instagram.com/p/C33333333x/", { metaToken: null, fetch: (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch }) });

    const at = new Date("2026-12-18T10:20:30Z");
    const res = await handleDataDeletion(metaPost(valid(), "/api/instagram/data-deletion"), db, ORIGIN, at);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; confirmation_code: string };
    expect(Object.keys(body).sort()).toEqual(["confirmation_code", "url"]);
    expect(body.confirmation_code).toMatch(/^[a-z0-9]+$/);
    expect(body.url).toBe(`${ORIGIN}/api/instagram/data-deletion/status?code=${body.confirmation_code}`);

    expect(await instagramConnection(sql, AUTHOR)).toBeNull();
    expect(await instagramConnection(sql, NEIGHBOUR)).not.toBeNull();
    const left = (await getDraft(sql, AUTHOR, postId)).media.map((m) => m.id);
    expect(left).not.toContain(a.id);
    expect(left).not.toContain(b.id);
    expect(left).toContain(theirs.id);
    expect(left).toContain(pasted.id);

    // The page the URL points at opens for anyone, and says what was removed and when.
    const page = deletionStatusPage(new URL(body.url).searchParams.get("code")!);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    const html = await page.text();
    expect(html).toContain("Your Instagram data has been deleted.");
    expect(html).toContain("December 18, 2026");
    expect(html).toContain("2 imported Instagram posts");
    expect(html).toContain(body.confirmation_code);
    expect(html).not.toContain(SCOPED);

    // Asking again deletes nothing more and still answers with a fresh code.
    const again = await handleDataDeletion(metaPost(valid(), "/api/instagram/data-deletion"), db, ORIGIN, at);
    expect(again.status).toBe(200);
    expect((await getDraft(sql, AUTHOR, postId)).media.map((m) => m.id)).toContain(theirs.id);
  });

  it_("deletes the imported embeds even when a deauthorize already removed the connection", async () => {
    await connect(AUTHOR, SCOPED);
    const embed = await imported(SCOPED, "44444444");
    expect((await handleDeauthorize(metaPost(valid()), db)).status).toBe(200);
    expect((await getDraft(sql, AUTHOR, postId)).media.some((m) => m.id === embed.id)).toBe(true);
    expect((await handleDataDeletion(metaPost(valid(), "/api/instagram/data-deletion"), db, ORIGIN)).status).toBe(200);
    expect((await getDraft(sql, AUTHOR, postId)).media.some((m) => m.id === embed.id)).toBe(false);
  });

  it_("refuses an unverifiable request before touching any data", async () => {
    await connect(AUTHOR, SCOPED);
    const embed = await imported(SCOPED, "55555555");
    for (const bad of [sign({ algorithm: "HMAC-SHA256", user_id: SCOPED }, "wrong"), sign({ algorithm: "none", user_id: SCOPED }), "garbage"]) {
      const res = await handleDataDeletion(metaPost(bad, "/api/instagram/data-deletion"), db, ORIGIN);
      expect(res.status).toBe(400);
      expect(await res.json()).not.toHaveProperty("confirmation_code");
    }
    expect(await instagramConnection(sql, AUTHOR)).not.toBeNull();
    expect((await getDraft(sql, AUTHOR, postId)).media.some((m) => m.id === embed.id)).toBe(true);
  });

  it_("serves a status page only for a code we signed", async () => {
    const res = await handleDataDeletion(metaPost(valid(), "/api/instagram/data-deletion"), db, ORIGIN, new Date("2026-12-18T10:20:30Z"));
    const { confirmation_code: code } = (await res.json()) as { confirmation_code: string };
    expect(deletionStatusPage(code).status).toBe(200);
    for (const bad of ["", "nonsense", `${code}0`, code.replace(/s[0-9a-f]{20}$/, `s${"0".repeat(20)}`), `<script>alert(1)</script>`]) {
      const page = deletionStatusPage(bad);
      expect(page.status).toBe(404);
      expect(await page.text()).not.toContain("<script>alert");
    }
    // A rotated app secret no longer vouches for old codes; no secret at all is simply "not recognised".
    env({ INSTAGRAM_APP_SECRET: "rotated" });
    expect(deletionStatusPage(code).status).toBe(404);
    env({ INSTAGRAM_APP_SECRET: undefined });
    expect(deletionStatusPage(code).status).toBe(404);
  });
});
