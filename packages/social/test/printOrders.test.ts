import "./setup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import type { Dossier } from "@trip/protocol";
import {
  applyPrintStatus, claimPrintJobs, createPrintOrder, draftForTrip, ensureProfile, listPrintOrders, luluPrintProvider, markPrintOrderPaid, mockPrintProvider,
  parseShippingAddress, printOrderFor, printOrderForPayment, printOrderForRender, printRefundsDue, printReleasesDue, recordPrintDeclined, recordPrintFailure,
  notifications, printOrdersToPoll, recordPrintPayment, recordPrintRef, recordPrintRefund, recordPrintReleased, recordPrintSubmitted, sweepPrintOrders, toMinor,
} from "../src/index";

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const fixture = JSON.parse(readFileSync(new URL("./fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;

const AUTHOR = randomUUID();
const STRANGER = randomUUID();
const users = [AUTHOR, STRANGER];
const tag = randomBytes(3).toString("hex");
let postId = "";
let shareToken = "";

const HOME = { name: "Ada Lovelace", street1: "12 Harbor Road", street2: "Apt 4", city: "Portland", stateCode: "or", postcode: "97205", countryCode: "us", phone: "+1 503 555 0100" };
const mock = { provider: "mock" as const, mode: "mock" as const };
const order = (extra: Partial<Parameters<typeof createPrintOrder>[1]> = {}) =>
  createPrintOrder(db, { userId: AUTHOR, postId, quantity: 2, level: "GROUND", address: HOME, email: `author-${tag}@trip.local`, payment: mock, printer: mockPrintProvider, ...extra });

beforeAll(async () => {
  for (const [id, who] of [[AUTHOR, "author"], [STRANGER, "stranger"]] as const) {
    await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
             values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${who}-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
    await ensureProfile(db, { id, email: `${who}-${tag}@trip.local`, isGuest: false });
  }
  shareToken = `t_${randomBytes(9).toString("base64url")}`;
  const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'ready', ${fixture.title}, ${shareToken}) returning id`;
  postId = (await draftForTrip(db, { userId: AUTHOR, tripId: t!.id, dossier: { ...fixture, tripId: t!.id }, debrief: null })).id;
});

afterAll(async () => {
  await db`delete from print_orders where user_id in ${db(users)} or post_id = ${postId}`;
  await db`delete from trips where owner_id in ${db(users)}`;
  await db`delete from auth.users where id in ${db(users)}`;
  await db.end();
});

describe("shipping addresses", () => {
  it("are checked field by field, with the state the printer needs", () => {
    expect(parseShippingAddress(HOME)).toEqual({ ...HOME, stateCode: "OR", countryCode: "US" });
    expect(() => parseShippingAddress({ ...HOME, stateCode: "" })).toThrow(expect.objectContaining({ code: "address", message: "Add the state or province." }));
    expect(() => parseShippingAddress({ ...HOME, postcode: "ABC" })).toThrow(expect.objectContaining({ message: "Check the ZIP code." }));
    expect(() => parseShippingAddress({ ...HOME, phone: "call me" })).toThrow(expect.objectContaining({ code: "address" }));
    expect(parseShippingAddress({ ...HOME, countryCode: "GB", stateCode: null, postcode: "N1 9GU" })).toMatchObject({ countryCode: "GB", stateCode: null });
    expect(toMinor(12.345, "USD")).toBe(1235);
    expect(toMinor(1200, "JPY")).toBe(1200);
  });
});

describe("print orders", () => {
  let id = "";

  it("are for the author's own live post only", async () => {
    await expect(order()).rejects.toMatchObject({ code: "not_published", status: 409 });
    await db`update posts set status = 'published', visible_from = now() - interval '1 minute', published_at = now() where id = ${postId}`;
    await expect(order({ userId: STRANGER })).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(order({ email: "nope" })).rejects.toMatchObject({ code: "email" });
    await expect(order({ address: { ...HOME, street1: "" } })).rejects.toMatchObject({ code: "address" });
    // A live printer never takes test money.
    const live = luluPrintProvider({ clientKey: "k", clientSecret: "s", fetch: (async () => { throw new Error("no network in tests"); }) as unknown as typeof fetch });
    await expect(order({ printer: live })).rejects.toMatchObject({ code: "not_configured", status: 503 });
  });

  it("saves the priced order unpaid, and shows the address back as a city only", async () => {
    const { order: o, quote } = await order();
    id = o.id;
    expect(o).toMatchObject({ status: "quoted", quantity: 2, level: "GROUND", sample: true, mode: "mock", printProvider: "mock", currency: "USD", printRef: null });
    expect(o.billedPages).toBe(quote.billedPages);
    expect(o.totalMinor).toBe(Math.round(quote.total * 100));
    expect(o.shipTo).toEqual({ name: "Ada Lovelace", city: "Portland", countryCode: "US" });
    expect(JSON.stringify(o)).not.toMatch(/Harbor|555|author-/);
    const [row] = await db<{ ship_to: Record<string, string>; contact_email: string }[]>`select ship_to, contact_email from print_orders where id = ${id}`;
    expect(row!.ship_to).toMatchObject({ street1: "12 Harbor Road", stateCode: "OR" });
    expect(row!.contact_email).toBe(`author-${tag}@trip.local`);
    expect(await printOrderFor(db, id, STRANGER)).toBeNull();
    expect(await printOrderForPayment(db, id, STRANGER)).toBeNull();
    expect(await printOrderForPayment(db, id, AUTHOR)).toMatchObject({ holderName: "Ada Lovelace", email: `author-${tag}@trip.local`, paymentRef: null });
    // Not paid yet: nothing for the print pages to render.
    expect(await printOrderForRender(db, id)).toBeNull();
  });

  it("keeps the first payment when two race, then is paid once", async () => {
    expect(await recordPrintPayment(db, id, { ref: "mock_pi_first", status: "requires_confirmation" })).toBe("mock_pi_first");
    expect(await recordPrintPayment(db, id, { ref: "mock_pi_second", status: "requires_confirmation" })).toBe("mock_pi_first");
    await recordPrintDeclined(db, id, { paymentStatus: "requires_payment_method" });
    expect((await printOrderFor(db, id, AUTHOR))!.note).toMatch(/did not go through/);
    await expect(markPrintOrderPaid(db, id, STRANGER, { paymentStatus: "requires_capture" })).rejects.toMatchObject({ code: "not_found" });
    const paid = await markPrintOrderPaid(db, id, AUTHOR, { paymentStatus: "requires_capture" });
    expect(paid).toMatchObject({ status: "paid", note: null });
    expect(paid.paidAt).not.toBeNull();
    expect((await markPrintOrderPaid(db, id, AUTHOR, { paymentStatus: "x" })).status).toBe("paid");
    expect(await printOrderForRender(db, id)).toEqual({ postId, shareToken, billedPages: paid.billedPages });
  });

  it("is claimed by one worker at a time, and again only once its claim goes stale", async () => {
    const [a, b] = await Promise.all([claimPrintJobs(db, { limit: 10 }), claimPrintJobs(db, { limit: 10 })]);
    const mine = [...a!, ...b!].filter((j) => j.id === id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ shareToken, postId, attempts: 1, paymentRef: "mock_pi_first", printRef: null, address: { street1: "12 Harbor Road" }, email: `author-${tag}@trip.local` });
    expect((await claimPrintJobs(db, { limit: 10 })).some((j) => j.id === id)).toBe(false);
    await db`update print_orders set claimed_at = now() - interval '20 minutes' where id = ${id}`;
    expect((await claimPrintJobs(db, { limit: 10 })).find((j) => j.id === id)).toMatchObject({ attempts: 2 });
    // A failed attempt goes back in the queue; the render pages still open for it.
    await recordPrintFailure(db, id, { error: "timeout", final: false });
    expect((await printOrderFor(db, id, AUTHOR))!.status).toBe("paid");
    expect(await printOrderForRender(db, id)).not.toBeNull();
  });

  it("follows the printer's updates forwards only", async () => {
    await claimPrintJobs(db, { limit: 10 });
    await recordPrintRef(db, id, { printRef: "mock_job_1", printStatus: "created" });
    await recordPrintRef(db, id, { printRef: "mock_job_2", printStatus: "created" });
    expect((await claimPrintJobs(db, { limit: 10 })).some((j) => j.id === id)).toBe(false);
    await recordPrintSubmitted(db, id, { printRef: "mock_job_1", printStatus: "created", capturedMinor: 4321, paymentStatus: "captured" });
    expect(await printOrderFor(db, id, AUTHOR)).toMatchObject({ status: "submitted", printRef: "mock_job_1" });
    expect(await printOrderForRender(db, id)).toBeNull();

    const ev = { provider: "mock" as const, printRef: "mock_job_1", externalId: id, statusName: "", tracking: null };
    expect(await applyPrintStatus(db, { ...ev, status: "in_production", statusName: "IN_PRODUCTION" })).toEqual({ orderId: id, status: "in_production", changed: true });
    expect(await applyPrintStatus(db, { ...ev, status: "created", statusName: "CREATED" })).toMatchObject({ status: "in_production", changed: false });
    expect(await applyPrintStatus(db, { ...ev, status: "shipped", statusName: "SHIPPED", tracking: "https://track.example/1" })).toMatchObject({ status: "shipped", changed: true });
    expect(await applyPrintStatus(db, { ...ev, status: "cancelled", statusName: "CANCELED" })).toMatchObject({ status: "shipped", changed: false });
    const shipped = await printOrderFor(db, id, AUTHOR);
    expect(shipped).toMatchObject({ status: "shipped", tracking: "https://track.example/1" });
    expect(shipped!.shippedAt).not.toBeNull();
    // The author hears about it once, in their inbox, with a link to the book page.
    const inbox = (await notifications(db, AUTHOR)).items.filter((n) => n.text.includes("shipped"));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ kind: "booking", href: `/share/${shareToken}/book`, read: false });
    expect(inbox[0]!.text).toMatch(/^Your 2 printed books of “.+” have shipped\.$/);
    expect(await applyPrintStatus(db, { ...ev, status: "shipped", statusName: "SHIPPED", tracking: "https://track.example/2" })).toMatchObject({ status: "shipped", changed: false });
    expect((await notifications(db, AUTHOR)).items.filter((n) => n.text.includes("shipped"))).toHaveLength(1);
    expect((await printOrderFor(db, id, AUTHOR))!.tracking).toBe("https://track.example/2");
    expect(await applyPrintStatus(db, { ...ev, printRef: "nope", externalId: null, status: "shipped", statusName: "SHIPPED" })).toBeNull();
    expect(await applyPrintStatus(db, { ...ev, provider: "lulu", status: "shipped", statusName: "SHIPPED" })).toBeNull();
  });

  it("finds a job by our id when its printer id was never recorded", async () => {
    const { order: o } = await order({ quantity: 1 });
    await recordPrintPayment(db, o.id, { ref: "mock_pi_x", status: "requires_confirmation" });
    await markPrintOrderPaid(db, o.id, AUTHOR, { paymentStatus: "requires_capture" });
    await claimPrintJobs(db, { limit: 10 });
    expect(await applyPrintStatus(db, { provider: "mock", printRef: "mock_job_9", externalId: o.id, status: "rejected", statusName: "REJECTED", tracking: null }))
      .toEqual({ orderId: o.id, status: "rejected", changed: true });
    expect(await printOrderFor(db, o.id, AUTHOR)).toMatchObject({ status: "rejected", printRef: "mock_job_9" });
    // Rejected before any capture: the authorization is released, not refunded.
    expect((await printReleasesDue(db, 50)).map((r) => r.id)).toContain(o.id);
    expect((await printRefundsDue(db, 50)).map((r) => r.id)).not.toContain(o.id);
    await recordPrintReleased(db, o.id);
    expect((await printReleasesDue(db, 50)).map((r) => r.id)).not.toContain(o.id);
  });

  it("lists orders at the printer that have gone quiet, once per quiet period, for the worker to ask about", async () => {
    const { order: o } = await order({ quantity: 1 });
    await recordPrintPayment(db, o.id, { ref: "mock_pi_p", status: "requires_confirmation" });
    await markPrintOrderPaid(db, o.id, AUTHOR, { paymentStatus: "requires_capture" });
    await claimPrintJobs(db, { limit: 10 });
    await recordPrintSubmitted(db, o.id, { printRef: "mock_job_p", printStatus: "created", capturedMinor: o.totalMinor, paymentStatus: "captured" });
    const mine = async (quietMinutes: number) => (await printOrdersToPoll(db, { limit: 20, quietMinutes })).filter((r) => r.id === o.id);
    expect(await mine(30)).toEqual([]);
    await db`update print_orders set updated_at = now() - interval '31 minutes' where id = ${o.id}`;
    expect(await mine(30)).toEqual([{ id: o.id, printProvider: "mock", printRef: "mock_job_p" }]);
    // Looked at now: not offered again until another quiet period has passed.
    expect(await mine(30)).toEqual([]);
    // Paid, final or not yet sent orders are never polled.
    await db`update print_orders set status = 'shipped', updated_at = now() - interval '2 hours' where id = ${o.id}`;
    expect(await mine(1)).toEqual([]);
  });

  it("refunds what the printer turned down after capture, and releases what never left", async () => {
    const { order: o } = await order({ quantity: 1 });
    await recordPrintPayment(db, o.id, { ref: "mock_pi_r", status: "requires_confirmation" });
    await markPrintOrderPaid(db, o.id, AUTHOR, { paymentStatus: "requires_capture" });
    await claimPrintJobs(db, { limit: 10 });
    await recordPrintSubmitted(db, o.id, { printRef: "mock_job_r", printStatus: "created", capturedMinor: o.totalMinor, paymentStatus: "captured" });
    await applyPrintStatus(db, { provider: "mock", printRef: "mock_job_r", externalId: o.id, status: "rejected", statusName: "REJECTED", tracking: null });
    expect((await printOrderFor(db, o.id, AUTHOR))!.note).toMatch(/refund is on its way/);
    expect((await printRefundsDue(db, 50)).find((r) => r.id === o.id)).toEqual({ id: o.id, paymentProvider: "mock", paymentRef: "mock_pi_r", amountMinor: o.totalMinor });
    await recordPrintRefund(db, o.id, o.totalMinor);
    expect((await printRefundsDue(db, 50)).some((r) => r.id === o.id)).toBe(false);
    expect(await printOrderFor(db, o.id, AUTHOR)).toMatchObject({ refundedMinor: o.totalMinor, note: "The printer could not print this book. Your payment was refunded." });

    const { order: f } = await order({ quantity: 1 });
    await recordPrintPayment(db, f.id, { ref: "mock_pi_f", status: "requires_confirmation" });
    await markPrintOrderPaid(db, f.id, AUTHOR, { paymentStatus: "requires_capture" });
    await claimPrintJobs(db, { limit: 10 });
    await recordPrintFailure(db, f.id, { error: "book_changed", final: true });
    expect(await printOrderFor(db, f.id, AUTHOR)).toMatchObject({ status: "failed", note: "We could not send this book to the printer, so nothing was charged." });
    expect((await printReleasesDue(db, 50)).map((r) => r.id)).toContain(f.id);
  });

  it("lists the author's orders, hiding unpaid ones once they are a day old", async () => {
    const { order: stale } = await order({ quantity: 3 });
    await db`update print_orders set created_at = now() - interval '2 days' where id = ${stale.id}`;
    const listed = await listPrintOrders(db, AUTHOR, { postId });
    expect(listed.length).toBeGreaterThanOrEqual(4);
    expect(listed.some((o) => o.id === stale.id)).toBe(false);
    expect(await listPrintOrders(db, STRANGER, { postId })).toEqual([]);
    expect(await listPrintOrders(db, AUTHOR, { postId: "not-a-uuid" })).toEqual([]);
  });

  it("clears addresses: unpaid orders after a week, final ones 90 days on (with their files), and at once when the account is gone", async () => {
    const now = new Date();
    const { order: lapsing } = await order({ quantity: 1 });
    await db`update print_orders set created_at = now() - interval '8 days' where id = ${lapsing.id}`;
    const old = await db<{ id: string }[]>`select id from print_orders where post_id = ${postId} and status = 'shipped' limit 1`;
    const oldId = old[0]!.id;
    const files = [`orders/${oldId}/interior-${randomUUID()}.pdf`, `orders/${oldId}/cover-${randomUUID()}.pdf`];
    await db`update print_orders set final_at = now() - interval '91 days', interior_path = ${files[0]!}, cover_path = ${files[1]!} where id = ${oldId}`;
    const recent = await db<{ id: string }[]>`select id from print_orders where post_id = ${postId} and status = 'failed' limit 1`;

    const swept = await sweepPrintOrders(db, { now });
    expect(swept.lapsed).toBeGreaterThanOrEqual(1);
    expect(swept.files).toEqual(expect.arrayContaining(files));
    const rows = await db<{ id: string; status: string; ship_to: unknown; contact_email: string | null; address_cleared_at: Date | null; interior_path: string | null }[]>`
      select id, status, ship_to, contact_email, address_cleared_at, interior_path from print_orders where id in ${db([lapsing.id, oldId, recent[0]!.id])}`;
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get(lapsing.id)).toMatchObject({ status: "cancelled", ship_to: null, contact_email: null });
    expect(by.get(oldId)).toMatchObject({ status: "shipped", ship_to: null, contact_email: null, interior_path: null });
    expect(by.get(oldId)!.address_cleared_at).not.toBeNull();
    expect(by.get(recent[0]!.id)!.ship_to).not.toBeNull();
    expect((await printOrderFor(db, oldId, AUTHOR))!.shipTo).toBeNull();

    // The account is gone: its addresses go now, whatever the order's state.
    await db`update print_orders set user_id = null where id = ${recent[0]!.id}`;
    await sweepPrintOrders(db, { now });
    const [gone] = await db<{ ship_to: unknown }[]>`select ship_to from print_orders where id = ${recent[0]!.id}`;
    expect(gone!.ship_to).toBeNull();
    expect((await sweepPrintOrders(db, { now })).cleared).toBe(0);
  });
});
