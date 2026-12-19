import { z } from "zod";
import { SocialError, isUuid, isoOrNull, jsonb, type Db, type Tx } from "./db";
import { notify } from "./notifications";
import { postById } from "./posts";
import { SHIPPING_LEVELS, planBook, printProvider, type PrintProvider, type PrintQuote, type PrintStatusEvent, type ShippingAddress, type ShippingLevel } from "./print";

/*
 * Print orders: an author buys printed copies of their own post's book.
 *   quoted (address and price saved) -> paid (payment authorized) -> submitting (the worker renders the PDFs and
 *   sends the job) -> submitted (the printer took it; payment captured) -> in_production -> shipped,
 *   or rejected / cancelled by the printer (refunded), or failed here (the authorization is released).
 * Payment is @trip/commerce's provider, called by the app and the worker; this module records what happened.
 * The shipping address and contact email are personal data: kept in the order row only, shown back as no more than
 * a name, city and country, never logged, and cleared by the sweep.
 */

export type PrintOrderStatus = "quoted" | "paid" | "submitting" | "submitted" | "in_production" | "shipped" | "rejected" | "cancelled" | "failed";
export type PrintMode = "mock" | "sandbox" | "live";

export interface PrintOrderView {
  id: string;
  postId: string | null;
  status: PrintOrderStatus;
  quantity: number;
  level: ShippingLevel;
  pages: number;
  /** Pages printed (the printer's minimum, padded with note pages). */
  billedPages: number;
  currency: string;
  unitMinor: number;
  shippingMinor: number;
  taxMinor: number;
  totalMinor: number;
  refundedMinor: number;
  /** Priced by the mock printer: a sample, not an offer. */
  sample: boolean;
  mode: PrintMode;
  printProvider: "mock" | "lulu";
  /** The printer's job id, once it has one. */
  printRef: string | null;
  tracking: string | null;
  /** Where it goes, without the street; null once the address is cleared. */
  shipTo: { name: string; city: string; countryCode: string } | null;
  createdAt: string;
  paidAt: string | null;
  submittedAt: string | null;
  shippedAt: string | null;
  /** A line the order page can show about a declined, failed, rejected or cancelled order. */
  note: string | null;
}

const FINAL: ReadonlySet<PrintOrderStatus> = new Set(["shipped", "rejected", "cancelled", "failed"]);
export const PRINT_MAX_ATTEMPTS = 3;
const notFound = () => new SocialError("not_found", "That order does not exist.", 404);

/* ------------------------------------------------------------------ */
/* Addresses and money                                                  */
/* ------------------------------------------------------------------ */

/** The printer needs a state or province for these countries. */
const NEEDS_STATE = new Set(["US", "CA", "AU", "MX", "BR", "IN"]);

export const PrintAddress = z.object({
  name: z.string().trim().min(2, "Add the name to ship to.").max(80),
  street1: z.string().trim().min(3, "Add the street address.").max(120),
  street2: z.string().trim().max(120).nullish(),
  city: z.string().trim().min(1, "Add the city.").max(80),
  stateCode: z.string().trim().toUpperCase().max(3).nullish(),
  postcode: z.string().trim().min(2, "Add the postcode.").max(20),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Pick the country."),
  phone: z.string().trim().regex(/^\+?[0-9 ().-]{6,24}$/, "Add a phone number the courier can call."),
});

export function parseShippingAddress(raw: unknown): ShippingAddress {
  const r = PrintAddress.safeParse(raw);
  if (!r.success) throw new SocialError("address", r.error.issues[0]?.message ?? "Check the shipping address.", 400);
  const a = r.data;
  if (NEEDS_STATE.has(a.countryCode) && !a.stateCode) throw new SocialError("address", "Add the state or province.", 400);
  if (a.countryCode === "US" && !/^\d{5}(-\d{4})?$/.test(a.postcode)) throw new SocialError("address", "Check the ZIP code.", 400);
  return { name: a.name, street1: a.street1, street2: a.street2 || null, city: a.city, stateCode: a.stateCode || null, postcode: a.postcode, countryCode: a.countryCode, phone: a.phone };
}

