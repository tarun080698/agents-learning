import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Moment, PostDetail, PostMedia } from "@trip/protocol";
import { SocialError } from "./db";

/*
 * The printed trip book (print on demand from a post): the page plan the book page renders and quotes are priced
 * from, and the print partner behind an order. The mock partner is the default; a real one (Lulu's Print API) runs
 * only with PRINT_ORDERS=1 and its keys.
 */

/* ------------------------------------------------------------------ */
/* The page plan                                                        */
/* ------------------------------------------------------------------ */

export type BookPageKind = "cover" | "title" | "glance" | "map" | "day" | "dayPhotos" | "snapshots" | "change" | "cost" | "notes" | "back";

export interface BookPage {
  kind: BookPageKind;
  /** Printed page number for interior pages; covers have none. */
  folio: number | null;
  /** Interior page 1 is a right-hand page, so odd folios are rectos. */
  side: "recto" | "verso" | "cover";
  /** The day (0-based index) a day page belongs to. */
  day?: number;
  /** Media ids to place on the page, in order (images, and embeds with a thumbnail). */
  media?: string[];
  /** The author's moments shown on the page. */
  moments?: Moment[];
}

export interface BookPlan {
  pages: BookPage[];
  /** Interior pages (everything but the two covers): what a printer bills. Always even. */
  interiorPages: number;
  /** The photo for the front cover, when the post has one of its own. */
  coverMedia: string | null;
}

const PER_PAGE = 4;
const printable = (m: PostMedia): boolean => (m.kind === "image" && Boolean(m.src)) || (m.kind === "embed" && Boolean(m.embed?.thumbnail));

/**
 * Lays the book out: title, the trip at a glance, the route map, then one spread per day (the stops on the left,
 * that day's photos and moments on the right), loose photos, what the author would change, the cost, and the back.
 * Days always open on a left-hand page. A day with no photos of its own borrows a photo not tied to any day; the
 * book page fills a day with none with its map or ruled lines. The interior is padded to an even count.
 */
export function planBook(post: Pick<PostDetail, "summary" | "media" | "moments" | "changeNotes">, o: { minPages?: number } = {}): BookPlan {
  const days = [...post.summary.days].sort((a, b) => a.index - b.index);
  const dayIndexes = new Set(days.map((d) => d.index));
  const usable = post.media.filter(printable);
  const byDay = new Map<number, string[]>();
  const pool: string[] = [];
  for (const m of usable) {
    if (m.dayIndex != null && dayIndexes.has(m.dayIndex)) {
      const list = byDay.get(m.dayIndex) ?? [];
      if (list.length < PER_PAGE) { list.push(m.id); byDay.set(m.dayIndex, list); } else pool.push(m.id);
    } else pool.push(m.id);
  }
  const coverMedia = usable.find((m) => m.kind === "image")?.id ?? null;

  const interior: Omit<BookPage, "folio" | "side">[] = [
    { kind: "title" },
    { kind: "glance", moments: post.moments.filter((m) => m.dayIndex == null || !dayIndexes.has(m.dayIndex)) },
    { kind: "map" },
  ];
  for (const d of days) {
    const own = byDay.get(d.index) ?? [];
    // Only a full-size photo is lent: an embed's thumbnail is too small to fill a page.
    const lend = own.length > 0 ? -1 : pool.findIndex((id) => usable.find((m) => m.id === id)?.kind === "image");
    const media = own.length > 0 ? own : lend >= 0 ? pool.splice(lend, 1) : [];
    interior.push({ kind: "day", day: d.index });
    interior.push({ kind: "dayPhotos", day: d.index, media, moments: post.moments.filter((m) => m.dayIndex === d.index) });
  }
  for (let i = 0; i < pool.length; i += PER_PAGE) interior.push({ kind: "snapshots", media: pool.slice(i, i + PER_PAGE) });
  if (post.changeNotes.trim()) interior.push({ kind: "change" });
  interior.push({ kind: "cost" });
  // Note pages make the count even, and reach the printer's minimum when printing.
  const target = [o.minPages ?? 0, interior.length].reduce((a, n) => Math.max(a, n + (n % 2)), 0);
  while (interior.length < target) interior.push({ kind: "notes" });

  const pages: BookPage[] = [
    { kind: "cover", folio: null, side: "cover" },
    ...interior.map((p, i) => ({ ...p, folio: i + 1, side: (i % 2 === 0 ? "recto" : "verso") as BookPage["side"] })),
    { kind: "back", folio: null, side: "cover" },
  ];
  return { pages, interiorPages: interior.length, coverMedia };
}

