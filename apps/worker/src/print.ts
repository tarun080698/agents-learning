import { paymentProvider, type PaymentProvider } from "@trip/commerce";
import {
  PRINT_MAX_ATTEMPTS, SocialError, applyPrintStatus, claimPrintJobs, coverSize, deletePrintFiles, interiorPageSize, printFilePath, printOrdersToPoll, printProvider,
  printRefundsDue, printReleasesDue, printRenderKey, recordPrintFailure, recordPrintFiles, recordPrintRef, recordPrintRefund, recordPrintReleased, recordPrintSubmitted,
  signedPrintUrl, sweepPrintOrders, uploadPrintFile, type PrintJob, type PrintProvider, type StorageOptions,
} from "@trip/social";
import type postgres from "postgres";

/*
 * Printed books, behind PRINT_ORDERS=1. Each pass: takes paid orders, renders the print-mode book pages to PDFs
 * in headless Chromium (interior pages with bleed, and the wraparound cover), checks their page count, size and
 * embedded fonts, flags photos too small for print, stores them in the private print-files bucket, sends the job
 * to the printer with short-lived signed links, and captures the payment once the printer has it (releasing it if
 * the order cannot be sent). Then asks the printer about orders that have gone quiet (the fallback for a webhook
 * that never came), refunds what the printer turned down, and clears shipping addresses 90 days after an order is final.
 * Logs carry order ids and error codes only: never an address, an email, a signed URL or a response body.
 */

type Db = postgres.Sql;
type LogFn = (event: string, data: Record<string, string | number | boolean | null>) => void;

const MM_TO_PT = 72 / 25.4;
const SIGNED_URL_SECONDS = 14 * 24 * 3600;

/** A failure with a code we can log and keep; `permanent` skips the remaining attempts. */
export class PrintJobError extends Error {
  constructor(readonly code: string, readonly permanent = false) {
    super(code);
    this.name = "PrintJobError";
  }
}

/** The fonts every PDF viewer and printer has built in: a PDF that names one without a font file is not self-contained. */
const BUILT_IN_FONT = /^\/?(?:[A-Z]{6}\+)?(?:Helvetica|Times|Courier|Symbol|ZapfDingbats|Arial|Arial-?[A-Za-z]+)(?:[-,A-Za-z]*)$/;

/**
 * Pages, page sizes (points) and fonts of a PDF, read from its objects (Chromium writes them uncompressed).
 * `fonts.unembedded` counts font descriptors with no font file, and fonts named without a descriptor at all
 * (the standard ones a printer would have to supply itself).
 */