const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "UGX", "XAF", "XOF"]);
export const toMinor = (amount: number, currency: string): number => Math.max(0, Math.round(amount * (ZERO_DECIMAL.has(currency.toUpperCase()) ? 1 : 100)));

/* ------------------------------------------------------------------ */
/* Rows and views                                                       */
/* ------------------------------------------------------------------ */

interface OrderRow {
  id: string; post_id: string | null; user_id: string | null; status: PrintOrderStatus; quantity: number; shipping_level: ShippingLevel;
  pages: number; billed_pages: number; product: string; currency: string;
  unit_minor: string | number; shipping_minor: string | number; tax_minor: string | number; total_minor: string | number;
  captured_minor: string | number; refunded_minor: string | number;
  sample: boolean; mode: PrintMode; payment_provider: "mock" | "stripe" | null; payment_ref: string | null; payment_status: string | null;
  print_provider: "mock" | "lulu"; print_ref: string | null; print_status: string | null; tracking_url: string | null;
  ship_to: ShippingAddress | null; contact_email: string | null; interior_path: string | null; cover_path: string | null;
  attempts: number; last_error: string | null;
  paid_at: Date | null; claimed_at: Date | null; submitted_at: Date | null; shipped_at: Date | null; final_at: Date | null; created_at: Date;
}

function noteFor(r: OrderRow): string | null {
  switch (r.status) {
    case "quoted": return r.payment_status === "declined" ? "The payment did not go through. Try again or use another card." : null;
    case "failed": return "We could not send this book to the printer, so nothing was charged.";
    case "rejected": return Number(r.refunded_minor) > 0 ? "The printer could not print this book. Your payment was refunded." : "The printer could not print this book. A refund is on its way.";
    case "cancelled": return r.paid_at ? (Number(r.refunded_minor) > 0 ? "This order was cancelled and refunded." : "This order was cancelled. A refund is on its way.") : "This order was not paid for and has lapsed.";
    default: return null;
  }
}

function toView(r: OrderRow): PrintOrderView {
  return {
    id: r.id, postId: r.post_id, status: r.status, quantity: r.quantity, level: r.shipping_level, pages: r.pages, billedPages: r.billed_pages,
    currency: r.currency, unitMinor: Number(r.unit_minor), shippingMinor: Number(r.shipping_minor), taxMinor: Number(r.tax_minor), totalMinor: Number(r.total_minor),
    refundedMinor: Number(r.refunded_minor), sample: r.sample, mode: r.mode, printProvider: r.print_provider, printRef: r.print_ref, tracking: r.tracking_url,
    shipTo: r.ship_to ? { name: r.ship_to.name, city: r.ship_to.city, countryCode: r.ship_to.countryCode } : null,
    createdAt: r.created_at.toISOString(), paidAt: isoOrNull(r.paid_at), submittedAt: isoOrNull(r.submitted_at), shippedAt: isoOrNull(r.shipped_at),
    note: noteFor(r),
  };
}

/* ------------------------------------------------------------------ */
/* Ordering                                                             */
/* ------------------------------------------------------------------ */

/** The author's own post, published and visible: only a live post's book is printed (the printer reads it as a guest). */
async function orderablePost(db: Db, userId: string, postId: string) {
  if (!isUuid(userId) || !isUuid(postId)) throw new SocialError("not_found", "That post does not exist.", 404);
  const post = await postById(db, postId, userId);
  if (!post || !post.viewer.self) throw new SocialError("not_found", "That post does not exist.", 404);
  if (post.status !== "published" || Date.parse(post.visibleFrom) > Date.now()) throw new SocialError("not_published", "Publish this trip first: its book can be printed once the post is live.", 409);
  return post;
}

const RANK: Record<PrintMode, number> = { mock: 0, sandbox: 1, live: 2 };

/**
 * Prices the book for a full address and saves the order, unpaid. A live printer is never paired with a payment
 * that is not live (it would print real books for test money).
 */
