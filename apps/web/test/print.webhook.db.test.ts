import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import type { Dossier } from "@trip/protocol";
import {
  claimPrintJobs, createPrintOrder, draftForTrip, ensureProfile, luluPrintProvider, markPrintOrderPaid, mockPrintProvider, notifications, printOrderFor,
  recordPrintPayment, recordPrintSubmitted,
} from "@trip/social";
import { handleLuluWebhook, luluWebhookOn, simulateMockPrinter } from "../src/lib/server/printOrders";

/*
 * Lulu's signed webhook and the dev simulator for the mock printer, driven with plain Requests against the local
 * database. Lulu is never contacted: its quote comes from a fake fetch, and nothing is sent anywhere.
 */

const url = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const sql = postgres(url, { max: 3, connect_timeout: 3, onnotice: () => {} });
const fixture = JSON.parse(readFileSync(new URL("../../../packages/social/test/fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;
const SECRET = "lulu-webhook-test-secret";
const ENV = ["PRINT_ORDERS", "LULU_CLIENT_KEY", "LULU_CLIENT_SECRET", "NODE_ENV"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const AUTHOR = randomUUID();
const STRANGER = randomUUID();
const tag = randomBytes(3).toString("hex");
const HOME = { name: "Ada Lovelace", street1: "12 Harbor Road", city: "Portland", stateCode: "OR", postcode: "97205", countryCode: "US", phone: "+1 503 555 0100" };
let up = false;
let postId = "";
let shareToken = "";
let jobSeq = 0;

const setEnv = (over: Partial<Record<(typeof ENV)[number], string | undefined>> = {}) => {
  const values = { PRINT_ORDERS: "1", LULU_CLIENT_KEY: "key", LULU_CLIENT_SECRET: SECRET, NODE_ENV: "test", ...over };
  for (const k of ENV) { const v = values[k]; if (v === undefined) delete process.env[k]; else (process.env as Record<string, string>)[k] = v; }
};

const luluQuote = (async (u: string) => {
  if (u.endsWith("/openid-connect/token")) return Response.json({ access_token: "t", expires_in: 3600 });
  return Response.json({ currency: "USD", total_cost_incl_tax: "30.00", total_tax: "0", line_item_costs: [{ total_cost_excl_tax: "20.00" }], shipping_cost: { total_cost_excl_tax: "10.00" } });
}) as unknown as typeof fetch;

/** A paid order the printer has taken: mock by default, or Lulu's with the job id its webhook will name. */
async function takenOrder(kind: "mock" | "lulu", userId = AUTHOR): Promise<{ id: string; ref: string }> {
  jobSeq += 1;
  const lulu = kind === "lulu";
  const { order } = await createPrintOrder(sql, {
    userId, postId, quantity: 1, level: "MAIL", address: HOME, email: `webhook-${tag}@trip.local`,
    payment: lulu ? { provider: "stripe", mode: "sandbox" } : { provider: "mock", mode: "mock" },
    printer: lulu ? luluPrintProvider({ clientKey: "k", clientSecret: "s", sandbox: true, fetch: luluQuote }) : mockPrintProvider,
  });
  await recordPrintPayment(sql, order.id, { ref: `pi_${jobSeq}_${tag}`, status: "requires_capture" });
  await markPrintOrderPaid(sql, order.id, userId, { paymentStatus: "requires_capture" });
  await claimPrintJobs(sql, { limit: 10 });
  const ref = lulu ? String(900000 + jobSeq) : `mock_job_${jobSeq}_${tag}`;
  await recordPrintSubmitted(sql, order.id, { printRef: ref, printStatus: "created", capturedMinor: order.totalMinor, paymentStatus: "captured" });
  return { id: order.id, ref };
}

const body = (ref: string, status: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  topic: "PRINT_JOB_STATUS_CHANGED",
  data: { id: Number(ref), status: { name: status }, line_items: status === "SHIPPED" ? [{ tracking_urls: ["https://tracking.example.test/L1"] }] : [], shipping_address: { name: "Never logged" }, ...extra },
});
const hook = (raw: string, sig: string | null = createHmac("sha256", SECRET).update(raw).digest("hex")) =>
  new Request("https://trips.example/api/print/webhook", { method: "POST", headers: sig ? { "content-type": "application/json", "lulu-hmac-sha256": sig } : { "content-type": "application/json" }, body: raw });
const db = () => sql;

beforeAll(async () => {
  try {
    await sql`select 1 from print_orders limit 1`;
    for (const [id, who] of [[AUTHOR, "author"], [STRANGER, "stranger"]] as const) {
      await sql`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
                values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${who}-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
      await ensureProfile(sql, { id, email: `${who}-${tag}@trip.local`, isGuest: false });
    }
    shareToken = `t_${randomBytes(9).toString("base64url")}`;
    const [t] = await sql<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'ready', ${fixture.title}, ${shareToken}) returning id`;
    postId = (await draftForTrip(sql, { userId: AUTHOR, tripId: t!.id, dossier: { ...fixture, tripId: t!.id }, debrief: null })).id;
    await sql`update posts set status = 'published', visible_from = now() - interval '1 minute', published_at = now() where id = ${postId}`;
    up = true;
  } catch {
    up = false;
  }
});

beforeEach(() => setEnv());
afterEach(() => setEnv());

afterAll(async () => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else (process.env as Record<string, string>)[k] = saved[k]!; }
  if (up) {
    await sql`delete from print_orders where user_id in ${sql([AUTHOR, STRANGER])} or post_id = ${postId}`;
    await sql`delete from trips where owner_id in ${sql([AUTHOR, STRANGER])}`;
    await sql`delete from auth.users where id in ${sql([AUTHOR, STRANGER])}`;
  }
  await sql.end();
});

const it_ = (name: string, fn: () => Promise<void>) => it(name, async (ctx) => { if (!up) return ctx.skip(); await fn(); });

describe("Lulu's webhook", () => {
  it_("is only there with PRINT_ORDERS=1 and both keys", async () => {
    const raw = body("1", "SHIPPED");
    for (const over of [{ PRINT_ORDERS: undefined }, { PRINT_ORDERS: "0" }, { LULU_CLIENT_KEY: undefined }, { LULU_CLIENT_SECRET: undefined }] as const) {
      setEnv(over);
      expect(luluWebhookOn()).toBe(false);
      expect((await handleLuluWebhook(hook(raw), db)).status).toBe(404);
    }
    setEnv();
    expect(luluWebhookOn()).toBe(true);
  });

  it_("refuses a body whose signature does not match, before reading anything from it", async () => {
    const { id, ref } = await takenOrder("lulu");
    const raw = body(ref, "SHIPPED");
    const wrong = createHmac("sha256", "someone-elses-secret").update(raw).digest("hex");
    for (const sig of [wrong, "", "abc", null]) expect((await handleLuluWebhook(hook(raw, sig), db)).status).toBe(401);
    // A signature for a different body.
    expect((await handleLuluWebhook(hook(raw, createHmac("sha256", SECRET).update(`${raw} `).digest("hex")), db)).status).toBe(401);
    expect((await handleLuluWebhook(hook("", "x"), db)).status).toBe(400);
    expect((await handleLuluWebhook(hook("x".repeat(600_000)), db)).status).toBe(400);
    expect((await printOrderFor(sql, id, AUTHOR))!.status).toBe("submitted");
  });

  it_("moves the order on, notifies the author once, and acknowledges repeats, other topics and jobs it does not know", async () => {
    const { id, ref } = await takenOrder("lulu");
    const production = await handleLuluWebhook(hook(body(ref, "IN_PRODUCTION")), db);
    expect(production.status).toBe(200);
    expect(await production.json()).toEqual({ ok: true, matched: true });
    expect((await printOrderFor(sql, id, AUTHOR))!.status).toBe("in_production");

    const before = (await notifications(sql, AUTHOR)).items.filter((n) => n.text.includes("shipped")).length;
    const shipped = body(ref, "SHIPPED");
    expect(await (await handleLuluWebhook(hook(shipped), db)).json()).toEqual({ ok: true, matched: true });
    expect(await printOrderFor(sql, id, AUTHOR)).toMatchObject({ status: "shipped", tracking: "https://tracking.example.test/L1" });
    await handleLuluWebhook(hook(shipped), db);
    const inbox = (await notifications(sql, AUTHOR)).items.filter((n) => n.text.includes("shipped"));
    expect(inbox).toHaveLength(before + 1);
    expect(inbox[0]).toMatchObject({ href: `/share/${shareToken}/book` });

    // A late "in production" after shipping never moves it back.
    await handleLuluWebhook(hook(body(ref, "IN_PRODUCTION")), db);
    expect((await printOrderFor(sql, id, AUTHOR))!.status).toBe("shipped");

    const unknown = await handleLuluWebhook(hook(body("424242424", "SHIPPED")), db);
    expect(await unknown.json()).toEqual({ ok: true, matched: false });
    const other = await handleLuluWebhook(hook(JSON.stringify({ topic: "SOMETHING_ELSE", data: {} })), db);
    expect(await other.json()).toEqual({ ok: true, ignored: true });
    const notJson = "not json at all";
    expect((await handleLuluWebhook(hook(notJson), db)).status).toBe(400);
  });

  it_("records a rejection so the worker can refund it, and says nothing about the address in any answer", async () => {
    const { id, ref } = await takenOrder("lulu");
    const res = await handleLuluWebhook(hook(body(ref, "REJECTED")), db);
    expect(JSON.stringify(await res.json())).not.toMatch(/Never logged|Harbor/);
    expect(await printOrderFor(sql, id, AUTHOR)).toMatchObject({ status: "rejected" });
  });

  it_("answers a server error without detail when the database is down", async () => {
    const res = await handleLuluWebhook(hook(body("777", "SHIPPED")), () => { throw new Error("postgres://secret@host"); });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/postgres|secret/);
  });
});

describe("the mock printer's dev simulator", () => {
  it_("plays the printer's updates for the order's owner, through the same status code, with tracking and a notice", async () => {
    const { id } = await takenOrder("mock");
    const before = (await notifications(sql, AUTHOR)).items.filter((n) => n.text.includes("shipped")).length;
    expect((await simulateMockPrinter(sql, AUTHOR, id, "in_production")).order.status).toBe("in_production");
    const { order } = await simulateMockPrinter(sql, AUTHOR, id, "shipped");
    expect(order).toMatchObject({ status: "shipped", printProvider: "mock" });
    expect(order.tracking).toMatch(/^https:\/\/tracking\.example\.test\/mock\/mock_job_/);
    expect((await notifications(sql, AUTHOR)).items.filter((n) => n.text.includes("shipped"))).toHaveLength(before + 1);
    expect((await simulateMockPrinter(sql, AUTHOR, id, "in_production")).order.status).toBe("shipped");
  });

  it_("can reject an order, which the worker then refunds", async () => {
    const { id } = await takenOrder("mock");
    expect((await simulateMockPrinter(sql, AUTHOR, id, "rejected")).order).toMatchObject({ status: "rejected" });
  });

  it_("is for your own mock orders the printer has taken, and does not exist in production", async () => {
    const { id } = await takenOrder("mock");
    await expect(simulateMockPrinter(sql, STRANGER, id, "shipped")).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(simulateMockPrinter(sql, AUTHOR, randomUUID(), "shipped")).rejects.toMatchObject({ code: "not_found" });
    const lulu = await takenOrder("lulu");
    await expect(simulateMockPrinter(sql, AUTHOR, lulu.id, "shipped")).rejects.toMatchObject({ code: "not_simulable", status: 409 });
    const { order: unsent } = await createPrintOrder(sql, { userId: AUTHOR, postId, quantity: 1, level: "MAIL", address: HOME, email: `webhook-${tag}@trip.local`, payment: { provider: "mock", mode: "mock" }, printer: mockPrintProvider });
    await expect(simulateMockPrinter(sql, AUTHOR, unsent.id, "shipped")).rejects.toMatchObject({ code: "not_simulable" });
    setEnv({ NODE_ENV: "production" });
    await expect(simulateMockPrinter(sql, AUTHOR, id, "shipped")).rejects.toMatchObject({ code: "not_found", status: 404 });
    setEnv();
    expect((await printOrderFor(sql, id, AUTHOR))!.status).toBe("submitted");
  });
});