export function pdfFacts(bytes: Uint8Array): { pages: number; boxes: [number, number][]; fonts: { embedded: number; unembedded: number } } {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  if (!text.startsWith("%PDF-")) return { pages: 0, boxes: [], fonts: { embedded: 0, unembedded: 0 } };
  const pages = (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
  const boxes = [...text.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => [Number(m[1]), Number(m[2])] as [number, number]);
  let embedded = 0, unembedded = 0;
  // A Type 3 font (Chromium uses one for variable fonts) draws its glyphs inside the PDF: its descriptor has no font file.
  const drawn = new Set([...text.matchAll(/\/Subtype\s*\/Type3(?:(?!endobj)[\s\S])*?\/FontDescriptor\s+(\d+)\s+0\s+R/g)].map((m) => m[1]));
  for (const m of text.matchAll(/(\d+)\s+0\s+obj\s*<<[^<>]*\/Type\s*\/FontDescriptor[^<>]*>>/g)) {
    if (/\/FontFile[23]?\b/.test(m[0]) || drawn.has(m[1]!)) embedded += 1; else unembedded += 1;
  }
  // A simple font dictionary that names a built-in face and points at no descriptor.
  for (const m of text.matchAll(/<<[^<>]*\/Type\s*\/Font\b[^<>]*>>/g)) {
    const base = /\/BaseFont\s*(\/[^\s/<>[\]]+)/.exec(m[0])?.[1];
    if (base && !/\/(?:FontDescriptor|DescendantFonts)\b/.test(m[0]) && !/\/Subtype\s*\/Type3/.test(m[0]) && BUILT_IN_FONT.test(base)) unembedded += 1;
  }
  return { pages, boxes, fonts: { embedded, unembedded } };
}

/** Throws unless the PDF has `pages` pages, each `widthMm` x `heightMm` (within half a millimetre), with every font embedded. */
export function checkPdf(bytes: Uint8Array, want: { pages: number; widthMm: number; heightMm: number }): void {
  const facts = pdfFacts(bytes);
  if (facts.pages !== want.pages) throw new PrintJobError(`pdf_pages_${facts.pages}_of_${want.pages}`);
  const w = want.widthMm * MM_TO_PT, h = want.heightMm * MM_TO_PT;
  const tol = 0.5 * MM_TO_PT;
  if (facts.boxes.length < want.pages || facts.boxes.some(([bw, bh]) => Math.abs(bw - w) > tol || Math.abs(bh - h) > tol)) throw new PrintJobError("pdf_size");
  if (facts.fonts.unembedded > 0) throw new PrintJobError("pdf_fonts");
}

export interface Renderer {
  /** Opens the page and prints it to PDF at the page's own CSS page size. Returns the PDF and the page's data-* facts. */
  pdf(url: string): Promise<{ bytes: Uint8Array; facts: Record<string, string> }>;
  close(): Promise<void>;
}

/** Headless Chromium through Playwright, loaded only when there is something to print. */
export async function playwrightRenderer(): Promise<Renderer> {
  let chromium: typeof import("@playwright/test").chromium;
  try {
    ({ chromium } = await import("@playwright/test"));
  } catch {
    throw new PrintJobError("renderer_missing");
  }
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, javaScriptEnabled: true });
  return {
    async pdf(url) {
      const page = await context.newPage();
      try {
        const res = await page.goto(url, { waitUntil: "networkidle", timeout: 90_000 });
        if (!res || res.status() !== 200) throw new PrintJobError(`render_http_${res?.status() ?? 0}`, res?.status() === 404);
        await page.evaluate(async () => { await document.fonts.ready; });
        await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete), null, { timeout: 60_000 });
        const broken = await page.evaluate(() => Array.from(document.images).filter((i) => i.naturalWidth === 0).length);
        if (broken > 0) throw new PrintJobError("images_missing");
        // The page measures its own photos once they have loaded (see ImageAudit); a page that never says is still printed.
        await page.waitForFunction(() => { const r = document.querySelector("[data-print]"); return !r || r.getAttribute("data-audit") === "done"; }, null, { timeout: 20_000 }).catch(() => undefined);
        const facts = await page.evaluate(() => {
          const root = document.querySelector<HTMLElement>("[data-print]");
          return root ? { ...root.dataset } as Record<string, string> : {};
        });
        const bytes = await page.pdf({ preferCSSPageSize: true, printBackground: true });
        return { bytes: new Uint8Array(bytes), facts };
      } finally {
        await page.close().catch(() => undefined);
      }
    },
    async close() {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
}

export interface PrintPassOptions {
  log: LogFn;
  /** Where the web app answers for the headless browser (PRINT_RENDER_ORIGIN, else localhost on WEB_PORT). */
  origin?: string;
  renderer?: () => Promise<Renderer>;
  printer?: PrintProvider;
  payments?: PaymentProvider;
  storage?: StorageOptions;
  now?: Date;
  /** Minutes an order may be quiet before the printer is asked about it (PRINT_POLL_MINUTES, default 30). */
  pollQuietMinutes?: number;
}

const renderOrigin = (): string => (process.env.PRINT_RENDER_ORIGIN?.trim() || `http://localhost:${process.env.WEB_PORT?.trim() || "3000"}`).replace(/\/+$/, "");

const codeOf = (err: unknown): string =>
  err instanceof PrintJobError ? err.code
  : err instanceof SocialError ? err.code
  : err instanceof Error && err.name === "ProviderError" ? `payment_${(err as Error & { code?: string }).code ?? "failed"}`
  : err instanceof Error && /timeout/i.test(err.name + err.message) ? "timeout"
  : "error";