export async function createPrintOrder(db: Db, args: {
  userId: string; postId: string; quantity: number; level: ShippingLevel; address: unknown; email: string;
  payment: { provider: "mock" | "stripe"; mode: PrintMode }; printer?: PrintProvider;
}): Promise<{ order: PrintOrderView; quote: PrintQuote }> {
  const post = await orderablePost(db, args.userId, args.postId);
  const address = parseShippingAddress(args.address);
  const email = z.email().max(200).safeParse(args.email?.trim());
  if (!email.success) throw new SocialError("email", "Add an email for shipping updates.", 400);
  if (!SHIPPING_LEVELS.includes(args.level)) throw new SocialError("shipping", "Pick a shipping speed.", 400);
  const printer = args.printer ?? printProvider();
  if (printer.mode === "live" && args.payment.mode !== "live") throw new SocialError("not_configured", "Printed books are not available yet.", 503);
  const [recent] = await db<{ n: number }[]>`select count(*)::int as n from print_orders where user_id = ${args.userId} and created_at > now() - interval '1 day'`;
  if ((recent?.n ?? 0) >= 20) throw new SocialError("rate_limited", "That is a lot of orders for one day. Try again tomorrow.", 429);

  const plan = planBook(post);
  const quote = await printer.quote({ pages: plan.interiorPages, quantity: args.quantity, level: args.level, address });
  const cur = quote.currency.toUpperCase();
  const mode: PrintMode = RANK[printer.mode] < RANK[args.payment.mode] ? printer.mode : args.payment.mode;
  const [row] = await db<OrderRow[]>`
    insert into print_orders (post_id, user_id, quantity, shipping_level, pages, billed_pages, product, currency, unit_minor, shipping_minor, tax_minor,
      total_minor, sample, mode, payment_provider, print_provider, ship_to, contact_email)
    values (${post.id}, ${args.userId}, ${quote.quantity}, ${quote.level}, ${quote.pages}, ${quote.billedPages}, ${quote.product}, ${cur},
      ${toMinor(quote.unit, cur)}, ${toMinor(quote.shipping, cur)}, ${toMinor(quote.tax, cur)}, ${toMinor(quote.total, cur)}, ${quote.sample}, ${mode},
      ${args.payment.provider}, ${printer.name}, ${jsonb(db, address)}, ${email.data})
    returning *`;
  return { order: toView(row!), quote };
}

export async function printOrderFor(db: Db, orderId: string, userId: string): Promise<PrintOrderView | null> {
  if (!isUuid(orderId) || !isUuid(userId)) return null;
  const rows = await db<OrderRow[]>`select * from print_orders where id = ${orderId} and user_id = ${userId}`;
  return rows[0] ? toView(rows[0]) : null;
}

/** The author's orders, newest first (for one post, or all of them). */
export async function listPrintOrders(db: Db, userId: string, o: { postId?: string | null; limit?: number } = {}): Promise<PrintOrderView[]> {
  if (!isUuid(userId)) return [];
  const post = o.postId && isUuid(o.postId) ? o.postId : null;
  if (o.postId && !post) return [];
  const rows = await db<OrderRow[]>`
    select * from print_orders where user_id = ${userId} ${post ? db`and post_id = ${post}` : db``}
      and not (status = 'quoted' and created_at < now() - interval '1 day')
    order by created_at desc limit ${Math.min(Math.max(o.limit ?? 20, 1), 50)}`;
  return rows.map(toView);
}

/* ------------------------------------------------------------------ */
/* Paying (the app calls the payment provider; these record it)         */
/* ------------------------------------------------------------------ */

export interface PrintPayment {
  id: string; status: PrintOrderStatus; totalMinor: number; currency: string; mode: PrintMode; paymentProvider: "mock" | "stripe" | null;
  paymentRef: string | null;
  /** For the card holder: the name the books ship to and the contact email (server only). */
  holderName: string | null; email: string | null;
}

