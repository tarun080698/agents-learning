import { PRICE_LOCK_TERMS, PRICE_LOCK_TERMS_VERSION, type Holder, type PriceLockItem, type PriceLockQuote, type PriceLockState, type PriceLockView, type ProviderMode } from "@trip/protocol";
import { flightsInCheckout, modeFor, PRICE_LOCK, priceLockEnabled, type Env } from "./config";
import { CommerceError, isoOrNull, isUuid, jsonb, num, type Db, type Sql, type Tx } from "./db";
import { convertMinor, formatMoney, normCurrency } from "./money";
import { notify } from "./notify";
import { bookedRefs, planItems, roomsOf, type FlightDetails, type PlanDossier, type StayDetails } from "./plan";
import { flightProvider, leastReal, paymentProvider, ProviderError, stayProvider, type BookableItem, type Fetch, type MockBehavior, type ProviderOptions } from "./providers";
import { sourceOf, type FxLookup } from "./snapshots";

/*
 * Price Lock (Phase 4, behind PRICE_LOCK=1). On a copy of someone's trip, a fee holds today's checkout prices of its
 * stays (and flights, once they are in checkout) for 72 hours. Booked through our checkout inside the window, the fee
 * counts toward the booking and any price rise is covered, line by line, up to the cover. Not booked: the fee is kept.
 * What each lock cost us is recorded in price_lock_claims. Paid through the same payment provider as checkout.
 */

export interface PriceLockDeps { db: Db; env?: Env; fetch?: Fetch; mock?: MockBehavior; fx?: FxLookup | null; now?: () => Date }
const envOf = (d: { env?: Env }): Env => d.env ?? process.env;
const nowOf = (d: { now?: () => Date }): Date => (d.now ?? (() => new Date()))();
const opts = (d: PriceLockDeps): ProviderOptions => ({ env: d.env, fetch: d.fetch, mock: d.mock });

/**
 * The fee and the most we cover for a locked total, in its currency. `usdRate` is the price of 1 USD in that currency
 * (1 for USD). Fee: 1% of the total, at least $5, at most $25. Cover: 15% of the total, at most $150.
 */
export function priceLockAmounts(totalMinor: number, currency: string, usdRate = 1): { feeMinor: number; coverMinor: number } {
  const conv = (usd: number): number => (currency === "USD" ? usd : convertMinor(usd, "USD", currency, usdRate));
  const feeMinor = Math.min(Math.max(conv(PRICE_LOCK.feeMinUsdMinor), Math.round((totalMinor * PRICE_LOCK.feeBps) / 10_000)), conv(PRICE_LOCK.feeMaxUsdMinor));
  const coverMinor = Math.min(conv(PRICE_LOCK.coverMaxUsdMinor), Math.floor((totalMinor * PRICE_LOCK.coverBps) / 10_000));
  return { feeMinor, coverMinor };
}

/**
 * Line credits for a checkout under a lock: for each line, the rise over the locked price, until the cover runs out.
 * Lines are taken in the order given. Pure.
 */
export function lockCredits(lines: readonly { itemRef: string; amountMinor: number }[], locked: readonly { itemRef: string; price: { minor: number } }[], remainingMinor: number): Map<string, number> {
  const out = new Map<string, number>();
  let left = Math.max(0, remainingMinor);
  for (const l of lines) {
    const at = locked.find((x) => x.itemRef === l.itemRef);
    const rise = at ? Math.max(0, l.amountMinor - at.price.minor) : 0;
    const credit = Math.min(rise, left);
    out.set(l.itemRef, credit);
    left -= credit;
  }
  return out;
}

interface LockRow {
  id: string; trip_id: string | null; user_id: string | null; source_trip_id: string | null; trip_version: number; status: PriceLockView["status"]; mode: ProviderMode;
  currency: string; total_minor: string; fee_minor: string; cover_minor: string; covered_minor: string; items: PriceLockItem[];
  payment_provider: "mock" | "stripe" | null; payment_ref: string | null; payment_status: string | null; order_id: string | null; terms_version: string;
  idem_key: string | null; expires_at: Date | null; paid_at: Date | null; used_at: Date | null; created_at: Date;
}