/** Renders, stores and sends one claimed order, then captures its payment. */
async function sendJob(db: Db, job: PrintJob, renderer: Renderer, o: Required<Pick<PrintPassOptions, "log">> & { origin: string; printer: PrintProvider; payments: PaymentProvider; storage?: StorageOptions }): Promise<void> {
  if (job.printProvider !== o.printer.name) throw new PrintJobError("printer_changed", true);
  if (!job.paymentRef || job.paymentProvider !== o.payments.name) throw new PrintJobError("payment_changed", true);
  const sent = job.printRef ? { id: job.printRef, status: "created" } : await render(db, job, renderer, o);
  let captured: number;
  try {
    captured = (await o.payments.capture({ ref: job.paymentRef, amountMinor: job.totalMinor, orderId: job.id })).capturedMinor;
  } catch (err) {
    // No money, no book: take the job back from the printer while it is still unpaid there.
    await o.printer.cancel(sent.id).catch(() => undefined);
    throw new PrintJobError(`capture_${codeOf(err)}`, true);
  }
  await recordPrintSubmitted(db, job.id, { printRef: sent.id, printStatus: sent.status, capturedMinor: captured, paymentStatus: "captured" });
  o.log("print.sent", { order: job.id, printer: o.printer.name, pages: job.billedPages, copies: job.quantity });
}

/** The print files, stored and handed to the printer. Returns the printer's job. */
async function render(db: Db, job: PrintJob, renderer: Renderer, o: { log: LogFn; origin: string; printer: PrintProvider; storage?: StorageOptions }): Promise<{ id: string; status: string }> {
  if (!job.postId || !job.shareToken) throw new PrintJobError("post_gone", true);
  if (!job.address || !job.email) throw new PrintJobError("address_gone", true);
  const key = printRenderKey(job.id);
  const base = `${o.origin}/share/${encodeURIComponent(job.shareToken)}/book/print`;
  const query = `?order=${job.id}&k=${encodeURIComponent(key)}`;

  /** Photos that print below 150 dpi are flagged, not refused: the book is the author's, and the order is paid. */
  const flagSmall = (file: "interior" | "cover", facts: Record<string, string>): void => {
    const low = Number(facts.lowRes ?? 0);
    if (low > 0) o.log("print.low_res", { order: job.id, file, images: Number(facts.images ?? 0), low, minPpi: Number(facts.minPpi ?? 0) });
  };

  const interior = await renderer.pdf(`${base}/interior${query}`);
  // The post changed since it was priced (more or fewer pages): it cannot be printed as ordered.
  if (Number(interior.facts.pages) !== job.billedPages) throw new PrintJobError("book_changed", true);
  checkPdf(interior.bytes, { pages: job.billedPages, ...interiorPageSize() });
  flagSmall("interior", interior.facts);
  const cover = await renderer.pdf(`${base}/cover${query}`);
  checkPdf(cover.bytes, { pages: 1, ...coverSize(job.billedPages) });
  flagSmall("cover", cover.facts);

  const interiorPath = printFilePath(job.id, "interior");
  const coverPath = printFilePath(job.id, "cover");
  await uploadPrintFile(interiorPath, interior.bytes, o.storage);
  await uploadPrintFile(coverPath, cover.bytes, o.storage);
  await recordPrintFiles(db, job.id, { interiorPath, coverPath });
  const [interiorUrl, coverUrl] = await Promise.all([signedPrintUrl(interiorPath, SIGNED_URL_SECONDS, o.storage), signedPrintUrl(coverPath, SIGNED_URL_SECONDS, o.storage)]);

  const sent = await o.printer.submit({
    externalId: job.id, title: job.title, interiorUrl, coverUrl, pages: job.billedPages, quantity: job.quantity, level: job.level, address: job.address, email: job.email,
  });
  await recordPrintRef(db, job.id, { printRef: sent.id, printStatus: sent.status });
  return sent;
}