export async function printOrderForPayment(db: Db, orderId: string, userId: string): Promise<PrintPayment | null> {
  if (!isUuid(orderId) || !isUuid(userId)) return null;
  const rows = await db<OrderRow[]>`select * from print_orders where id = ${orderId} and user_id = ${userId}`;
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id, status: r.status, totalMinor: Number(r.total_minor), currency: r.currency, mode: r.mode, paymentProvider: r.payment_provider,
    paymentRef: r.payment_ref, holderName: r.ship_to?.name ?? null, email: r.contact_email,
  };
}

/** Records the payment created for an unpaid order. Returns the ref the order keeps (the first one, if two raced). */
export async function recordPrintPayment(db: Db, orderId: string, p: { ref: string; status: string }): Promise<string | null> {
  const rows = await db<{ payment_ref: string | null }[]>`
    update print_orders set payment_ref = coalesce(payment_ref, ${p.ref}), payment_status = coalesce(payment_status, ${p.status.slice(0, 40)}), updated_at = now()
    where id = ${orderId} and status = 'quoted' returning payment_ref`;
  return rows[0]?.payment_ref ?? null;
}

/** The payment is authorized: the order is ready for the printer. */
export async function markPrintOrderPaid(db: Db, orderId: string, userId: string, p: { paymentStatus: string }): Promise<PrintOrderView> {
  const rows = await db<OrderRow[]>`
    update print_orders set status = 'paid', paid_at = now(), payment_status = ${p.paymentStatus.slice(0, 40)}, last_error = null, updated_at = now()
    where id = ${orderId} and user_id = ${userId} and status = 'quoted' returning *`;
  if (rows[0]) return toView(rows[0]);
  const now = await printOrderFor(db, orderId, userId);
  if (!now) throw notFound();
  return now;
}

export async function recordPrintDeclined(db: Db, orderId: string, p: { paymentStatus: string }): Promise<void> {
  await db`update print_orders set payment_status = 'declined', last_error = ${`payment: ${p.paymentStatus}`.slice(0, 120)}, updated_at = now()
    where id = ${orderId} and status = 'quoted'`;
}

/* ------------------------------------------------------------------ */
/* The worker's side                                                    */
/* ------------------------------------------------------------------ */

export interface PrintJob {
  id: string; postId: string | null; shareToken: string | null; title: string; pages: number; billedPages: number; quantity: number; level: ShippingLevel;
  address: ShippingAddress | null; email: string | null; printProvider: "mock" | "lulu"; paymentProvider: "mock" | "stripe" | null; paymentRef: string | null;
  mode: PrintMode; totalMinor: number; currency: string; attempts: number; interiorPath: string | null; coverPath: string | null;
  /** Set once the printer has the job: a retry then only captures the payment, and never sends the book twice. */
  printRef: string | null;
}

/**
 * Takes paid orders for rendering and sending (and ones whose worker vanished mid-way), so two workers never take
 * the same order.
 */
export async function claimPrintJobs(db: Db, o: { limit?: number; staleMinutes?: number } = {}): Promise<PrintJob[]> {
  const limit = Math.min(Math.max(o.limit ?? 2, 1), 10);
  const stale = Math.max(o.staleMinutes ?? 15, 1);
  const rows = await db<(OrderRow & { share_token: string | null; title: string | null })[]>`
    with picked as (
      select id from print_orders
      where status = 'paid' or (status = 'submitting' and claimed_at < now() - make_interval(mins => ${stale}))
      order by paid_at nulls first limit ${limit}
      for update skip locked
    ), claimed as (
      update print_orders o set status = 'submitting', claimed_at = now(), attempts = o.attempts + 1, updated_at = now()
      from picked where o.id = picked.id returning o.*
    )
    select c.*, t.share_token, t.title
    from claimed c left join posts p on p.id = c.post_id left join trips t on t.id = p.trip_id`;
  return rows.map((r) => ({
    id: r.id, postId: r.post_id, shareToken: r.share_token, title: r.title ?? "A trip", pages: r.pages, billedPages: r.billed_pages, quantity: r.quantity,
    level: r.shipping_level, address: r.ship_to, email: r.contact_email, printProvider: r.print_provider, paymentProvider: r.payment_provider,
    paymentRef: r.payment_ref, mode: r.mode, totalMinor: Number(r.total_minor), currency: r.currency, attempts: r.attempts,
    interiorPath: r.interior_path, coverPath: r.cover_path, printRef: r.print_ref,
  }));
}