export function priceLockView(r: LockRow, clientSecret: string | null = null): PriceLockView {
  const m = (minor: unknown) => ({ minor: num(minor), currency: r.currency });
  return {
    id: r.id, tripId: r.trip_id, status: r.status, mode: r.mode, demo: r.mode !== "live",
    total: m(r.total_minor), fee: m(r.fee_minor), cover: m(r.cover_minor), covered: m(r.covered_minor), items: r.items ?? [],
    expiresAt: isoOrNull(r.expires_at), paidAt: isoOrNull(r.paid_at), usedAt: isoOrNull(r.used_at), orderId: r.order_id,
    payment: r.payment_provider ? { provider: r.payment_provider, status: r.payment_status ?? "unknown", clientSecret } : null,
    termsVersion: r.terms_version,
  };
}

const LOCKABLE_STATUS = new Set(["ready", "booked"]);

const noQuote = (currency: string, reason: string): PriceLockQuote => ({
  available: false, reason, currency, total: null, fee: null, cover: null, hours: PRICE_LOCK.hours, items: [], terms: PRICE_LOCK_TERMS, termsVersion: PRICE_LOCK_TERMS_VERSION,
});

async function usdRateFor(currency: string, fx: FxLookup | null | undefined): Promise<number | null> {
  if (currency === "USD") return 1;
  const r = fx ? await fx("USD", currency).catch(() => null) : null;
  return r && Number.isFinite(r) && r > 0 ? r : null;
}

/** Today's checkout prices for the trip's unbooked stays (and flights when they are in checkout), from the providers. */
async function lockableItems(deps: PriceLockDeps, dossier: PlanDossier, currency: string): Promise<PriceLockItem[]> {
  const withFlights = flightsInCheckout(deps.env);
  const booked = bookedRefs(dossier);
  const party = { adults: dossier.brief.travelers.adults, children: dossier.brief.travelers.children, rooms: roomsOf(dossier) };
  const out: PriceLockItem[] = [];
  for (const p of planItems(dossier)) {
    if (p.currency !== currency || booked.has(p.itemRef)) continue;
    if (p.kind !== "stay" && !(p.kind === "flight" && withFlights)) continue;
    const kind = p.kind as "stay" | "flight";
    const provider = kind === "stay" ? stayProvider(opts(deps)) : flightProvider(opts(deps));
    const item: BookableItem = { itemRef: p.itemRef, kind, label: p.label, plannedMinor: p.amountMinor, currency, details: p.details as StayDetails | FlightDetails };
    try {
      const q = await provider.quote(item, party);
      if (q.currency === currency && q.amountMinor > 0) out.push({ itemRef: p.itemRef, kind, label: p.label, price: { minor: q.amountMinor, currency } });
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      // Sold out or not priced right now: it cannot be locked.
    }
  }
  return out;
}

/** What a lock would cost and cover for this trip right now. `dossier` is the owner's. */
export async function priceLockQuote(deps: PriceLockDeps, a: { tripId: string; userId: string; dossier: PlanDossier }): Promise<PriceLockQuote> {
  const currency = normCurrency(a.dossier.budget.currency);
  if (!priceLockEnabled(envOf(deps))) return noQuote(currency, "Price Lock is not available yet.");
  if (!a.dossier.lockedAt || (a.dossier.status && !LOCKABLE_STATUS.has(a.dossier.status))) return noQuote(currency, a.dossier.lockedAt ? "This trip is already under way." : "Lock the trip first.");
  const fork = await sourceOf(deps.db, a.tripId);
  if (!fork || fork.authorId === a.userId) return noQuote(currency, "Price Lock is for trips copied from another traveler.");
  const rate = await usdRateFor(currency, deps.fx);
  if (rate == null) return noQuote(currency, `Price Lock is not available in ${currency} right now.`);
  const items = await lockableItems(deps, a.dossier, currency);
  if (items.length === 0) return noQuote(currency, "There is nothing left to lock: every stay is booked or unavailable.");
  const total = items.reduce((s, i) => s + i.price.minor, 0);
  const { feeMinor, coverMinor } = priceLockAmounts(total, currency, rate);
  return {
    available: true, reason: null, currency, total: { minor: total, currency }, fee: { minor: feeMinor, currency }, cover: { minor: coverMinor, currency },
    hours: PRICE_LOCK.hours, items, terms: PRICE_LOCK_TERMS, termsVersion: PRICE_LOCK_TERMS_VERSION,
  };
}