/** One pass over the print queue. Safe to run on several workers: orders are claimed with skip-locked. */
export async function runPrintPass(db: Db, o: PrintPassOptions): Promise<{ sent: number; failed: number; retried: number; refunded: number; released: number; lapsed: number; cleared: number; polled: number; advanced: number }> {
  const printer = o.printer ?? printProvider();
  const payments = o.payments ?? paymentProvider();
  const origin = (o.origin ?? renderOrigin()).replace(/\/+$/, "");
  const out = { sent: 0, failed: 0, retried: 0, refunded: 0, released: 0, lapsed: 0, cleared: 0, polled: 0, advanced: 0 };

  const jobs = await claimPrintJobs(db, { limit: 2 });
  if (jobs.length > 0) {
    let renderer: Renderer | null = null;
    try {
      renderer = await (o.renderer ?? playwrightRenderer)();
    } catch (err) {
      for (const job of jobs) await recordPrintFailure(db, job.id, { error: codeOf(err), final: job.attempts >= PRINT_MAX_ATTEMPTS });
      o.log("print.renderer_failed", { error: codeOf(err), orders: jobs.length });
      renderer = null;
    }
    if (renderer) {
      try {
        for (const job of jobs) {
          try {
            await sendJob(db, job, renderer, { log: o.log, origin, printer, payments, storage: o.storage });
            out.sent += 1;
          } catch (err) {
            const code = codeOf(err);
            const final = (err instanceof PrintJobError && err.permanent) || job.attempts >= PRINT_MAX_ATTEMPTS;
            await recordPrintFailure(db, job.id, { error: code, final });
            if (final) out.failed += 1; else out.retried += 1;
            o.log(final ? "print.failed" : "print.retry", { order: job.id, error: code, attempt: job.attempts });
          }
        }
      } finally {
        await renderer.close();
      }
    }
  }

  // Orders the printer has had for a while without a word (a webhook that never came): ask it. Webhooks stay the
  // main way status arrives; this only catches up. The mock printer has no progress of its own to report.
  for (const p of await printOrdersToPoll(db, { limit: 5, quietMinutes: o.pollQuietMinutes ?? Math.max(1, Number(process.env.PRINT_POLL_MINUTES ?? 30)) })) {
    if (p.printProvider !== printer.name) continue;
    out.polled += 1;
    try {
      const seen = await printer.status(p.printRef);
      const applied = await applyPrintStatus(db, { provider: seen.provider, printRef: p.printRef, externalId: p.id, status: seen.status, statusName: seen.status.toUpperCase(), tracking: seen.tracking });
      if (applied?.changed) {
        out.advanced += 1;
        o.log("print.status", { order: p.id, status: applied.status });
      }
    } catch (err) {
      o.log("print.poll_failed", { order: p.id, error: codeOf(err) });
    }
  }

  // Released before any capture (failed here, or turned down by the printer first).
  for (const r of await printReleasesDue(db)) {
    if (r.paymentProvider !== payments.name) continue;
    try {
      await payments.release({ ref: r.paymentRef });
      await recordPrintReleased(db, r.id);
      out.released += 1;
    } catch (err) {
      o.log("print.release_failed", { order: r.id, error: codeOf(err) });
    }
  }
  // Captured, then rejected or cancelled by the printer: refund what was taken.
  for (const r of await printRefundsDue(db)) {
    if (r.paymentProvider !== payments.name) continue;
    try {
      const { refundedMinor } = await payments.refund({ ref: r.paymentRef, amountMinor: r.amountMinor, key: `print-refund-${r.id}` });
      await recordPrintRefund(db, r.id, refundedMinor);
      out.refunded += 1;
      o.log("print.refunded", { order: r.id, amountMinor: refundedMinor });
    } catch (err) {
      o.log("print.refund_failed", { order: r.id, error: codeOf(err) });
    }
  }

  const swept = await sweepPrintOrders(db, { now: o.now });
  out.lapsed = swept.lapsed;
  out.cleared = swept.cleared;
  if (swept.files.length > 0) await deletePrintFiles(swept.files, o.storage).catch((err: unknown) => o.log("print.files_delete_failed", { error: codeOf(err), files: swept.files.length }));
  if (swept.lapsed + swept.cleared > 0) o.log("print.swept", { lapsed: swept.lapsed, cleared: swept.cleared, files: swept.files.length });
  return out;
}

/** Every minute (PRINT_SCAN_SECONDS), only with PRINT_ORDERS=1. */
export function startPrintScheduler(db: Db, o: { log: LogFn; signal: AbortSignal; everyMs?: number }): void {
  if (process.env.PRINT_ORDERS !== "1") return;
  let running = false;
  const pass = async (): Promise<void> => {
    if (running || o.signal.aborted) return;
    running = true;
    try {
      const r = await runPrintPass(db, { log: o.log });
      if (r.sent + r.failed + r.retried + r.refunded + r.released + r.advanced > 0) o.log("print.pass", r);
    } catch (error) {
      o.log("print.pass_failed", { error: codeOf(error) });
    } finally {
      running = false;
    }
  };
  const every = o.everyMs ?? Math.max(15, Number(process.env.PRINT_SCAN_SECONDS ?? 60)) * 1000;
  const first = setTimeout(() => void pass(), 10_000);
  const timer = setInterval(() => void pass(), every);
  first.unref();
  timer.unref();
  o.signal.addEventListener("abort", () => { clearTimeout(first); clearInterval(timer); }, { once: true });
}