/** What the print-mode book pages need for a claimed order (and nothing for any other order). */
export async function printOrderForRender(db: Db, orderId: string): Promise<{ postId: string; shareToken: string; billedPages: number } | null> {
  if (!isUuid(orderId)) return null;
  const rows = await db<{ post_id: string; share_token: string; billed_pages: number }[]>`
    select o.post_id, t.share_token, o.billed_pages from print_orders o join posts p on p.id = o.post_id join trips t on t.id = p.trip_id
    where o.id = ${orderId} and o.status in ('paid', 'submitting') and t.share_token is not null`;
  const r = rows[0];
  return r ? { postId: r.post_id, shareToken: r.share_token, billedPages: r.billed_pages } : null;
}

export async function recordPrintFiles(db: Db, orderId: string, f: { interiorPath: string; coverPath: string }): Promise<void> {
  await db`update print_orders set interior_path = ${f.interiorPath}, cover_path = ${f.coverPath}, updated_at = now() where id = ${orderId}`;
}

/** The printer has the job: recorded before anything else can fail, so the job is never sent twice. */
export async function recordPrintRef(db: Db, orderId: string, r: { printRef: string; printStatus: string }): Promise<void> {
  await db`update print_orders set print_ref = ${r.printRef}, print_status = ${r.printStatus.slice(0, 40)}, updated_at = now() where id = ${orderId} and print_ref is null`;
}

/** The printer took the job and the payment was captured. */
export async function recordPrintSubmitted(db: Db, orderId: string, s: { printRef: string; printStatus: string; capturedMinor: number; paymentStatus: string }): Promise<void> {
  await db`
    update print_orders set status = case when status = 'submitting' then 'submitted' else status end,
      submitted_at = coalesce(submitted_at, now()), print_ref = ${s.printRef}, print_status = coalesce(print_status, ${s.printStatus.slice(0, 40)}),
      captured_minor = ${s.capturedMinor}, payment_status = ${s.paymentStatus.slice(0, 40)}, last_error = null, updated_at = now()
    where id = ${orderId}`;
}

/**
 * A render or send that went wrong. Retried (back to paid) until the last attempt; then the order fails and the
 * caller releases the payment. `error` is our own words or an error code, never a URL or a response body.
 */
export async function recordPrintFailure(db: Db, orderId: string, f: { error: string; final: boolean; paymentStatus?: string }): Promise<void> {
  await db`
    update print_orders set status = ${f.final ? "failed" : "paid"}, last_error = ${f.error.slice(0, 200)},
      final_at = ${f.final ? db`now()` : db`final_at`}, payment_status = coalesce(${f.paymentStatus ?? null}, payment_status), updated_at = now()
    where id = ${orderId} and status = 'submitting'`;
}

const PROGRESS: Partial<Record<PrintOrderStatus, number>> = { submitting: 0, submitted: 1, in_production: 2, shipped: 3 };

/** "Your printed book has shipped": once, in the author's inbox, linking to the book page where the order and its tracking live. */
async function notifyShipped(tx: Tx, r: OrderRow): Promise<void> {
  if (!r.user_id) return;
  const [post] = r.post_id
    ? await tx<{ title: string | null; share_token: string | null }[]>`
        select coalesce(p.summary->>'title', t.title) as title, t.share_token from posts p join trips t on t.id = p.trip_id where p.id = ${r.post_id}`
    : [];
  const title = post?.title?.trim() || "your trip";
  const copies = r.quantity === 1 ? "Your printed book" : `Your ${r.quantity} printed books`;
  await notify(tx as unknown as Db, {
    userId: r.user_id, kind: "booking", tripId: null,
    data: { text: `${copies} of “${title.length > 80 ? `${title.slice(0, 79)}…` : title}” ${r.quantity === 1 ? "has" : "have"} shipped.`, href: post?.share_token ? `/share/${post.share_token}/book` : null, order: r.id, event: "print_shipped" },
  });
}