/** The trip's lock, as the trip page shows it, and what a new one would cost. */
export async function priceLockState(deps: PriceLockDeps, a: { tripId: string; userId: string; dossier: PlanDossier }): Promise<PriceLockState> {
  const enabled = priceLockEnabled(envOf(deps));
  const [latest] = isUuid(a.tripId) ? await deps.db<LockRow[]>`
    select * from price_locks where trip_id = ${a.tripId} and user_id = ${a.userId} and status <> 'cancelled' order by created_at desc limit 1` : [];
  const open = latest && (latest.status === "active" || latest.status === "pending");
  const quote = open ? noQuote(latest.currency, "This trip's prices are locked already.") : await priceLockQuote(deps, a);
  return { enabled, quote, lock: latest ? priceLockView(latest) : null };
}

const PLACEHOLDER: Holder = { firstName: "Trip", lastName: "Studio", email: "traveler@trip.local" };

async function activate(db: Sql, id: string, now: Date, paymentStatus: string): Promise<LockRow | null> {
  const [r] = await db<LockRow[]>`
    update price_locks set status = 'active', payment_status = ${paymentStatus}, paid_at = ${now}, expires_at = ${new Date(now.getTime() + PRICE_LOCK.hours * 3_600_000)}, updated_at = now()
    where id = ${id} and status = 'pending' returning *`;
  if (r?.user_id) {
    const until = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" }).format(r.expires_at!);
    await notify(db, {
      userId: r.user_id, kind: "price_lock", tripId: r.trip_id,
      text: `Prices locked until ${until}. Book through checkout by then and the ${formatMoney(num(r.fee_minor), r.currency)} fee counts toward it.`,
      href: r.trip_id ? `/trips/${r.trip_id}?lock=1` : null, data: { lockId: r.id, status: "active" },
    });
  }
  return r ?? null;
}

/**
 * Buys a lock: the quote is taken again now, the lock is stored, and its fee is paid. Mock: paid at once (an email with
 * "+decline@" is declined). Stripe: the lock waits for the payment (clientSecret; confirm with confirmPriceLock).
 */
export async function buyPriceLock(deps: PriceLockDeps, a: { tripId: string; userId: string; dossier: PlanDossier; holder?: Holder; idempotencyKey?: string }): Promise<PriceLockView> {
  const { db } = deps;
  const env = envOf(deps);
  if (!priceLockEnabled(env)) throw new CommerceError("price_lock_off", "Price Lock is not available yet.", 403);
  if (!isUuid(a.tripId)) throw new CommerceError("not_found", "Trip not found.", 404);
  const idem = a.idempotencyKey ? `${a.userId}:${a.idempotencyKey}` : null;
  if (idem) {
    const [prior] = await db<LockRow[]>`select * from price_locks where idem_key = ${idem} and user_id = ${a.userId}`;
    if (prior) return priceLockView(prior);
  }
  const [open] = await db<{ id: string }[]>`select id from price_locks where trip_id = ${a.tripId} and status in ('pending', 'active')`;
  if (open) throw new CommerceError("already_locked", "This trip's prices are locked already.", 409);
  const quote = await priceLockQuote(deps, a);
  if (!quote.available || !quote.total || !quote.fee || !quote.cover) throw new CommerceError("not_available", quote.reason ?? "Price Lock is not available for this trip.", 409);

  // The payment provider first: a missing or refused key stops here, before anything is stored.
  const payments = paymentProvider(opts(deps));
  const mode = leastReal([payments.mode, modeFor("liteapi", env), ...(quote.items.some((i) => i.kind === "flight") ? [modeFor("duffel", env)] : [])]);
  const fork = await sourceOf(db, a.tripId);
  let row: LockRow;
  try {
    const [inserted] = await db<LockRow[]>`
      insert into price_locks (trip_id, user_id, source_trip_id, trip_version, status, mode, currency, total_minor, fee_minor, cover_minor, items, payment_provider, terms_version, idem_key)
      values (${a.tripId}, ${a.userId}, ${fork?.sourceTripId ?? null}, ${a.dossier.version}, 'pending', ${mode}, ${quote.currency}, ${quote.total.minor}, ${quote.fee.minor}, ${quote.cover.minor},
              ${jsonb(db, quote.items)}, ${payments.name}, ${PRICE_LOCK_TERMS_VERSION}, ${idem})
      returning *`;
    row = inserted!;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") throw new CommerceError("already_locked", "This trip's prices are locked already.", 409);
    throw err;
  }
  const pi = await payments.create({ orderId: `price_lock:${row.id}`, amountMinor: quote.fee.minor, currency: quote.currency });
  const [withPayment] = await db<LockRow[]>`update price_locks set payment_ref = ${pi.ref}, payment_status = ${pi.status}, updated_at = now() where id = ${row.id} returning *`;
  row = withPayment ?? row;
  if (payments.name === "stripe") return priceLockView(row, pi.clientSecret);
  return confirmPriceLock(deps, { lockId: row.id, userId: a.userId, holder: a.holder });
}

