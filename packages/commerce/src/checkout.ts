import type { CheckoutRequest, Holder, OrderItemKind, OrderItemStatus, OrderItemView, OrderStatus, OrderView, ProviderMode } from "@trip/protocol";
import { recordCommission, setCommissionStatus } from "./commissions";
import { COMMISSION_BPS, flightsInCheckout, KOOLEE, modeFor, type Env } from "./config";
import { CommerceError, iso, isUuid, jsonb, num, numOrNull, type Db, type Sql } from "./db";
import { kooleeOffer } from "./koolee";
import { commissionOf, convertMinor, formatMoney, matchCredit, MATCH_CAP_USD_MINOR, normCurrency } from "./money";
import { notify } from "./notify";
import { applyLock, settleLock } from "./pricelock";
import { bookedRefs, partyOf, planItems, roomsOf, type FlightDetails, type PlanDossier, type PlanItem, type StayDetails } from "./plan";
import { flightProvider, leastReal, paymentProvider, ProviderError, stayProvider, type BookableItem, type BookingProvider, type Fetch, type Hold, type MockBehavior, type PaymentProvider, type ProviderOptions, type Quote } from "./providers";
import { authorPriceFor, latestSnapshot, sourceOf, type FxLookup, type Snapshot } from "./snapshots";
import { recordSplit, resplit } from "./split";
import { appendEntry, creditText } from "./wallet";

/*
 * One checkout: quote -> hold -> pay -> confirm each item -> capture what was confirmed (the rest is released or
 * refunded) -> write the bookings onto the trip through the engine's public API -> commissions, creator share and
 * match credit. Stays (LiteAPI), flights (Duffel, Phase 4) and the Koolee add-on (finished on Koolee's page).
 * A Price Lock on the trip takes price rises (within its cover) and its fee off the charge; a group trip gets its
 * cost split recorded. Cancelling takes the bookings back off the trip through the engine, the way they were added.
 */

export interface CheckoutDeps {
  db: Db;
  env?: Env;
  /** Tests only: a fake fetch for the sandbox adapters. */
  fetch?: Fetch;
  /** Mock mode's behaviour; default from the environment (MOCK_BOOKING_FAIL ...). */
  mock?: MockBehavior;
  /** Exchange rates for the match-credit cap and an author's price in another currency. */
  fx?: FxLookup | null;
  /**
   * Writes a confirmed booking onto the trip. The web passes the engine's `dispatch` with a `booking_mark` action, so
   * the trip's bookings, its booked status and the monitor follow without commerce touching engine tables.
   */
  attachBooking?: (a: { tripId: string; userId: string; slotId: string; itemId: string | null; code: string; provider: string }) => Promise<{ ok: boolean; error?: string }>;
  /**
   * Takes a booking written by `attachBooking` back off the trip when its item is cancelled. The web finds the trip's
   * booking with this slot, item and confirmation code and dispatches the engine's `booking_remove`. A booking that is
   * no longer there (the traveler removed or replaced it) counts as done.
   */
  detachBooking?: (a: { tripId: string; userId: string; slotId: string; itemId: string | null; code: string }) => Promise<{ ok: boolean; error?: string }>;
  now?: () => Date;
}

const opts = (d: CheckoutDeps): ProviderOptions => ({ env: d.env, fetch: d.fetch, mock: d.mock });
const providerFor = (d: CheckoutDeps, kind: "stay" | "flight"): BookingProvider => (kind === "stay" ? stayProvider(opts(d)) : flightProvider(opts(d)));
const providerMode = (d: CheckoutDeps, kind: "stay" | "flight"): ProviderMode => modeFor(kind === "stay" ? "liteapi" : "duffel", d.env);

/* ------------------------------------------------------------------ */
/* Rows and the view                                                    */
/* ------------------------------------------------------------------ */

interface OrderRow {
  id: string; trip_id: string | null; user_id: string | null; status: OrderStatus; mode: ProviderMode; currency: string;
  charge_minor: string; captured_minor: string; refunded_minor: string; payment_provider: "mock" | "stripe" | null; payment_ref: string | null; payment_status: string | null;
  source_trip_id: string | null; credit_user_id: string | null; error: string | null; created_at: Date; updated_at: Date;
  fee_credit_minor: string; price_lock_id: string | null;
}
interface ItemRow {
  id: string; order_id: string; kind: OrderItemKind; provider: string; item_ref: string; slot_id: string | null; activity_id: string | null; label: string; detail: string | null;
  status: OrderItemStatus; quoted_minor: string; amount_minor: string; currency: string; quote_ref: string | null; hold_ref: string | null; hold_expires_at: Date | null;
  booking_ref: string | null; confirmation_code: string | null; snapshot_minor: string | null; match_credit_minor: string; commission_minor: string; attached: boolean;
  details: ItemData; error: string | null; lock_credit_minor: string;
}
/** What an item keeps between steps. */
interface ItemData {
  plan?: StayDetails | FlightDetails;
  planned?: number;
  quote?: { ref: string; data: Record<string, unknown>; expiresAt: string | null };
  hold?: { data: Record<string, unknown> };
  mode?: ProviderMode;
  /** Projected match credit (kept until the item is confirmed). */
  projectedMatch?: number;
  href?: string | null;
  bags?: number;
}

async function loadOrder(db: Sql, orderId: string, userId: string): Promise<{ order: OrderRow; items: ItemRow[] }> {
  if (!isUuid(orderId)) throw new CommerceError("not_found", "Order not found.", 404);
  const [order] = await db<OrderRow[]>`select * from orders where id = ${orderId}`;
  if (!order || order.user_id !== userId) throw new CommerceError("not_found", "Order not found.", 404);
  const items = await db<ItemRow[]>`select * from order_items where order_id = ${orderId} order by created_at, item_ref`;
  return { order, items };
}