/* ------------------------------------------------------------------ */
/* Print-ready files (Lulu's published specification)                   */
/* ------------------------------------------------------------------ */

/*
 * Source for every number below: the Lulu Book Creation Guide
 * (https://assets.lulu.com/media/guides/en/lulu-book-creation-guide.pdf), "Bleed Margin", "Safety Margin",
 * "Gutter Additions" and "Spine Width Calculations", and help.api.lulu.com ("Calculating spine width").
 */

/** Lulu prints every file with 0.125 in (3.175 mm) of bleed on all sides; it is trimmed away. */
export const BLEED_MM = 3.175;
/** Words, folios and faces stay 0.5 in (12.7 mm) inside the trim. */
export const SAFETY_MM = 12.7;
/** A5 (Lulu's 5.83 x 8.27 in trim). */
export const A5_TRIM_MM = { width: 148, height: 210 } as const;
/** Lulu's minimum for a perfect-bound paperback. */
export const MIN_PRINT_PAGES = 32;

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const checkPages = (pages: number): void => {
  if (!Number.isInteger(pages) || pages < 1 || pages > 800) throw new SocialError("pages", "This book has too many pages to print.", 400);
};

/** Pages printed and billed: the plan's pages, padded to an even count and to the printer's minimum. */
export const printedPages = (pages: number): number => Math.max(MIN_PRINT_PAGES, pages + (pages % 2));

/** Pages per inch of the paper in Lulu's product codes ("...080CW444MXX": the three digits after the paper code). */
export const DEFAULT_PAGES_PER_INCH = 444;

export function pagesPerInch(product: string): number {
  const n = Number(/(?:UW|UC|CW|CC|LW|LC)(\d{3})[A-Z]{3}$/.exec(product)?.[1]);
  return Number.isFinite(n) && n >= 200 && n <= 900 ? n : DEFAULT_PAGES_PER_INCH;
}

/**
 * Paperback spine width in millimetres, the one place the formula lives. Lulu's: (interior pages / pages per inch)
 * + 0.06 in, which for 444 is (interior pages / 17.48) + 1.524 mm. The spine thickens with the page count and
 * with the paper: `pagesPerInch` is the paper's figure (444 for the 80# coated paper of A5_BOOK), or read it
 * from a product code with `pagesPerInch(product)`.
 */
export function spineWidthMm(interiorPages: number, perInch = DEFAULT_PAGES_PER_INCH): number {
  checkPages(interiorPages);
  if (!Number.isFinite(perInch) || perInch <= 0) throw new SocialError("paper", "That paper cannot be printed.", 400);
  return round3((interiorPages / perInch + 0.06) * 25.4);
}

export interface CoverSize {
  /** The whole wraparound file: back, spine and front, with bleed on the outer edges. */
  widthMm: number;
  heightMm: number;
  spineMm: number;
  /** Lulu: no spine text on books of 80 pages or fewer, where a small shift would push it onto a cover. */
  spineText: boolean;
}