/** Completes the fee payment of a pending lock (Stripe: after the browser confirmed it; sandbox: `testCard`). */
export async function confirmPriceLock(deps: PriceLockDeps, a: { lockId: string; userId: string; holder?: Holder; testCard?: boolean }): Promise<PriceLockView> {
  const { db } = deps;
  if (!isUuid(a.lockId)) throw new CommerceError("not_found", "Price Lock not found.", 404);
  const [lock] = await db<LockRow[]>`select * from price_locks where id = ${a.lockId}`;
  if (!lock || lock.user_id !== a.userId) throw new CommerceError("not_found", "Price Lock not found.", 404);
  if (lock.status !== "pending") return priceLockView(lock);
  const payments = paymentProvider(opts(deps));
  if (a.testCard && !(payments.name === "stripe" && payments.mode === "sandbox")) throw new CommerceError("bad_request", "The test card works in sandbox mode only.");
  if (!lock.payment_ref || lock.payment_provider !== payments.name) throw new CommerceError("bad_state", "This lock's payment is not set up. Start again.", 409);
  const auth = await payments.authorize({ ref: lock.payment_ref, holder: a.holder ?? PLACEHOLDER, testCard: a.testCard }).catch((err: unknown) => {
    if (err instanceof ProviderError) return { authorized: false, status: "error", reason: err.message };
    throw err;
  });
  if (!auth.authorized) {
    if (payments.name === "mock") {
      await db`update price_locks set status = 'cancelled', payment_status = ${auth.status}, updated_at = now() where id = ${lock.id} and status = 'pending'`;
    } else {
      await db`update price_locks set payment_status = ${auth.status}, updated_at = now() where id = ${lock.id}`;
    }
    throw new CommerceError("payment_incomplete", auth.reason ?? "The payment has not been completed.", 402);
  }
  const fee = num(lock.fee_minor);
  try {
    await payments.capture({ ref: lock.payment_ref, amountMinor: fee, orderId: `price_lock:${lock.id}` });
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    await db`update price_locks set payment_status = 'capture_failed', updated_at = now() where id = ${lock.id}`;
    throw new CommerceError("payment_incomplete", err.message, 402);
  }
  const active = await activate(db, lock.id, nowOf(deps), "captured");
  const [fresh] = await db<LockRow[]>`select * from price_locks where id = ${lock.id}`;
  return priceLockView(active ?? fresh!);
}

export async function getPriceLock(db: Db, a: { lockId: string; userId: string }): Promise<PriceLockView> {
  if (!isUuid(a.lockId)) throw new CommerceError("not_found", "Price Lock not found.", 404);
  const [lock] = await db<LockRow[]>`select * from price_locks where id = ${a.lockId}`;
  if (!lock || lock.user_id !== a.userId) throw new CommerceError("not_found", "Price Lock not found.", 404);
  return priceLockView(lock);
}

/* ------------------------------------------------------------------ */
/* Checkout: credits under a lock                                       */
/* ------------------------------------------------------------------ */

export interface LockLine { id: string; itemRef: string; amountMinor: number }
export interface LockApplied { lockId: string; credits: Map<string, number>; feeCreditMinor: number }

/**
 * The lock an order may use: the trip owner's active lock, in its window, in the order's currency, not already held by
 * another live order. With `claim`, the lock is tied to this order (at hold time), inside the caller's transaction.
 */