const m = (minor: number, currency: string) => ({ minor, currency });

function itemView(r: ItemRow): OrderItemView {
  const amount = num(r.amount_minor);
  const quoted = num(r.quoted_minor);
  const match = r.status === "confirmed" ? num(r.match_credit_minor) : r.details.projectedMatch ?? 0;
  return {
    id: r.id, kind: r.kind, itemRef: r.item_ref, label: r.label, detail: r.detail, provider: r.provider, status: r.status,
    price: m(amount, r.currency), quoted: m(quoted, r.currency), priceChanged: amount !== quoted,
    holdExpiresAt: r.hold_expires_at ? iso(r.hold_expires_at) : null, confirmationCode: r.confirmation_code,
    authorPrice: r.snapshot_minor == null ? null : m(num(r.snapshot_minor), r.currency),
    matchCredit: match > 0 ? m(match, r.currency) : null,
    payOn: r.kind === "koolee" ? "partner" : "checkout", partnerHref: r.kind === "koolee" ? r.details.href ?? null : null,
    attached: r.attached, error: r.error,
    lockCredit: num(r.lock_credit_minor) > 0 ? m(num(r.lock_credit_minor), r.currency) : null,
  };
}

const CHARGED: ReadonlySet<OrderItemStatus> = new Set<OrderItemStatus>(["held", "confirmed"]);

export function orderView(order: OrderRow, items: ItemRow[], clientSecret: string | null = null): OrderView {
  const c = order.currency;
  const sum = (rows: ItemRow[], f: (r: ItemRow) => number): number => rows.filter((r) => r.currency === c).reduce((a, r) => a + f(r), 0);
  const priced = items.filter((r) => r.status !== "unavailable");
  const partner = priced.filter((r) => r.kind === "koolee");
  const credit = (r: ItemRow): number => num(r.lock_credit_minor);
  const lockCredit = sum(items.filter((r) => r.status === "quoted" || r.status === "held" || r.status === "confirmed"), credit);
  const feeCredit = num(order.fee_credit_minor);
  return {
    id: order.id, tripId: order.trip_id, status: order.status, mode: order.mode, demo: order.mode !== "live", currency: c,
    items: items.map(itemView),
    totals: {
      items: m(sum(priced, (r) => num(r.amount_minor)), c),
      charge: m(order.status === "quoted" ? Math.max(0, sum(priced.filter((r) => r.kind !== "koolee" && r.status === "quoted"), (r) => num(r.amount_minor) - credit(r)) - feeCredit) : num(order.charge_minor), c),
      captured: m(num(order.captured_minor), c),
      refunded: m(num(order.refunded_minor), c),
      matchCredit: m(sum(items, (r) => (r.status === "confirmed" ? num(r.match_credit_minor) : r.status === "quoted" || r.status === "held" ? r.details.projectedMatch ?? 0 : 0)), c),
      partner: m(sum(partner, (r) => num(r.amount_minor)), c),
      lockCredit: m(lockCredit, c),
      feeCredit: m(feeCredit, c),
    },
    payment: order.payment_provider ? { provider: order.payment_provider, status: order.payment_status ?? "unknown", clientSecret } : null,
    creditsUserId: order.credit_user_id, error: order.error,
    createdAt: iso(order.created_at), updatedAt: iso(order.updated_at),
    priceLockId: order.price_lock_id ?? null,
  };
}

async function event(db: Sql, orderId: string, type: string, data: Record<string, unknown> = {}, itemId: string | null = null): Promise<void> {
  await db`insert into order_events (order_id, item_id, type, data) values (${orderId}, ${itemId}, ${type}, ${jsonb(db, data)})`;
}

export async function getOrder(db: Db, a: { orderId: string; userId: string }): Promise<OrderView> {
  const { order, items } = await loadOrder(db, a.orderId, a.userId);
  return orderView(order, items);
}

/** The traveler's orders for one trip, newest first. */
export async function tripOrders(db: Db, a: { tripId: string; userId: string }): Promise<OrderView[]> {
  if (!isUuid(a.tripId)) return [];
  const orders = await db<OrderRow[]>`select * from orders where trip_id = ${a.tripId} and user_id = ${a.userId} order by created_at desc limit 20`;
  if (orders.length === 0) return [];
  const items = await db<ItemRow[]>`select * from order_items where order_id in ${db(orders.map((o) => o.id))} order by created_at, item_ref`;
  return orders.map((o) => orderView(o, items.filter((i) => i.order_id === o.id)));
}

/* ------------------------------------------------------------------ */
/* Quote                                                                */
/* ------------------------------------------------------------------ */