/** The one-piece cover: (trim width + bleed) x 2 + spine wide, trim height + bleed x 2 high. */
export function coverSize(interiorPages: number, trim: { width: number; height: number } = A5_TRIM_MM, product: string = A5_BOOK): CoverSize {
  const spineMm = spineWidthMm(interiorPages, pagesPerInch(product));
  return { widthMm: round3(2 * (trim.width + BLEED_MM) + spineMm), heightMm: round3(trim.height + 2 * BLEED_MM), spineMm, spineText: interiorPages > 80 };
}

/** One interior page as printed: the trim plus bleed on every side. */
export const interiorPageSize = (trim: { width: number; height: number } = A5_TRIM_MM): { widthMm: number; heightMm: number } =>
  ({ widthMm: round3(trim.width + 2 * BLEED_MM), heightMm: round3(trim.height + 2 * BLEED_MM) });

/** Lulu's recommended total inside (binding side) margin for the page count. */
export function gutterMm(pages: number): number {
  if (pages <= 60) return 13;
  if (pages <= 150) return 16;
  if (pages <= 400) return 25;
  if (pages <= 600) return 29;
  return 32;
}

/* ------------------------------------------------------------------ */
/* The render key                                                       */
/* ------------------------------------------------------------------ */

/*
 * The print-mode book pages render one paid order for our worker's headless browser, which has no session. They
 * open only with a key made from the order id and an expiry, signed with a server secret (PRINT_RENDER_SECRET,
 * else derived from the service role key, which both the app and the worker hold).
 */
function renderSecret(): Buffer {
  const raw = process.env.PRINT_RENDER_SECRET?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!raw) throw new SocialError("not_configured", "Printing is not set up on this server.", 503);
  return createHmac("sha256", raw).update("trip-studio/print-render/v1").digest();
}

const renderSig = (orderId: string, exp: number): string => createHmac("sha256", renderSecret()).update(`${orderId.toLowerCase()}.${exp}`).digest("base64url");

/** "<expiry seconds>.<signature>", valid for `ttlMs` (default 30 minutes). */
export function printRenderKey(orderId: string, o: { now?: number; ttlMs?: number } = {}): string {
  const exp = Math.floor(((o.now ?? Date.now()) + (o.ttlMs ?? 30 * 60_000)) / 1000);
  return `${exp}.${renderSig(orderId, exp)}`;
}

export function checkPrintRenderKey(orderId: string, key: string | null | undefined, now = Date.now()): boolean {
  const m = typeof key === "string" ? /^(\d{9,11})\.([A-Za-z0-9_-]{43})$/.exec(key) : null;
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 < now) return false;
  const a = Buffer.from(m[2]!);
  const b = Buffer.from(renderSig(orderId, exp));
  return a.length === b.length && timingSafeEqual(a, b);
}

/* ------------------------------------------------------------------ */
/* Print partners                                                       */
/* ------------------------------------------------------------------ */

export const SHIPPING_LEVELS = ["MAIL", "PRIORITY_MAIL", "GROUND", "EXPEDITED", "EXPRESS"] as const;
export type ShippingLevel = (typeof SHIPPING_LEVELS)[number];

export interface ShippingAddress {
  name: string; street1: string; street2?: string | null; city: string; stateCode?: string | null; postcode: string;
  /** ISO 3166-1 alpha-2. */
  countryCode: string; phone: string;
}

export interface QuoteInput { pages: number; quantity: number; level: ShippingLevel; address: Partial<ShippingAddress> & { countryCode: string } }

export interface PrintQuote {
  provider: "mock" | "lulu";
  /** A sample price from the mock partner, not an offer. */
  sample: boolean;
  currency: string;
  pages: number;
  /** Pages billed: the partner's minimum, rounded to an even count. */
  billedPages: number;
  quantity: number;
  level: ShippingLevel;
  /** Per copy, before shipping and tax. */
  unit: number;
  shipping: number;
  tax: number;
  total: number;
  /** The book's format, in the partner's terms. */
  product: string;
}

