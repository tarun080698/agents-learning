import "../../../packages/social/test/setup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { mockPaymentProvider } from "@trip/commerce";
import type { Dossier } from "@trip/protocol";
import {
  applyPrintStatus, checkPrintRenderKey, coverSize, createPrintOrder, draftForTrip, ensureProfile, interiorPageSize, markPrintOrderPaid, mockPrintProvider,
  notifications, printOrderFor, recordPrintPayment, type PrintProvider,
} from "@trip/social";
import { PrintJobError, checkPdf, pdfFacts, runPrintPass, type Renderer } from "../src/print";

/*
 * The print pass against the local database, with everything outside it faked: the headless browser returns
 * small PDFs of the right shape, storage is a fake fetch, the printer and the payments are the mocks.
 */

const db = postgres(process.env.DATABASE_URL!, { max: 4, onnotice: () => {} });
const fixture = JSON.parse(readFileSync(new URL("../../../packages/social/test/fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;
const AUTHOR = randomUUID();
const tag = randomBytes(3).toString("hex");
let postId = "";
let shareToken = "";
const HOME = { name: "Ada Lovelace", street1: "12 Harbor Road", city: "Portland", stateCode: "OR", postcode: "97205", countryCode: "US", phone: "+1 503 555 0100" };

/** A PDF with `pages` page objects of the given size: what pdfFacts reads from Chromium's output. */
function fakePdf(pages: number, widthMm: number, heightMm: number): Uint8Array {
  const pt = (mm: number) => ((mm * 72) / 25.4).toFixed(2);
  let s = "%PDF-1.4\n2 0 obj\n<< /Type /Pages /Count " + pages + " >>\nendobj\n";
  for (let i = 0; i < pages; i++) s += `${i + 3} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pt(widthMm)} ${pt(heightMm)}] >>\nendobj\n`;
  return new TextEncoder().encode(`${s}%%EOF\n`);
}

function fakeRenderer(o: { pages?: (billed: number) => number; fail?: Error } = {}) {
  const urls: string[] = [];
  const renderer: Renderer = {
    async pdf(url) {
      urls.push(url);
      if (o.fail) throw o.fail;
      const billed = Number(new URL(url).searchParams.get("billed") ?? 32);
      if (url.includes("/print/interior")) {
        const pages = o.pages ? o.pages(billed) : billed;
        return { bytes: fakePdf(pages, interiorPageSize().widthMm, interiorPageSize().heightMm), facts: { print: "interior", pages: String(pages) } };
      }
      const c = coverSize(billed);
      const facts: Record<string, string> = { print: "cover" };
      return { bytes: fakePdf(1, c.widthMm, c.heightMm), facts };
    },
    async close() {},
  };
  return { renderer, urls };
}

function fakeStorage() {
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(String(url));
    if (String(url).includes("/object/sign/")) return Response.json({ signedURL: `/object/sign/print-files/x.pdf?token=t` });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

async function paidOrder(): Promise<{ id: string; billed: number; total: number }> {
  const { order } = await createPrintOrder(db, {
    userId: AUTHOR, postId, quantity: 1, level: "MAIL", address: HOME, email: `print-${tag}@trip.local`, payment: { provider: "mock", mode: "mock" }, printer: mockPrintProvider,
  });
  const pay = mockPaymentProvider();
  const intent = await pay.create({ orderId: order.id, amountMinor: order.totalMinor, currency: order.currency });
  await recordPrintPayment(db, order.id, { ref: intent.ref, status: intent.status });
  await markPrintOrderPaid(db, order.id, AUTHOR, { paymentStatus: "requires_capture" });
  return { id: order.id, billed: order.billedPages, total: order.totalMinor };
}

beforeAll(async () => {
  await db`insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at, is_anonymous)
           values (${AUTHOR}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`print-${tag}@trip.local`}, now() - interval '30 days', now(), false)`;
  await ensureProfile(db, { id: AUTHOR, email: `print-${tag}@trip.local`, isGuest: false });
  shareToken = `t_${randomBytes(9).toString("base64url")}`;
  const [t] = await db<{ id: string }[]>`insert into trips (owner_id, status, title, share_token) values (${AUTHOR}, 'ready', ${fixture.title}, ${shareToken}) returning id`;
  postId = (await draftForTrip(db, { userId: AUTHOR, tripId: t!.id, dossier: { ...fixture, tripId: t!.id }, debrief: null })).id;
  await db`update posts set status = 'published', visible_from = now() - interval '1 minute', published_at = now() where id = ${postId}`;
  // Test orders a crashed run left in the queue would take this suite's claims; only fixture accounts are touched.
  await db`update print_orders set status = 'failed', final_at = now()
           where status in ('paid', 'submitting') and user_id in (select id from auth.users where email like '%@trip.local')`;
});

afterAll(async () => {
  await db`delete from print_orders where user_id = ${AUTHOR} or post_id = ${postId}`;
  await db`delete from trips where owner_id = ${AUTHOR}`;
  await db`delete from auth.users where id = ${AUTHOR}`;
  await db.end();
});

describe("print-ready PDFs", () => {
  it("are checked for their page count and page size before they go anywhere", () => {
    const ok = fakePdf(32, 154.35, 216.35);
    expect(pdfFacts(ok)).toMatchObject({ pages: 32 });
    expect(() => checkPdf(ok, { pages: 32, widthMm: 154.35, heightMm: 216.35 })).not.toThrow();
    expect(() => checkPdf(ok, { pages: 34, widthMm: 154.35, heightMm: 216.35 })).toThrow(PrintJobError);
    expect(() => checkPdf(ok, { pages: 32, widthMm: 148, heightMm: 210 })).toThrow(expect.objectContaining({ code: "pdf_size" }));
    expect(pdfFacts(new TextEncoder().encode("<html>"))).toEqual({ pages: 0, boxes: [], fonts: { embedded: 0, unembedded: 0 } });
  });

  it("must have every font inside the file: subsets and Type 3 outlines pass, anything the printer would have to supply fails", () => {
    const want = { pages: 1, widthMm: 154.35, heightMm: 216.35 };
    const withObjects = (objects: string): Uint8Array => {
      const page = fakePdf(1, want.widthMm, want.heightMm);
      return new TextEncoder().encode(new TextDecoder().decode(page).replace("%%EOF\n", `${objects}%%EOF\n`));
    };
    const subset = "20 0 obj\n<</Type /FontDescriptor\n/FontName /AAAAAA+InstrumentSerif-Regular\n/Flags 4\n/FontFile2 21 0 R>>\nendobj\n"
      + "22 0 obj\n<</Type /Font\n/Subtype /Type0\n/BaseFont /AAAAAA+InstrumentSerif-Regular\n/DescendantFonts [23 0 R]>>\nendobj\n";
    // Chromium draws variable fonts as Type 3: the glyphs are in the file, and the descriptor has no font file.
    const type3 = "30 0 obj\n<</Type /Font\n/Subtype /Type3\n/FontMatrix [.001 0 0 -.001 0 0]\n/FontDescriptor 31 0 R\n/CharProcs 32 0 R\n/Widths [500 600]>>\nendobj\n"
      + "31 0 obj\n<</Type /FontDescriptor\n/FontName /BAAAAA+HankenGrotesk-Regular_SemiBold\n/Flags 4>>\nendobj\n";
    expect(pdfFacts(withObjects(subset + type3)).fonts).toEqual({ embedded: 2, unembedded: 0 });
    expect(() => checkPdf(withObjects(subset + type3), want)).not.toThrow();

    const bare = "40 0 obj\n<</Type /FontDescriptor\n/FontName /Georgia\n/Flags 32>>\nendobj\n";
    expect(() => checkPdf(withObjects(subset + bare), want)).toThrow(expect.objectContaining({ code: "pdf_fonts" }));
    const builtIn = "41 0 obj\n<</Type /Font\n/Subtype /Type1\n/BaseFont /Helvetica>>\nendobj\n";
    expect(pdfFacts(withObjects(builtIn)).fonts.unembedded).toBe(1);
    expect(() => checkPdf(withObjects(builtIn), want)).toThrow(expect.objectContaining({ code: "pdf_fonts" }));
    // A PDF with no text at all (a plain cover) has no fonts to embed.
    expect(() => checkPdf(fakePdf(1, want.widthMm, want.heightMm), want)).not.toThrow();
  });
});

describe("the print pass", () => {
  it("renders, stores and sends a paid order, then captures its payment", async () => {
    const order = await paidOrder();
    const { renderer, urls } = fakeRenderer();
    const storage = fakeStorage();
    const logs: { event: string; data: Record<string, unknown> }[] = [];
    // The fake renderer reads the billed page count from the URL it is given.
    const r = await runPrintPass(db, {
      log: (event, data) => logs.push({ event, data }), origin: "http://web.test/", printer: mockPrintProvider, payments: mockPaymentProvider(),
      renderer: async () => ({ ...renderer, pdf: (url) => renderer.pdf(`${url}&billed=${order.billed}`) }), storage,
    });
    expect(r.sent).toBe(1);
    expect(urls.map((u) => new URL(u).pathname)).toEqual([`/share/${shareToken}/book/print/interior`, `/share/${shareToken}/book/print/cover`]);
    const first = new URL(urls[0]!);
    expect(first.searchParams.get("order")).toBe(order.id);
    expect(checkPrintRenderKey(order.id, first.searchParams.get("k"))).toBe(true);
    expect(storage.calls.filter((u) => u.includes("/object/print-files/orders/"))).toHaveLength(2);
    expect(storage.calls.filter((u) => u.includes("/object/sign/print-files/orders/"))).toHaveLength(2);

    const view = await printOrderFor(db, order.id, AUTHOR);
    expect(view).toMatchObject({ status: "submitted" });
    expect(view!.printRef).toMatch(/^mock_/);
    const [row] = await db<{ captured_minor: string; payment_status: string; interior_path: string; cover_path: string; attempts: number }[]>`
      select captured_minor::text, payment_status, interior_path, cover_path, attempts from print_orders where id = ${order.id}`;
    expect(row).toMatchObject({ captured_minor: String(order.total), payment_status: "captured", attempts: 1 });
    expect(row!.interior_path).toMatch(new RegExp(`^orders/${order.id}/interior-`));
    expect(logs.find((l) => l.event === "print.sent")?.data).toMatchObject({ order: order.id, pages: order.billed });
    // Nothing personal and nothing signed reaches a log line.
    expect(JSON.stringify(logs)).not.toMatch(/Harbor|555|print-.*@|token=|k=/);
  });

  it("retries a render that failed, and gives up (releasing the payment) when the book changed since it was priced", async () => {
    const order = await paidOrder();
    const flaky = fakeRenderer({ fail: new Error("Timeout 90000ms exceeded") });
    const log = () => undefined;
    const one = await runPrintPass(db, { log, origin: "http://web.test", printer: mockPrintProvider, payments: mockPaymentProvider(), renderer: async () => flaky.renderer, storage: fakeStorage() });
    expect(one).toMatchObject({ sent: 0, retried: 1 });
    expect((await printOrderFor(db, order.id, AUTHOR))!.status).toBe("paid");

    const changed = fakeRenderer({ pages: (b) => b + 2 });
    const two = await runPrintPass(db, {
      log, origin: "http://web.test", printer: mockPrintProvider, payments: mockPaymentProvider(), storage: fakeStorage(),
      renderer: async () => ({ ...changed.renderer, pdf: (url) => changed.renderer.pdf(`${url}&billed=${order.billed}`) }),
    });
    expect(two).toMatchObject({ sent: 0, failed: 1 });
    expect(two.released).toBeGreaterThanOrEqual(1);
    const [row] = await db<{ status: string; last_error: string; payment_status: string; attempts: number }[]>`select status, last_error, payment_status, attempts from print_orders where id = ${order.id}`;
    expect(row).toEqual({ status: "failed", last_error: "book_changed", payment_status: "released", attempts: 2 });
  });

  it("does not send a job twice: a claimed order the printer already has only has its payment captured", async () => {
    const order = await paidOrder();
    await db`update print_orders set print_ref = 'mock_already_there' where id = ${order.id}`;
    const { renderer, urls } = fakeRenderer();
    const r = await runPrintPass(db, { log: () => undefined, origin: "http://web.test", printer: mockPrintProvider, payments: mockPaymentProvider(), renderer: async () => renderer, storage: fakeStorage() });
    expect(r.sent).toBe(1);
    expect(urls).toEqual([]);
    expect(await printOrderFor(db, order.id, AUTHOR)).toMatchObject({ status: "submitted", printRef: "mock_already_there" });
  });
});


describe("a mock order, from payment to the doorstep", () => {
  it("is sent, followed through the printer's updates, and the author is told once when it ships", async () => {
    const order = await paidOrder();
    const { renderer } = fakeRenderer();
    await runPrintPass(db, {
      log: () => undefined, origin: "http://web.test", printer: mockPrintProvider, payments: mockPaymentProvider(), storage: fakeStorage(),
      renderer: async () => ({ ...renderer, pdf: (url) => renderer.pdf(`${url}&billed=${order.billed}`) }),
    });
    const sent = await printOrderFor(db, order.id, AUTHOR);
    expect(sent).toMatchObject({ status: "submitted", tracking: null });

    // The mock printer is driven by the dev simulator, which calls this same status code.
    const ev = { provider: "mock" as const, printRef: sent!.printRef!, externalId: order.id, tracking: null };
    await applyPrintStatus(db, { ...ev, status: "in_production", statusName: "IN_PRODUCTION" });
    expect((await printOrderFor(db, order.id, AUTHOR))!.status).toBe("in_production");
    const before = (await notifications(db, AUTHOR)).items.filter((n) => n.text.includes("shipped")).length;
    await applyPrintStatus(db, { ...ev, status: "shipped", statusName: "SHIPPED", tracking: "https://tracking.example.test/1" });
    const done = await printOrderFor(db, order.id, AUTHOR);
    expect(done).toMatchObject({ status: "shipped", tracking: "https://tracking.example.test/1" });
    expect(done!.shippedAt).not.toBeNull();
    const inbox = (await notifications(db, AUTHOR)).items.filter((n) => n.text.includes("shipped"));
    expect(inbox).toHaveLength(before + 1);
    expect(inbox[0]).toMatchObject({ href: `/share/${shareToken}/book`, read: false });
    // A later pass has nothing more to send, refund or ask about for this order, and a repeat changes nothing.
    await applyPrintStatus(db, { ...ev, status: "shipped", statusName: "SHIPPED" });
    expect((await notifications(db, AUTHOR)).items.filter((n) => n.text.includes("shipped"))).toHaveLength(before + 1);
    const idle = await runPrintPass(db, { log: () => undefined, origin: "http://web.test", printer: mockPrintProvider, payments: mockPaymentProvider(), renderer: async () => fakeRenderer().renderer, storage: fakeStorage() });
    expect(idle).toMatchObject({ sent: 0, refunded: 0 });
  });

  it("is refunded when the printer turns it down after taking the money", async () => {
    const order = await paidOrder();
    const { renderer } = fakeRenderer();
    const pass = (extra: Partial<Parameters<typeof runPrintPass>[1]> = {}) => runPrintPass(db, {
      log: () => undefined, origin: "http://web.test", printer: mockPrintProvider, payments: mockPaymentProvider(), storage: fakeStorage(),
      renderer: async () => ({ ...renderer, pdf: (url) => renderer.pdf(`${url}&billed=${order.billed}`) }), ...extra,
    });
    await pass();
    const sent = await printOrderFor(db, order.id, AUTHOR);
    expect(sent!.status).toBe("submitted");
    await applyPrintStatus(db, { provider: "mock", printRef: sent!.printRef!, externalId: order.id, status: "rejected", statusName: "REJECTED", tracking: null });
    const r = await pass();
    expect(r.refunded).toBeGreaterThanOrEqual(1);
    expect(await printOrderFor(db, order.id, AUTHOR)).toMatchObject({ status: "rejected", refundedMinor: order.total, note: "The printer could not print this book. Your payment was refunded." });
    // The author is not told it shipped.
    expect((await notifications(db, AUTHOR)).items.some((n) => n.text.includes("shipped") && n.text.includes(order.id))).toBe(false);
  });

  it("asks the printer about an order that has gone quiet, and follows what it says (a webhook that never came)", async () => {
    const order = await paidOrder();
    const { renderer } = fakeRenderer();
    const base = { log: () => undefined, origin: "http://web.test", payments: mockPaymentProvider(), storage: fakeStorage(), renderer: async () => ({ ...renderer, pdf: (url: string) => renderer.pdf(`${url}&billed=${order.billed}`) }) };
    await runPrintPass(db, { ...base, printer: mockPrintProvider });
    const sent = await printOrderFor(db, order.id, AUTHOR);

    const asked: string[] = [];
    const printer: PrintProvider = { ...mockPrintProvider, async status(id) { asked.push(id); return { provider: "mock", id, status: "shipped", tracking: "https://tracking.example.test/polled" }; } };
    // Just sent: not quiet yet, so nobody is asked.
    expect((await runPrintPass(db, { ...base, printer })).polled).toBe(0);
    expect(asked).toEqual([]);
    await db`update print_orders set updated_at = now() - interval '45 minutes' where id = ${order.id}`;
    const logs: { event: string; data: Record<string, unknown> }[] = [];
    const r = await runPrintPass(db, { ...base, printer, log: (event, data) => logs.push({ event, data }) });
    expect(r).toMatchObject({ polled: 1, advanced: 1 });
    expect(asked).toEqual([sent!.printRef]);
    expect(await printOrderFor(db, order.id, AUTHOR)).toMatchObject({ status: "shipped", tracking: "https://tracking.example.test/polled" });
    expect(logs.find((l) => l.event === "print.status")?.data).toEqual({ order: order.id, status: "shipped" });
    expect((await notifications(db, AUTHOR)).items.some((n) => n.text.includes("shipped"))).toBe(true);
  });

  it("keeps going when the printer cannot be reached for a poll, logging the code and nothing else", async () => {
    const order = await paidOrder();
    const { renderer } = fakeRenderer();
    const base = { log: () => undefined, origin: "http://web.test", payments: mockPaymentProvider(), storage: fakeStorage(), renderer: async () => ({ ...renderer, pdf: (url: string) => renderer.pdf(`${url}&billed=${order.billed}`) }) };
    await runPrintPass(db, { ...base, printer: mockPrintProvider });
    await db`update print_orders set updated_at = now() - interval '45 minutes' where id = ${order.id}`;
    const down: PrintProvider = { ...mockPrintProvider, async status() { throw new Error("https://api.lulu.com/print-jobs/1/?token=secret"); } };
    const logs: { event: string; data: Record<string, unknown> }[] = [];
    const r = await runPrintPass(db, { ...base, printer: down, log: (event, data) => logs.push({ event, data }) });
    expect(r).toMatchObject({ polled: 1, advanced: 0 });
    expect(logs.find((l) => l.event === "print.poll_failed")?.data).toEqual({ order: order.id, error: "error" });
    expect(JSON.stringify(logs)).not.toMatch(/lulu|secret/);
    expect((await printOrderFor(db, order.id, AUTHOR))!.status).toBe("submitted");
  });
});