const fmtShort = (date: string): string => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function detailOf(p: PlanItem, d: PlanDossier): string | null {
  if (p.details.kind === "stay") {
    const s = p.details;
    const when = s.checkIn && s.checkOut ? `${fmtShort(s.checkIn)} to ${fmtShort(s.checkOut)}` : null;
    const rooms = roomsOf(d);
    return [s.baseName, when, `${rooms} room${rooms === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
  }
  if (p.details.kind === "flight") {
    const f = p.details;
    return [`${f.from} to ${f.to}`, f.departLocal ? fmtShort(f.departLocal.slice(0, 10)) : null, f.returnLocal ? `back ${fmtShort(f.returnLocal.slice(0, 10))}` : null].filter(Boolean).join(" · ");
  }
  return null;
}

/** The match-credit cap ($25) in the order's currency, or 0 when there is no rate (no credit rather than a guess). */
async function capIn(currency: string, fx: FxLookup | null | undefined): Promise<number> {
  if (currency === "USD") return MATCH_CAP_USD_MINOR;
  const rate = fx ? await fx("USD", currency).catch(() => null) : null;
  return rate && rate > 0 ? convertMinor(MATCH_CAP_USD_MINOR, "USD", currency, rate) : 0;
}

/** The author's price for an item of a copy, scaled to this party and converted to `currency`; null when unknown. */
async function authorMinorFor(snap: Snapshot | null, p: PlanItem, party: number, currency: string, fx: FxLookup | null | undefined): Promise<number | null> {
  const s = snap?.items.find((i) => i.itemRef === p.itemRef);
  if (!snap || !s) return null;
  const scaled = authorPriceFor(s, snap, { party, nights: p.nights ?? s.nights });
  if (scaled == null) return null;
  if (s.currency === currency) return scaled;
  const rate = fx ? await fx(s.currency, currency).catch(() => null) : null;
  return rate && rate > 0 ? convertMinor(scaled, s.currency, currency, rate) : null;
}

const LOCKED_FOR_BOOKING = new Set(["ready", "booked"]);

/**
 * Quotes every unbooked stay of a locked trip (and its flights once flights are switched on), plus Koolee when asked.
 * `dossier` is the owner's dossier from the engine. Returns the new order.
 */
export async function createQuote(deps: CheckoutDeps, a: { tripId: string; userId: string; dossier: PlanDossier; request?: CheckoutRequest }): Promise<OrderView> {
  const { db } = deps;
  const req = a.request ?? {};
  if (!isUuid(a.tripId)) throw new CommerceError("not_found", "Trip not found.", 404);
  if (!a.dossier.lockedAt || (a.dossier.status && !LOCKED_FOR_BOOKING.has(a.dossier.status))) {
    throw new CommerceError("not_bookable", a.dossier.lockedAt ? "This trip is already under way." : "Lock the trip before booking it.", 409);
  }
  if (req.idempotencyKey) {
    const [prior] = await db<{ id: string }[]>`select id from orders where idem_key = ${`${a.userId}:${req.idempotencyKey}`} and user_id = ${a.userId}`;
    if (prior) return getOrder(db, { orderId: prior.id, userId: a.userId });
  }

  const currency = normCurrency(a.dossier.budget.currency);
  const withFlights = flightsInCheckout(deps.env);
  const booked = bookedRefs(a.dossier);
  const all = planItems(a.dossier).filter((p) => p.currency === currency);
  const wanted = req.items ? new Set(req.items) : null;
  for (const ref of wanted ?? []) {
    const p = all.find((x) => x.itemRef === ref);
    if (!p) throw new CommerceError("unknown_item", `"${ref}" is not something in this plan that can be booked here.`);
    if (p.kind === "activity") throw new CommerceError("not_in_checkout", "Activities are booked through the partner links on the day plan.");
    if (p.kind === "flight" && !withFlights) throw new CommerceError("not_in_checkout", "Flights are booked with the airline for now: upload the confirmation to the trip.");
    if (booked.has(ref)) throw new CommerceError("already_booked", `${p.label} is already booked.`, 409);
  }
  const chosen = all.filter((p) => (p.kind === "stay" || (p.kind === "flight" && withFlights)) && !booked.has(p.itemRef) && (!wanted || wanted.has(p.itemRef)));
  if (chosen.length === 0 && !req.koolee) throw new CommerceError("nothing_to_book", "Everything in this plan that can be booked here is booked already.", 409);

  const kinds = [...new Set(chosen.map((p) => p.kind as "stay" | "flight"))];
  const mode = leastReal([modeFor("stripe", deps.env), ...kinds.map((k) => providerMode(deps, k)), ...(kinds.length === 0 ? [modeFor("liteapi", deps.env)] : [])]);
  const party = { adults: a.dossier.brief.travelers.adults, children: a.dossier.brief.travelers.children, rooms: roomsOf(a.dossier) };
  const people = partyOf(a.dossier);

  // A copy: the author's prices, for the match credit, and the author credited for what is booked.
  const fork = await sourceOf(db, a.tripId);
  const snap = fork?.sourceTripId ? await latestSnapshot(db, fork.sourceTripId) : null;
  const creditUserId = fork && fork.authorId !== a.userId ? fork.authorId : null;
  const cap = snap ? await capIn(currency, deps.fx) : 0;

  interface Draft { p: PlanItem | null; kind: OrderItemKind; provider: string; status: OrderItemStatus; amount: number; currency: string; quote: Quote | null; error: string | null; author: number | null; commission: number; match: number; detail: string | null; label: string; itemRef: string; slotId: string | null; activityId: string | null; data: ItemData }
  const drafts: Draft[] = [];
  for (const p of chosen) {
    const kind = p.kind as "stay" | "flight";
    const provider = providerFor(deps, kind);
    const item: BookableItem = { itemRef: p.itemRef, kind, label: p.label, plannedMinor: p.amountMinor, currency, details: p.details as StayDetails | FlightDetails };
    let quote: Quote | null = null;
    let error: string | null = null;
    try {
      quote = await provider.quote(item, party);
      if (quote.currency !== currency) { error = `Priced in ${quote.currency}, not ${currency}.`; quote = null; }
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      error = err.message;
    }
    const amount = quote?.amountMinor ?? p.amountMinor;
    const author = await authorMinorFor(snap, p, people, currency, deps.fx);
    const commission = commissionOf(amount, COMMISSION_BPS[kind]);
    const match = matchCredit({ paidMinor: amount, authorMinor: author, commissionMinor: commission, capMinor: cap });
    drafts.push({
      p, kind, provider: provider.name, status: quote ? "quoted" : "unavailable", amount, currency, quote, error, author, commission, match,
      detail: detailOf(p, a.dossier), label: p.label, itemRef: p.itemRef, slotId: p.slotId, activityId: p.activityId,
      data: { plan: p.details as StayDetails | FlightDetails, planned: p.amountMinor, mode: provider.mode, projectedMatch: match, ...(quote ? { quote: { ref: quote.quoteRef, data: quote.data, expiresAt: quote.expiresAt } } : {}) },
    });
  }

  if (req.koolee) {
    const offer = await kooleeOffer(db, { trip: { id: a.tripId, ownerId: a.userId }, dossier: a.dossier, viewerId: a.userId, bags: req.koolee.bags, env: deps.env });
    const total = offer.price?.total.minor ?? 0;
    drafts.push({
      p: null, kind: "koolee", provider: "koolee", status: offer.eligible ? "quoted" : "unavailable", amount: total, currency: KOOLEE.currency, quote: null,
      error: offer.eligible ? null : offer.reason, author: null, commission: 0, match: 0,
      detail: offer.eligible ? `${offer.airport} · ${offer.bags} bag${offer.bags === 1 ? "" : "s"} · pickup ${offer.pickupDate ? fmtShort(offer.pickupDate) : "the day you fly"}` : null,
      label: "Door to gate by Koolee", itemRef: "koolee", slotId: null, activityId: null, data: { href: offer.href, bags: offer.bags },
    });
  }

  const orderId = await db.begin(async (tx) => {
    const [o] = await tx<{ id: string }[]>`
      insert into orders (trip_id, user_id, status, mode, currency, payment_provider, source_trip_id, credit_user_id, idem_key)
      values (${a.tripId}, ${a.userId}, 'quoted', ${mode}, ${currency}, ${null}, ${fork?.sourceTripId ?? null}, ${creditUserId}, ${req.idempotencyKey ? `${a.userId}:${req.idempotencyKey}` : null})
      returning id`;
    const id = o!.id;
    const lines: { id: string; itemRef: string; amountMinor: number }[] = [];
    for (const d of drafts) {
      const [row] = await tx<{ id: string }[]>`
        insert into order_items (order_id, kind, provider, item_ref, slot_id, activity_id, label, detail, status, quoted_minor, amount_minor, currency, quote_ref, snapshot_minor, commission_minor, details, error)
        values (${id}, ${d.kind}, ${d.provider}, ${d.itemRef}, ${d.slotId}, ${d.activityId}, ${d.label.slice(0, 200)}, ${d.detail}, ${d.status}, ${d.amount}, ${d.amount}, ${d.currency},
                ${d.quote?.quoteRef ?? null}, ${d.author}, ${d.commission}, ${jsonb(tx, d.data)}, ${d.error})
        returning id`;
      if (row && d.kind !== "koolee" && d.status === "quoted" && d.currency === currency) lines.push({ id: row.id, itemRef: d.itemRef, amountMinor: d.amount });
    }
    // A Price Lock on the trip: what it would take off, shown on the quote (claimed for real when the prices are held).
    await applyLock(tx, { orderId: id, tripId: a.tripId, userId: a.userId, currency, lines, now: (deps.now ?? (() => new Date()))(), claim: false });
    await event(tx, id, "quoted", { items: drafts.length, unavailable: drafts.filter((d) => d.status === "unavailable").length, mode });
    return id;
  });
  return getOrder(db, { orderId, userId: a.userId });
}

/* ------------------------------------------------------------------ */
/* Hold                                                                 */
/* ------------------------------------------------------------------ */

const bookable = (r: ItemRow, currency: string): BookableItem => ({
  itemRef: r.item_ref, kind: r.kind as "stay" | "flight", label: r.label, plannedMinor: r.details.planned ?? num(r.quoted_minor), currency, details: r.details.plan as StayDetails | FlightDetails,
});
const quoteOf = (r: ItemRow): Quote => ({ itemRef: r.item_ref, quoteRef: r.quote_ref ?? r.details.quote?.ref ?? "", amountMinor: num(r.quoted_minor), currency: r.currency, expiresAt: r.details.quote?.expiresAt ?? null, data: r.details.quote?.data ?? {} });
const holdOf = (r: ItemRow): Hold | null => (r.status === "held" ? { holdRef: r.hold_ref, amountMinor: num(r.amount_minor), currency: r.currency, expiresAt: r.hold_expires_at ? iso(r.hold_expires_at) : null, data: r.details.hold?.data ?? {} } : null);

/**
 * Holds every quoted item (or re-holds an order whose holds ran out) and creates the payment for the held total.
 * Calling it again on a held order with live holds returns the same payment (and, with Stripe, its client secret).
 */
export async function holdOrder(deps: CheckoutDeps, a: { orderId: string; userId: string }): Promise<OrderView> {
  const { db } = deps;
  const { order, items } = await loadOrder(db, a.orderId, a.userId);
  if (order.status === "expired") throw new CommerceError("expired", "This checkout ran out. Start it again from the trip.", 409);
  if (order.status !== "quoted" && order.status !== "held") throw new CommerceError("bad_state", "This order can no longer be changed.", 409);
  const now = (deps.now ?? (() => new Date()))();
  // The payment provider first: a missing or refused key stops here, before anything is held.
  const payments = paymentProvider(opts(deps));
  const fork = order.source_trip_id != null;
  const cap = fork ? await capIn(order.currency, deps.fx) : 0;

  for (const r of items) {
    if (r.kind === "koolee" || (r.status !== "quoted" && r.status !== "held")) continue;
    const live = r.status === "held" && (!r.hold_expires_at || r.hold_expires_at.getTime() > now.getTime());
    if (live) continue;
    const provider = providerFor(deps, r.kind as "stay" | "flight");
    try {
      const quote = quoteOf(r);
      const hold = provider.hold ? await provider.hold(quote, bookable(r, order.currency)) : { holdRef: null, amountMinor: quote.amountMinor, currency: quote.currency, expiresAt: quote.expiresAt, data: {} };
      if (hold.currency !== order.currency) throw new ProviderError("failed", `Priced in ${hold.currency}, not ${order.currency}.`);
      const commission = commissionOf(hold.amountMinor, COMMISSION_BPS[r.kind as "stay" | "flight"]);
      const match = matchCredit({ paidMinor: hold.amountMinor, authorMinor: numOrNull(r.snapshot_minor), commissionMinor: commission, capMinor: cap });
      await db`
        update order_items set status = 'held', amount_minor = ${hold.amountMinor}, hold_ref = ${hold.holdRef}, hold_expires_at = ${hold.expiresAt}, commission_minor = ${commission},
          details = details || ${jsonb(db, { hold: { data: hold.data }, projectedMatch: match })}, error = null, updated_at = now()
        where id = ${r.id}`;
      await event(db, order.id, "held", { amount: hold.amountMinor, changed: hold.amountMinor !== num(r.amount_minor) }, r.id);
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      await db`update order_items set status = 'unavailable', error = ${err.message}, updated_at = now() where id = ${r.id}`;
      await event(db, order.id, "hold_failed", { code: err.code }, r.id);
    }
  }

  // A Price Lock: claimed for this order now, its credits taken off the held lines, its fee off the total.
  const heldNow = (await loadOrder(db, a.orderId, a.userId)).items.filter((r) => r.kind !== "koolee" && r.status === "held");
  const applied = await db.begin((tx) => applyLock(tx, {
    orderId: order.id, tripId: order.trip_id, userId: a.userId, currency: order.currency, now, claim: heldNow.length > 0,
    lines: heldNow.map((r) => ({ id: r.id, itemRef: r.item_ref, amountMinor: num(r.amount_minor) })),
  }));
  if (applied && fork) {
    for (const r of heldNow) {
      const lockCredit = applied.credits.get(r.item_ref) ?? 0;
      if (lockCredit <= 0) continue;
      const match = matchCredit({ paidMinor: num(r.amount_minor) - lockCredit, authorMinor: numOrNull(r.snapshot_minor), commissionMinor: num(r.commission_minor), capMinor: cap });
      await db`update order_items set details = details || ${jsonb(db, { projectedMatch: match })} where id = ${r.id}`;
    }
  }
  const fresh = (await loadOrder(db, a.orderId, a.userId)).items;
  const lines = fresh.filter((r) => r.kind !== "koolee" && r.status === "held").reduce((s, r) => s + num(r.amount_minor) - num(r.lock_credit_minor), 0);
  const charge = lines > 0 ? Math.max(0, lines - (applied?.feeCreditMinor ?? 0)) : 0;
  if (charge === 0) {
    const nothing = fresh.every((r) => r.status === "unavailable" || r.kind === "koolee");
    await db`update orders set status = ${nothing ? "failed" : order.status}, error = ${nothing ? "Nothing in this order could be held." : null}, updated_at = now() where id = ${order.id}`;
    const again = await loadOrder(db, a.orderId, a.userId);
    return orderView(again.order, again.items);
  }

  // One payment for the held total. A new total (a price moved) gets a new one; the old authorization is released.
  let ref = order.payment_ref;
  let clientSecret: string | null = null;
  let status = order.payment_status ?? "unknown";
  if (!ref || num(order.charge_minor) !== charge || order.payment_provider !== payments.name) {
    if (ref && order.payment_provider === payments.name) await payments.release({ ref }).catch(() => {});
    const pi = await payments.create({ orderId: order.id, amountMinor: charge, currency: order.currency });
    ref = pi.ref;
    clientSecret = pi.clientSecret;
    status = pi.status;
    await event(db, order.id, "payment_created", { provider: payments.name, amount: charge });
  } else if (payments.name === "stripe") {
    // Same total: the same PaymentIntent comes back (idempotent create), with its client secret.
    const pi = await payments.create({ orderId: order.id, amountMinor: charge, currency: order.currency });
    clientSecret = pi.clientSecret;
    status = pi.status;
  }
  await db`
    update orders set status = 'held', charge_minor = ${charge}, payment_provider = ${payments.name}, payment_ref = ${ref}, payment_status = ${status}, error = null, updated_at = now()
    where id = ${order.id}`;
  const done = await loadOrder(db, a.orderId, a.userId);
  return orderView(done.order, done.items, clientSecret);
}

/* ------------------------------------------------------------------ */
/* Pay and confirm                                                      */
/* ------------------------------------------------------------------ */

/**
 * Takes the payment (instant in mock; the Stripe PaymentIntent the browser confirmed in sandbox), books each held item,
 * captures only what was confirmed (the rest is released, so failed items are never charged), writes the bookings onto
 * the trip, and records commissions and match credit. Some items failing makes the order "partial", all of them "failed".
 */
export async function payOrder(deps: CheckoutDeps, a: { orderId: string; userId: string; holder: Holder; testCard?: boolean }): Promise<OrderView> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const { order, items } = await loadOrder(db, a.orderId, a.userId);
  if (order.status !== "held") throw new CommerceError("bad_state", order.status === "quoted" ? "Hold the prices first." : "This order has already been paid or closed.", 409);
  const payments = paymentProvider(opts(deps));
  if (a.testCard && !(payments.name === "stripe" && payments.mode === "sandbox")) throw new CommerceError("bad_request", "The test card works in sandbox mode only.");
  if (!order.payment_ref || order.payment_provider !== payments.name) throw new CommerceError("bad_state", "The payment is not set up yet. Hold the prices again.", 409);
  const held = items.filter((r) => r.kind !== "koolee" && r.status === "held");
  if (held.some((r) => r.hold_expires_at && r.hold_expires_at.getTime() <= now.getTime())) throw new CommerceError("hold_expired", "The held prices ran out. Check the prices again.", 409);
  if (held.some((r) => r.details.mode && r.details.mode !== "mock" && r.kind === "stay") && !a.holder.phone) throw new CommerceError("phone_needed", "Add a phone number: the hotel needs one.");

  const [claimed] = await db`update orders set status = 'paying', updated_at = now() where id = ${order.id} and status = 'held' returning id`;
  if (!claimed) throw new CommerceError("bad_state", "This order is already being paid.", 409);

  const auth = await payments.authorize({ ref: order.payment_ref, holder: a.holder, testCard: a.testCard }).catch((err: unknown) => {
    if (err instanceof ProviderError) return { authorized: false, status: "error", reason: err.message };
    throw err;
  });
  if (!auth.authorized) {
    await db`update orders set status = 'held', payment_status = ${auth.status}, updated_at = now() where id = ${order.id}`;
    await event(db, order.id, "payment_incomplete", { status: auth.status });
    throw new CommerceError("payment_incomplete", auth.reason ?? "The payment has not been completed.", 402);
  }
  await event(db, order.id, "payment_authorized", { status: auth.status });

  // Book each item. A failure is recorded on the item and the rest carry on.
  for (const r of held) {
    const provider = providerFor(deps, r.kind as "stay" | "flight");
    try {
      const conf = await provider.book({ item: bookable(r, order.currency), quote: quoteOf(r), hold: holdOf(r), holder: a.holder, payment: { provider: payments.name, ref: order.payment_ref }, reference: r.id });
      await db`
        update order_items set status = 'confirmed', booking_ref = ${conf.bookingRef}, confirmation_code = ${conf.code},
          details = details || ${jsonb(db, { providerAmount: conf.amountMinor, providerCurrency: conf.currency })}, error = null, updated_at = now()
        where id = ${r.id}`;
      await event(db, order.id, "confirmed", { code: conf.code }, r.id);
    } catch (err) {
      const message = err instanceof ProviderError ? err.message : "The booking could not be confirmed.";
      if (!(err instanceof ProviderError)) console.error("[commerce] book failed", err instanceof Error ? err.message : "unknown error");
      await db`update order_items set status = 'failed', error = ${message}, updated_at = now() where id = ${r.id}`;
      await event(db, order.id, "failed", { code: err instanceof ProviderError ? err.code : "error" }, r.id);
    }
  }
  await db`update order_items set status = 'handoff', updated_at = now() where order_id = ${order.id} and kind = 'koolee' and status = 'quoted'`;

  // Capture what was confirmed; the rest of the authorization is released (failed items are never charged).
  const after = (await loadOrder(db, a.orderId, a.userId)).items;
  const confirmed = after.filter((r) => r.kind !== "koolee" && r.status === "confirmed");
  const charge = num(order.charge_minor);
  // Under a Price Lock each line is charged less its credit, and the fee already paid counts toward what was confirmed.
  const confirmedNet = confirmed.reduce((s, r) => s + num(r.amount_minor) - num(r.lock_credit_minor), 0);
  const feeUsed = confirmed.length > 0 ? Math.min(num(order.fee_credit_minor), Math.max(0, confirmedNet - 50)) : 0;
  const confirmedTotal = Math.max(0, confirmedNet - feeUsed);
  let captured = 0;
  let paymentError: string | null = null;
  try {
    if (confirmedTotal > 0) captured = (await payments.capture({ ref: order.payment_ref, amountMinor: confirmedTotal, orderId: order.id })).capturedMinor;
    else await payments.release({ ref: order.payment_ref });
  } catch (err) {
    paymentError = err instanceof ProviderError ? err.message : "The payment could not be completed.";
    console.error("[commerce] capture failed", order.id);
  }
  const refunded = Math.max(0, charge - captured);
  if (refunded > 0) await event(db, order.id, confirmedTotal > 0 ? "partial_capture" : "released", { captured, released: refunded });
  if (order.price_lock_id) {
    await db.begin((tx) => settleLock(tx, {
      lockId: order.price_lock_id!, orderId: order.id, feeUsedMinor: feeUsed, now,
      confirmed: confirmed.map((r) => ({ id: r.id, itemRef: r.item_ref, amountMinor: num(r.amount_minor), creditMinor: num(r.lock_credit_minor), currency: r.currency })),
    }));
    if (feeUsed !== num(order.fee_credit_minor)) await db`update orders set fee_credit_minor = ${feeUsed}, updated_at = now() where id = ${order.id}`;
    await event(db, order.id, "price_lock", { lockId: order.price_lock_id, fee: feeUsed, covered: confirmed.reduce((s, r) => s + num(r.lock_credit_minor), 0) });
  }

  // Write the bookings onto the trip, through the engine.
  if (deps.attachBooking && order.trip_id) {
    for (const r of confirmed) {
      const res = await deps.attachBooking({ tripId: order.trip_id, userId: a.userId, slotId: r.slot_id ?? r.item_ref, itemId: r.activity_id, code: r.confirmation_code ?? "", provider: providerLabel(r) }).catch((err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : "error" }));
      if (res.ok) await db`update order_items set attached = true, updated_at = now() where id = ${r.id}`;
      else await event(db, order.id, "attach_failed", { error: (res.error ?? "").slice(0, 200) }, r.id);
    }
  }

  // Commissions (pending until the partner confirms; a mock one confirms itself after the stay) and match credit.
  const demo = order.mode !== "live";
  let matchTotal = 0;
  for (const r of confirmed) {
    const commission = num(r.commission_minor);
    if (commission > 0) {
      const plan = r.details.plan;
      const confirmAfter = plan?.kind === "stay" && plan.checkOut ? new Date(`${plan.checkOut}T12:00:00Z`) : plan?.kind === "flight" && plan.departLocal ? new Date(`${plan.departLocal.slice(0, 10)}T12:00:00Z`) : now;
      await recordCommission(db, {
        partner: r.provider, externalId: `order_item:${r.id}`, orderItemId: r.id, tripId: order.trip_id, travelerId: a.userId, creditUserId: order.credit_user_id, sourceTripId: order.source_trip_id,
        status: "pending", mode: order.mode, commissionMinor: commission, bookingMinor: num(r.amount_minor), currency: r.currency, confirmAfter,
      }, { env: deps.env });
    }
    const match = order.source_trip_id ? matchCredit({ paidMinor: num(r.amount_minor) - num(r.lock_credit_minor), authorMinor: numOrNull(r.snapshot_minor), commissionMinor: commission, capMinor: await capIn(order.currency, deps.fx) }) : 0;
    if (match > 0) {
      const id = await appendEntry(db, {
        userId: a.userId, kind: "match_credit", amountMinor: match, currency: r.currency, demo, idemKey: `match:${r.id}`, orderId: order.id, tripId: order.trip_id,
        note: `${r.label} cost more than when the trip's author booked it`,
      });
      await db`update order_items set match_credit_minor = ${match}, updated_at = now() where id = ${r.id}`;
      if (id) matchTotal += match;
    }
  }
  if (matchTotal > 0) {
    await notify(db, {
      userId: a.userId, kind: "credit", tripId: order.trip_id,
      text: `Same trip, same price: ${creditText(matchTotal, order.currency, demo)} for the difference with the original trip.`, href: "/wallet",
      data: { amountMinor: matchTotal, currency: order.currency, demo, orderId: order.id },
    });
  }

  const tried = after.filter((r) => r.kind !== "koolee" && (r.status === "confirmed" || r.status === "failed"));
  const status: OrderStatus = confirmed.length === 0 ? "failed" : confirmed.length === tried.length ? "confirmed" : "partial";
  await db`
    update orders set status = ${status}, captured_minor = ${captured}, refunded_minor = ${refunded}, payment_status = ${confirmedTotal > 0 ? "captured" : "released"},
      error = ${paymentError}, updated_at = now()
    where id = ${order.id}`;
  await event(db, order.id, "paid", { status, captured, refunded });
  // A group trip: who owes the organizer what (a ledger; nobody is charged by us but the organizer).
  if (order.trip_id && captured > 0) {
    try {
      await recordSplit(db, { orderId: order.id, tripId: order.trip_id, organizerId: a.userId, totalMinor: captured, currency: order.currency });
    } catch (err) {
      console.error("[commerce] split not recorded", order.id, err instanceof Error ? err.message : "error");
    }
  }
  if (order.trip_id && confirmed.length > 0) {
    await notify(db, {
      userId: a.userId, kind: "booking", tripId: order.trip_id,
      text: status === "confirmed" ? `Booked: ${confirmed.map((r) => r.label).join(", ")}.` : `Booked ${confirmed.length} of ${tried.length}. ${formatMoney(refunded, order.currency)} for the rest was not charged.`,
      href: `/trips/${order.trip_id}`, data: { orderId: order.id, status, demo },
    });
  }
  const done = await loadOrder(db, a.orderId, a.userId);
  return orderView(done.order, done.items);
}