export interface SubmitInput {
  /** Our order id, echoed back by the partner. */
  externalId: string;
  title: string;
  /** Print-ready PDFs the partner downloads (interior pages, and the wraparound cover). */
  interiorUrl: string;
  coverUrl: string;
  pages: number;
  quantity: number;
  level: ShippingLevel;
  address: ShippingAddress;
  email: string;
}

export type PrintStatus = "created" | "awaiting_payment" | "in_production" | "shipped" | "rejected" | "cancelled" | "unknown";
export interface PrintOrder { provider: "mock" | "lulu"; id: string; status: PrintStatus; tracking: string | null }

export interface PrintProvider {
  readonly name: "mock" | "lulu";
  /** Whether a job is printed and paid for: only "live" ever is. */
  readonly mode: "mock" | "sandbox" | "live";
  quote(input: QuoteInput): Promise<PrintQuote>;
  submit(input: SubmitInput): Promise<PrintOrder>;
  status(orderId: string): Promise<PrintOrder>;
  /** Cancels a job the printer has not been paid for yet (Lulu refuses once it is paid). */
  cancel(orderId: string): Promise<PrintOrder>;
}

/** A5 portrait, full colour, premium, perfect bound, 80# coated white, matte cover (Lulu's product code). */
export const A5_BOOK = "0583X0827FCPREPB080CW444MXX";
const MAX_PAGES = 800;
const round2 = (n: number): number => Math.round(n * 100) / 100;
const billed = printedPages;

function checkQuote(input: QuoteInput): void {
  if (!Number.isInteger(input.pages) || input.pages < 1 || input.pages > MAX_PAGES) throw new SocialError("pages", "This book has too many pages to print.", 400);
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 20) throw new SocialError("quantity", "Order between 1 and 20 copies.", 400);
  if (!/^[A-Z]{2}$/.test(input.address.countryCode)) throw new SocialError("country", "Pick the country to ship to.", 400);
  if (!SHIPPING_LEVELS.includes(input.level)) throw new SocialError("shipping", "Pick a shipping speed.", 400);
}

const MOCK_SHIPPING: Record<ShippingLevel, number> = { MAIL: 5.99, PRIORITY_MAIL: 9.99, GROUND: 7.49, EXPEDITED: 14.99, EXPRESS: 24.99 };

/** Deterministic sample prices near a real A5 colour paperback, so the order flow can be built and tested. */
export const mockPrintProvider: PrintProvider = {
  name: "mock",
  mode: "mock",
  async quote(input) {
    checkQuote(input);
    const pages = billed(input.pages);
    const unit = round2(3.25 + 0.1 * pages);
    const domestic = input.address.countryCode === "US";
    const shipping = round2(MOCK_SHIPPING[input.level] * (domestic ? 1 : 1.8) + 0.75 * (input.quantity - 1));
    return { provider: "mock", sample: true, currency: "USD", pages: input.pages, billedPages: pages, quantity: input.quantity, level: input.level, unit, shipping, tax: 0, total: round2(unit * input.quantity + shipping), product: A5_BOOK };
  },
  async submit() {
    return { provider: "mock", id: `mock_${randomUUID()}`, status: "created", tracking: null };
  },
  async status(orderId) {
    return { provider: "mock", id: orderId, status: orderId.startsWith("mock_") ? "created" : "unknown", tracking: null };
  },
  async cancel(orderId) {
    return { provider: "mock", id: orderId, status: "cancelled", tracking: null };
  },
};

/* ------------------------------------------------------------------ */
/* Lulu (stub: the request shapes of Lulu's Print API, untested live)   */
/* ------------------------------------------------------------------ */

interface LuluOptions { clientKey: string; clientSecret: string; sandbox?: boolean; fetch?: typeof fetch }