export async function usableLock(tx: Tx, a: { orderId: string; tripId: string | null; userId: string; currency: string; now: Date; claim: boolean }): Promise<LockRow | null> {
  if (!a.tripId) return null;
  const [lock] = await tx<LockRow[]>`
    select l.* from price_locks l
    where l.trip_id = ${a.tripId} and l.user_id = ${a.userId} and l.status = 'active' and l.expires_at > ${a.now} and l.currency = ${a.currency}
      and (l.order_id is null or l.order_id = ${a.orderId}
           or exists (select 1 from orders o where o.id = l.order_id and o.status in ('cancelled', 'expired', 'failed')))
    order by l.created_at desc limit 1
    ${a.claim ? tx`for update of l` : tx``}`;
  if (!lock) return null;
  if (a.claim && lock.order_id !== a.orderId) await tx`update price_locks set order_id = ${a.orderId}, updated_at = now() where id = ${lock.id}`;
  return lock;
}

/**
 * Applies a lock to an order's lines: each line's credit (the rise over the locked price, within the cover) and the
 * fee counted toward the order (never more than leaves a payable charge). Writes them on the order and its lines.
 * Lines the lock does not apply to get no credit; an order without a usable lock has none.
 */
export async function applyLock(tx: Tx, a: { orderId: string; tripId: string | null; userId: string; currency: string; lines: LockLine[]; now: Date; claim: boolean }): Promise<LockApplied | null> {
  const lock = await usableLock(tx, a);
  if (!lock) {
    await tx`update order_items set lock_credit_minor = 0 where order_id = ${a.orderId} and lock_credit_minor <> 0`;
    await tx`update orders set price_lock_id = null, fee_credit_minor = 0 where id = ${a.orderId} and (price_lock_id is not null or fee_credit_minor <> 0)`;
    return null;
  }
  const remaining = num(lock.cover_minor) - num(lock.covered_minor);
  const credits = lockCredits(a.lines.map((l) => ({ itemRef: l.itemRef, amountMinor: l.amountMinor })), lock.items ?? [], remaining);
  for (const l of a.lines) await tx`update order_items set lock_credit_minor = ${credits.get(l.itemRef) ?? 0} where id = ${l.id}`;
  const net = a.lines.reduce((s, l) => s + l.amountMinor - (credits.get(l.itemRef) ?? 0), 0);
  // Leave at least 50 minor units to charge (card networks' minimum); a lock never makes an order free.
  const feeCreditMinor = Math.max(0, Math.min(num(lock.fee_minor), net - 50));
  await tx`update orders set price_lock_id = ${lock.id}, fee_credit_minor = ${feeCreditMinor} where id = ${a.orderId}`;
  return { lockId: lock.id, credits, feeCreditMinor };
}

/**
 * After payment: the lock is used, and what it cost us is recorded (each covered rise, and the fee counted toward the
 * booking). With nothing confirmed the lock stays active for another try, free of this order.
 */
export async function settleLock(tx: Tx, a: { lockId: string; orderId: string; confirmed: { id: string; itemRef: string; amountMinor: number; creditMinor: number; currency: string }[]; feeUsedMinor: number; now: Date }): Promise<void> {
  const [lock] = await tx<LockRow[]>`select * from price_locks where id = ${a.lockId} for update`;
  if (!lock) return;
  if (a.confirmed.length === 0) {
    await tx`update price_locks set order_id = null, updated_at = now() where id = ${a.lockId} and order_id = ${a.orderId} and status = 'active'`;
    return;
  }
  let covered = 0;
  for (const c of a.confirmed) {
    if (c.creditMinor <= 0) continue;
    const locked = (lock.items ?? []).find((i) => i.itemRef === c.itemRef)?.price.minor ?? null;
    await tx`
      insert into price_lock_claims (lock_id, order_id, order_item_id, kind, item_ref, currency, locked_minor, paid_minor, covered_minor)
      values (${a.lockId}, ${a.orderId}, ${c.id}, 'price_rise', ${c.itemRef}, ${c.currency}, ${locked}, ${c.amountMinor - c.creditMinor}, ${c.creditMinor})
      on conflict (lock_id, kind, item_ref) do nothing`;
    covered += c.creditMinor;
  }
  if (a.feeUsedMinor > 0) {
    await tx`
      insert into price_lock_claims (lock_id, order_id, kind, item_ref, currency, covered_minor)
      values (${a.lockId}, ${a.orderId}, 'fee_credit', 'fee', ${lock.currency}, ${a.feeUsedMinor})
      on conflict (lock_id, kind, item_ref) do nothing`;
  }
  await tx`
    update price_locks set status = 'used', used_at = ${a.now}, order_id = ${a.orderId}, covered_minor = covered_minor + ${covered}, updated_at = now()
    where id = ${a.lockId} and status = 'active'`;
}