const providerLabel = (r: ItemRow): string => (r.provider === "liteapi" ? "Trip Studio (LiteAPI)" : r.provider === "duffel" ? "Trip Studio (Duffel)" : "Trip Studio");

/* ------------------------------------------------------------------ */
/* Cancel                                                               */
/* ------------------------------------------------------------------ */

/**
 * Takes the bookings of cancelled items back off the trip, through the engine (the way payOrder wrote them), so the
 * trip's booking progress follows and a new quote offers them again. Safe to run again: only items still marked
 * attached are tried, and a booking the traveler already removed counts as done.
 */
async function detachCancelled(deps: CheckoutDeps, order: OrderRow, userId: string): Promise<number> {
  const { db } = deps;
  if (!deps.detachBooking || !order.trip_id) return 0;
  const rows = await db<ItemRow[]>`select * from order_items where order_id = ${order.id} and status = 'cancelled' and attached and kind <> 'koolee'`;
  let n = 0;
  for (const r of rows) {
    const res = await deps.detachBooking({ tripId: order.trip_id, userId, slotId: r.slot_id ?? r.item_ref, itemId: r.activity_id, code: r.confirmation_code ?? "" })
      .catch((err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : "error" }));
    if (res.ok) {
      await db`update order_items set attached = false, updated_at = now() where id = ${r.id}`;
      await event(db, order.id, "detached", {}, r.id);
      n += 1;
    } else {
      await event(db, order.id, "detach_failed", { error: (res.error ?? "").slice(0, 200) }, r.id);
    }
  }
  return n;
}