const LULU_STATUS: Record<string, PrintStatus> = {
  CREATED: "created", UNPAID: "awaiting_payment", PAYMENT_IN_PROGRESS: "awaiting_payment", PRODUCTION_DELAYED: "in_production",
  PRODUCTION_READY: "in_production", IN_PRODUCTION: "in_production", SHIPPED: "shipped", REJECTED: "rejected", CANCELED: "cancelled",
};

const luluAddress = (a: Partial<ShippingAddress> & { countryCode: string }): Record<string, string> => {
  const out: Record<string, string> = { country_code: a.countryCode };
  if (a.name) out.name = a.name;
  if (a.street1) out.street1 = a.street1;
  if (a.street2) out.street2 = a.street2;
  if (a.city) out.city = a.city;
  if (a.stateCode) out.state_code = a.stateCode;
  if (a.postcode) out.postcode = a.postcode;
  if (a.phone) out.phone_number = a.phone;
  return out;
};

export function luluPrintProvider(o: LuluOptions): PrintProvider {
  const base = o.sandbox ? "https://api.sandbox.lulu.com" : "https://api.lulu.com";
  const doFetch = o.fetch ?? fetch;
  let cached: { token: string; until: number } | null = null;
  const fail = () => new SocialError("print_failed", "The printer did not answer. Try again in a moment.", 502);

  async function token(): Promise<string> {
    if (cached && cached.until > Date.now()) return cached.token;
    const res = await doFetch(`${base}/auth/realms/glasstree/protocol/openid-connect/token`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${o.clientKey}:${o.clientSecret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    const body = res?.ok ? ((await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null) : null;
    if (!body?.access_token) throw fail();
    cached = { token: body.access_token, until: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 60) * 1000 };
    return cached.token;
  }

  async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<Record<string, unknown>> {
    const res = await doFetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json", accept: "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    const body = res ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null;
    if (!res?.ok || !body) throw fail();
    return body;
  }

  const money = (v: unknown): number => round2(Number(v ?? 0) || 0);
  const order = (b: Record<string, unknown>): PrintOrder => {
    const status = (b.status as { name?: string } | undefined)?.name ?? (b.name as string | undefined) ?? "";
    const tracking = Array.isArray(b.line_items) ? ((b.line_items[0] as { tracking_urls?: string[] } | undefined)?.tracking_urls?.[0] ?? null) : null;
    return { provider: "lulu", id: String(b.id ?? ""), status: LULU_STATUS[status] ?? "unknown", tracking };
  };

  return {
    name: "lulu",
    mode: o.sandbox ? "sandbox" : "live",
    async quote(input) {
      checkQuote(input);
      const pages = billed(input.pages);
      const b = await call("/print-job-cost-calculations/", {
        method: "POST",
        body: { line_items: [{ page_count: pages, pod_package_id: A5_BOOK, quantity: input.quantity }], shipping_address: luluAddress(input.address), shipping_option: input.level },
      });
      const line = (Array.isArray(b.line_item_costs) ? b.line_item_costs[0] : null) as { cost_excl_discounts?: string; total_cost_excl_tax?: string } | null;
      const ship = b.shipping_cost as { total_cost_excl_tax?: string } | undefined;
      return {
        provider: "lulu", sample: false, currency: String(b.currency ?? "USD"), pages: input.pages, billedPages: pages, quantity: input.quantity, level: input.level,
        unit: round2(money(line?.total_cost_excl_tax) / input.quantity), shipping: money(ship?.total_cost_excl_tax), tax: money(b.total_tax), total: money(b.total_cost_incl_tax), product: A5_BOOK,
      };
    },
    async submit(input) {
      const b = await call("/print-jobs/", {
        method: "POST",
        body: {
          contact_email: input.email, external_id: input.externalId, shipping_level: input.level,
          shipping_address: luluAddress(input.address),
          line_items: [{ external_id: input.externalId, title: input.title.slice(0, 255), quantity: input.quantity,
            printable_normalization: { pod_package_id: A5_BOOK, cover: { source_url: input.coverUrl }, interior: { source_url: input.interiorUrl } } }],
        },
      });
      return order(b);
    },
    async status(orderId) {
      if (!/^\d{1,20}$/.test(orderId)) throw new SocialError("not_found", "That order does not exist.", 404);
      const b = await call(`/print-jobs/${orderId}/`);
      return order(b);
    },
    async cancel(orderId) {
      if (!/^\d{1,20}$/.test(orderId)) throw new SocialError("not_found", "That order does not exist.", 404);
      const b = await call(`/print-jobs/${orderId}/status/`, { method: "PUT", body: { name: "CANCELED" } });
      return { provider: "lulu", id: orderId, status: LULU_STATUS[String(b.name ?? "")] ?? "unknown", tracking: null };
    },
  };
}

/** The partner orders go to: Lulu with PRINT_ORDERS=1 and its keys, otherwise the mock. */
export function printProvider(o: { fetch?: typeof fetch } = {}): PrintProvider {
  const key = process.env.LULU_CLIENT_KEY?.trim();
  const secret = process.env.LULU_CLIENT_SECRET?.trim();
  if (process.env.PRINT_ORDERS === "1" && key && secret) return luluPrintProvider({ clientKey: key, clientSecret: secret, sandbox: process.env.LULU_SANDBOX === "1", fetch: o.fetch });
  return mockPrintProvider;
}

/* ------------------------------------------------------------------ */
/* Printer webhooks                                                     */
/* ------------------------------------------------------------------ */

export interface PrintStatusEvent {
  provider: "mock" | "lulu";
  /** The printer's job id. */
  printRef: string;
  /** Our order id, when the printer echoes it. */
  externalId: string | null;
  status: PrintStatus;
  /** The printer's own status name (kept for support, e.g. Lulu's ERROR). */
  statusName: string;
  tracking: string | null;
}

/**
 * Lulu signs each webhook body with HMAC-SHA256, keyed with the API secret, over the raw body, in the
 * `Lulu-HMAC-SHA256` header. The guide does not name the encoding, so hex and base64 are both accepted.
 */
export function verifyLuluWebhook(rawBody: string, header: string | null, secret: string): boolean {
  const sig = header?.trim();
  if (!sig || !secret || sig.length > 200) return false;
  const mac = createHmac("sha256", Buffer.from(secret, "utf8")).update(Buffer.from(rawBody, "utf8")).digest();
  const same = (a: string, b: string): boolean => {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  };
  return same(sig.toLowerCase(), mac.toString("hex")) || same(sig, mac.toString("base64"));
}

/** A PRINT_JOB_STATUS_CHANGED body ({ topic, data: <print job> }) as a status event; null for anything else. */
export function parseLuluWebhook(body: unknown): PrintStatusEvent | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { topic?: unknown; data?: unknown };
  if (b.topic !== "PRINT_JOB_STATUS_CHANGED" || !b.data || typeof b.data !== "object") return null;
  const job = b.data as { id?: unknown; external_id?: unknown; status?: { name?: unknown }; line_items?: unknown };
  const id = typeof job.id === "number" || typeof job.id === "string" ? String(job.id) : "";
  const name = typeof job.status?.name === "string" ? job.status.name : "";
  if (!/^\d{1,20}$/.test(id) || !name) return null;
  const items = Array.isArray(job.line_items) ? (job.line_items as { tracking_urls?: unknown }[]) : [];
  const url = items.flatMap((li) => (Array.isArray(li.tracking_urls) ? li.tracking_urls : [])).find((u): u is string => typeof u === "string" && /^https:\/\/[^\s]{4,500}$/.test(u)) ?? null;
  return {
    provider: "lulu", printRef: id, externalId: typeof job.external_id === "string" ? job.external_id.slice(0, 100) : null,
    status: LULU_STATUS[name] ?? "unknown", statusName: name.slice(0, 40), tracking: url,
  };
}