/**
 * A status from the printer (a webhook, a poll, or the dev simulator for the mock printer). Never moves an order
 * backwards, and a final order only takes new tracking. The author is told once, when the order first becomes
 * shipped. Null when no order matches.
 */
export async function applyPrintStatus(db: Db, e: PrintStatusEvent): Promise<{ orderId: string; status: PrintOrderStatus; changed: boolean } | null> {
  return db.begin(async (tx) => {
    let rows = await tx<OrderRow[]>`select * from print_orders where print_provider = ${e.provider} and print_ref = ${e.printRef} for update`;
    // The job exists at the printer but we never recorded its id (the worker stopped mid-way): match our own id.
    if (!rows[0] && e.externalId && isUuid(e.externalId)) {
      rows = await tx<OrderRow[]>`select * from print_orders where id = ${e.externalId} and print_provider = ${e.provider} and print_ref is null for update`;
    }
    const r = rows[0];
    if (!r) return null;
    const target: PrintOrderStatus | null =
      e.status === "created" || e.status === "awaiting_payment" ? "submitted"
      : e.status === "in_production" ? "in_production"
      : e.status === "shipped" ? "shipped"
      : e.status === "rejected" ? "rejected"
      : e.status === "cancelled" ? "cancelled"
      : null;
    let next: PrintOrderStatus = r.status;
    if (target && !FINAL.has(r.status)) {
      if (target === "rejected" || target === "cancelled") next = target;
      else if ((PROGRESS[target] ?? -1) > (PROGRESS[r.status] ?? -1)) next = target;
    }
    const changed = next !== r.status;
    await tx`
      update print_orders set status = ${next}, print_ref = coalesce(print_ref, ${e.printRef}), print_status = ${e.statusName.slice(0, 40)},
        tracking_url = coalesce(${e.tracking}, tracking_url),
        submitted_at = case when ${next} in ('submitted', 'in_production', 'shipped') then coalesce(submitted_at, now()) else submitted_at end,
        shipped_at = case when ${next} = 'shipped' then coalesce(shipped_at, now()) else shipped_at end,
        final_at = case when ${next} in ('shipped', 'rejected', 'cancelled') then coalesce(final_at, now()) else final_at end,
        updated_at = now()
      where id = ${r.id}`;
    if (changed && next === "shipped") await notifyShipped(tx, r);
    return { orderId: r.id, status: next, changed };
  });
}

/**
 * Orders the printer has taken that have been quiet for a while (default 30 minutes), so the worker can ask the
 * printer where they are: the fallback for a webhook that never arrived. Each one returned is marked as looked at,
 * so it is asked about at most once per `quietMinutes`.
 */
export async function printOrdersToPoll(db: Db, o: { limit?: number; quietMinutes?: number } = {}): Promise<{ id: string; printProvider: "mock" | "lulu"; printRef: string }[]> {
  const limit = Math.min(Math.max(o.limit ?? 5, 1), 20);
  const quiet = Math.max(o.quietMinutes ?? 30, 1);
  const rows = await db<{ id: string; print_provider: "mock" | "lulu"; print_ref: string }[]>`
    update print_orders set updated_at = now()
    where id in (
      select id from print_orders
      where status in ('submitted', 'in_production') and print_ref is not null and updated_at < now() - make_interval(mins => ${quiet})
      order by updated_at limit ${limit} for update skip locked
    )
    returning id, print_provider, print_ref`;
  return rows.map((r) => ({ id: r.id, printProvider: r.print_provider, printRef: r.print_ref }));
}