/**
 * Cancels an order. Before payment: holds and the authorization are released. After: each confirmed item is cancelled
 * with its provider, what the provider gives back is refunded (never more than was charged for that line), its
 * commission is reversed (with the creator share), any match credit is taken back, and its booking comes off the trip.
 * Each item stands alone: one the provider will not cancel stays confirmed, charged and on the trip. Cancelling a
 * cancelled order again finishes taking its bookings off the trip, if that failed the first time.
 */
export async function cancelOrder(deps: CheckoutDeps, a: { orderId: string; userId: string }): Promise<OrderView> {
  const { db } = deps;
  const { order, items } = await loadOrder(db, a.orderId, a.userId);
  if (order.status === "cancelled" || order.status === "failed" || order.status === "expired") {
    if (items.some((r) => r.status === "cancelled" && r.attached)) {
      await detachCancelled(deps, order, a.userId);
      return getOrder(db, a);
    }
    return orderView(order, items);
  }
  if (order.status === "paying") throw new CommerceError("bad_state", "This order is being paid right now.", 409);
  const payments = order.payment_provider ? paymentProvider(opts(deps)) : null;

  if (order.status === "quoted" || order.status === "held") {
    if (payments && order.payment_ref && payments.name === order.payment_provider) await payments.release({ ref: order.payment_ref }).catch(() => {});
    await db`update order_items set status = 'cancelled', updated_at = now() where order_id = ${order.id} and status in ('quoted', 'held')`;
    await db`update orders set status = 'cancelled', payment_status = ${order.payment_ref ? "released" : order.payment_status}, updated_at = now() where id = ${order.id}`;
    await event(db, order.id, "cancelled", { before: order.status });
    return getOrder(db, a);
  }

  const captured = num(order.captured_minor);
  // refunded_minor also counts what was authorized and released at payment (never captured): only the rest came back.
  const released = Math.max(0, num(order.charge_minor) - captured);
  let refunded = num(order.refunded_minor);
  const capturedLeft = (): number => captured - Math.max(0, refunded - released);
  for (const r of items.filter((x) => x.status === "confirmed" && x.kind !== "koolee")) {
    const provider = providerFor(deps, r.kind as "stay" | "flight");
    try {
      const res = await provider.cancel({ bookingRef: r.booking_ref ?? "", currency: r.currency, amountMinor: num(r.amount_minor), itemRef: r.item_ref });
      if (!res.cancelled) throw new ProviderError("failed", "The provider did not cancel this booking.");
      // What this line was charged (less any Price Lock credit), and never more than is left of the capture.
      const back = Math.max(0, Math.min(num(r.amount_minor) - num(r.lock_credit_minor), res.refundMinor, capturedLeft()));
      if (back > 0 && payments && order.payment_ref) refunded += (await payments.refund({ ref: order.payment_ref, amountMinor: back, key: `refund:${r.id}` })).refundedMinor;
      await db`update order_items set status = 'cancelled', updated_at = now() where id = ${r.id}`;
      const [c] = await db<{ id: string }[]>`select id from commissions where partner = ${r.provider} and external_id = ${`order_item:${r.id}`}`;
      if (c) await setCommissionStatus(db, c.id, "reversed", { env: deps.env });
      const match = num(r.match_credit_minor);
      if (match > 0) await appendEntry(db, { userId: a.userId, kind: "adjustment", amountMinor: -match, currency: r.currency, demo: order.mode !== "live", idemKey: `match:${r.id}:reversal`, orderId: order.id, tripId: order.trip_id, note: `${r.label} was cancelled` });
      await event(db, order.id, "item_cancelled", { refunded: back, fee: res.feeMinor }, r.id);
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      await event(db, order.id, "cancel_failed", { code: err.code }, r.id);
      await db`update order_items set error = ${err.message}, updated_at = now() where id = ${r.id}`;
    }
  }
  const left = await db<{ n: number }[]>`select count(*)::int as n from order_items where order_id = ${order.id} and status = 'confirmed' and kind <> 'koolee'`;
  await db`update orders set status = ${(left[0]?.n ?? 0) === 0 ? "cancelled" : order.status}, refunded_minor = ${refunded}, updated_at = now() where id = ${order.id}`;
  const after = (await loadOrder(db, a.orderId, a.userId)).order;
  await detachCancelled(deps, after, a.userId);
  await resplit(db, { orderId: order.id, netMinor: capturedLeft() });
  return getOrder(db, a);
}