/* ------------------------------------------------------------------ */
/* The worker: endings, reminders, unpaid locks                          */
/* ------------------------------------------------------------------ */

/**
 * Expires active locks whose window closed (unless an order is mid-checkout with it), cancels locks whose fee was
 * never paid, and sends one reminder 12 hours before a lock ends.
 */
export async function priceLockSweep(deps: PriceLockDeps, o: { limit?: number } = {}): Promise<{ expired: number; cancelled: number; reminded: number }> {
  const { db } = deps;
  const now = nowOf(deps);
  const limit = o.limit ?? 50;
  const expired = await db<LockRow[]>`
    update price_locks l set status = 'expired', updated_at = now()
    where l.id in (
      select id from price_locks x where x.status = 'active' and x.expires_at <= ${now}
        and not exists (select 1 from orders o where o.id = x.order_id and o.status in ('quoted', 'held', 'paying'))
      limit ${limit})
    returning l.*`;
  for (const r of expired) {
    if (!r.user_id) continue;
    await notify(db, {
      userId: r.user_id, kind: "price_lock", tripId: r.trip_id,
      text: `Your Price Lock ended without a booking, so the ${formatMoney(num(r.fee_minor), r.currency)} fee is not refunded. Prices are back to whatever they are today.`,
      href: r.trip_id ? `/trips/${r.trip_id}?lock=1` : null, data: { lockId: r.id, status: "expired" },
    });
  }

  const stale = await db<LockRow[]>`
    update price_locks set status = 'cancelled', updated_at = now()
    where id in (select id from price_locks where status = 'pending' and created_at <= ${new Date(now.getTime() - PRICE_LOCK.pendingMinutes * 60_000)} limit ${limit})
    returning *`;
  for (const r of stale) {
    if (!r.payment_ref || !r.payment_provider) continue;
    try {
      const payments = paymentProvider(opts(deps));
      if (payments.name === r.payment_provider) await payments.release({ ref: r.payment_ref });
    } catch {
      // An unconfirmed payment lapses at the provider on its own.
    }
  }

  const ending = await db<LockRow[]>`
    select * from price_locks where status = 'active' and expires_at > ${now} and expires_at <= ${new Date(now.getTime() + PRICE_LOCK.endingReminderHours * 3_600_000)}
      and trip_id is not null and user_id is not null limit ${limit}`;
  let reminded = 0;
  for (const r of ending) {
    const claimed = await db`insert into commerce_notices (trip_id, key) values (${r.trip_id}, ${`price_lock_ending:${r.id}`}) on conflict do nothing returning trip_id`
      .then((rows) => rows.length > 0)
      // The trip was deleted while the sweep ran.
      .catch((err: { code?: string }) => { if (err.code === "23503") return false; throw err; });
    if (!claimed) continue;
    const hours = Math.max(1, Math.round((r.expires_at!.getTime() - now.getTime()) / 3_600_000));
    await notify(db, {
      userId: r.user_id!, kind: "price_lock", tripId: r.trip_id,
      text: `Your Price Lock ends in about ${hours} hour${hours === 1 ? "" : "s"}. Book through checkout before then to use it.`,
      href: `/trips/${r.trip_id}?lock=1`, data: { lockId: r.id, status: "ending" },
    });
    reminded += 1;
  }
  return { expired: expired.length, cancelled: stale.length, reminded };
}

/** For the cost report: what locks have cost us (covered rises and fees counted toward bookings) per currency. */
export async function priceLockCosts(db: Sql): Promise<{ currency: string; rises: number; fees: number; locks: number }[]> {
  const rows = await db<{ currency: string; rises: string; fees: string; locks: number }[]>`
    select currency, sum(covered_minor) filter (where kind = 'price_rise') as rises, sum(covered_minor) filter (where kind = 'fee_credit') as fees, count(distinct lock_id)::int as locks
    from price_lock_claims group by currency order by currency`;
  return rows.map((r) => ({ currency: r.currency, rises: num(r.rises), fees: num(r.fees), locks: r.locks }));
}