/** Orders the printer turned down or cancelled after the payment was captured: the worker refunds them. */
export async function printRefundsDue(db: Db, limit = 5): Promise<{ id: string; paymentProvider: "mock" | "stripe"; paymentRef: string; amountMinor: number }[]> {
  const rows = await db<{ id: string; payment_provider: "mock" | "stripe"; payment_ref: string; due: string }[]>`
    select id, payment_provider, payment_ref, (captured_minor - refunded_minor)::text as due from print_orders
    where status in ('rejected', 'cancelled') and captured_minor > refunded_minor and payment_ref is not null and payment_provider is not null
    order by final_at nulls first limit ${limit}`;
  return rows.map((r) => ({ id: r.id, paymentProvider: r.payment_provider, paymentRef: r.payment_ref, amountMinor: Number(r.due) }));
}

/** Orders rejected or cancelled before capture: their authorization is released. */
export async function printReleasesDue(db: Db, limit = 5): Promise<{ id: string; paymentProvider: "mock" | "stripe"; paymentRef: string }[]> {
  const rows = await db<{ id: string; payment_provider: "mock" | "stripe"; payment_ref: string }[]>`
    select id, payment_provider, payment_ref from print_orders
    where status in ('rejected', 'cancelled', 'failed') and paid_at is not null and captured_minor = 0 and payment_ref is not null
      and payment_provider is not null and coalesce(payment_status, '') <> 'released'
    order by final_at nulls first limit ${limit}`;
  return rows.map((r) => ({ id: r.id, paymentProvider: r.payment_provider, paymentRef: r.payment_ref }));
}

export async function recordPrintRefund(db: Db, orderId: string, refundedMinor: number): Promise<void> {
  await db`update print_orders set refunded_minor = refunded_minor + ${Math.max(0, Math.round(refundedMinor))}, payment_status = 'refunded', updated_at = now() where id = ${orderId}`;
}

export async function recordPrintReleased(db: Db, orderId: string): Promise<void> {
  await db`update print_orders set payment_status = 'released', updated_at = now() where id = ${orderId}`;
}

/**
 * Personal data housekeeping. Unpaid orders lapse after `abandonDays` (default 7) and lose their address at once.
 * Final orders keep the address `keepDays` (default 90) after they are final (Lulu reports shipping, not delivery),
 * then lose it and their print files. An order whose account is gone loses its address now.
 * Returns the print files to delete from storage.
 */
export async function sweepPrintOrders(db: Db, o: { now?: Date; keepDays?: number; abandonDays?: number } = {}): Promise<{ lapsed: number; cleared: number; files: string[] }> {
  const now = o.now ?? new Date();
  const keep = new Date(now.getTime() - (o.keepDays ?? 90) * 86_400_000);
  const abandon = new Date(now.getTime() - (o.abandonDays ?? 7) * 86_400_000);
  const lapsed = await db`
    update print_orders set status = 'cancelled', final_at = ${now}, ship_to = null, contact_email = null, address_cleared_at = ${now}, updated_at = ${now}
    where status = 'quoted' and created_at < ${abandon} returning id`;
  const cleared = await db<{ interior_path: string | null; cover_path: string | null; old: boolean }[]>`
    with gone as (
      select id, interior_path, cover_path, (final_at is not null and final_at < ${keep}) as old from print_orders
      where (ship_to is not null or contact_email is not null or interior_path is not null)
        and ((final_at is not null and final_at < ${keep}) or (user_id is null and ship_to is not null))
      for update
    )
    update print_orders o set ship_to = null, contact_email = null, address_cleared_at = coalesce(o.address_cleared_at, ${now}),
      interior_path = case when gone.old then null else o.interior_path end, cover_path = case when gone.old then null else o.cover_path end, updated_at = ${now}
    from gone where o.id = gone.id
    returning gone.interior_path, gone.cover_path, gone.old`;
  const files = cleared.flatMap((r) => (r.old ? [r.interior_path, r.cover_path].filter((p): p is string => Boolean(p)) : []));
  return { lapsed: lapsed.length, cleared: cleared.length, files };
}