/** Held orders whose holds all ran out more than an hour ago: the authorization is released and the order expires. */
export async function expireStaleOrders(deps: Pick<CheckoutDeps, "db" | "env" | "fetch" | "mock">, o: { now?: Date; limit?: number } = {}): Promise<number> {
  const { db } = deps;
  const cutoff = new Date((o.now ?? new Date()).getTime() - 3_600_000);
  const rows = await db<{ id: string; payment_ref: string | null; payment_provider: string | null }[]>`
    select o.id, o.payment_ref, o.payment_provider from orders o
    where o.status = 'held' and o.updated_at < ${cutoff}
      and not exists (select 1 from order_items i where i.order_id = o.id and i.status = 'held' and (i.hold_expires_at is null or i.hold_expires_at > ${cutoff}))
    limit ${o.limit ?? 50}`;
  let n = 0;
  for (const r of rows) {
    const [moved] = await db`update orders set status = 'expired', payment_status = 'released', updated_at = now() where id = ${r.id} and status = 'held' returning id`;
    if (!moved) continue;
    if (r.payment_ref) {
      try {
        const payments = paymentProvider({ env: deps.env, fetch: deps.fetch, mock: deps.mock });
        if (payments.name === r.payment_provider) await payments.release({ ref: r.payment_ref });
      } catch {
        // A payment that cannot be released expires on its own at the provider (Stripe: 7 days).
      }
    }
    await db`update order_items set status = 'cancelled', updated_at = now() where order_id = ${r.id} and status = 'held'`;
    await event(db, r.id, "expired", {});
    n += 1;
  }
  return n;
}
