import type { ProviderMode } from "@trip/protocol";
import { payoutsEnabled, type Env } from "./config";
import { CommerceError, isUuid, jsonb, num, type Db, type Tx } from "./db";
import { authorEarns, clickAttribution } from "./links";
import { CREATOR_SHARE_BPS, creatorShare, normCurrency } from "./money";
import { notify } from "./notify";
import { appendEntry, creditText } from "./wallet";

/*
 * Commissions arrive later: a partner's report or webhook (affiliate links), or our own checkout. Each is recorded once
 * per (partner, external id). The author credited gets 11% of it as wallet credit when the partner confirms it (after
 * the stay); a reversal after that takes it back with an adjustment. Creator credit is demo credit, except a live
 * commission's share once payouts are on (PAYOUTS=1): that is cash credit ('creator'), which can be paid out.
 */

export type CommissionStatus = "pending" | "confirmed" | "reversed";

export interface CommissionInput {
  partner: string;
  externalId: string;
  status: CommissionStatus;
  commissionMinor: number;
  currency: string;
  bookingMinor?: number | null;
  /** The click id the partner echoed back in its sub id: attribution comes from it. */
  clickId?: string | null;
  /** Our own checkout knows these directly. */
  orderItemId?: string | null;
  tripId?: string | null;
  travelerId?: string | null;
  /** The author a booking would credit, and the trip of theirs it came from (their post there must earn). */
  creditUserId?: string | null;
  sourceTripId?: string | null;
  mode?: ProviderMode;
  /** Mock bookings confirm themselves after this. */
  confirmAfter?: Date | null;
  occurredAt?: Date | null;
  raw?: Record<string, unknown>;
}

export interface CommissionResult {
  id: string;
  status: CommissionStatus;
  created: boolean;
  /** Creator credit added by this call (minor units), and taken back by it. */
  credited: number;
  reversed: number;
  creditUserId: string | null;
}

interface Row {
  id: string; status: CommissionStatus; commission_minor: string; currency: string; credit_user_id: string | null; trip_id: string | null;
  creator_share_minor: string; creator_share_bps: number; mode: ProviderMode; post_id?: string | null;
}

const RANK: Record<CommissionStatus, number> = { pending: 0, confirmed: 1, reversed: 2 };

/** Records (or moves forward) one commission. Idempotent: the same report twice changes nothing the second time. */
export async function recordCommission(db: Db, c: CommissionInput, o: { env?: Env } = {}): Promise<CommissionResult> {
  const env = o.env ?? process.env;
  const partner = c.partner.trim().toLowerCase();
  const externalId = c.externalId.trim();
  if (!partner || !externalId) throw new CommerceError("bad_commission", "A commission needs a partner and an external id.");
  if (!Number.isInteger(c.commissionMinor) || c.commissionMinor < 0) throw new CommerceError("bad_commission", "The commission must be a whole, non-negative number of minor units.");
  const currency = normCurrency(c.currency);

  return db.begin(async (tx) => {
    const click = c.clickId ? await clickAttribution(tx, c.clickId) : null;
    const tripId = c.tripId ?? click?.tripId ?? null;
    const travelerId = c.travelerId ?? click?.viewerId ?? null;
    let creditUserId = c.creditUserId !== undefined ? c.creditUserId : click?.creditUserId ?? null;
    const sourceTripId = c.sourceTripId !== undefined ? c.sourceTripId : click?.sourceTripId ?? null;
    if (creditUserId && creditUserId === travelerId) creditUserId = null;
    // The author earns only through a real, published post of the source trip that has not opted out of the creator share.
    if (creditUserId && !(await authorEarns(tx, sourceTripId, creditUserId))) creditUserId = null;
    const share = creditUserId ? creatorShare(c.commissionMinor) : 0;

    const [inserted] = await tx<Row[]>`
      insert into commissions (partner, external_id, click_id, order_item_id, trip_id, traveler_id, credit_user_id, status, mode, booking_minor, commission_minor, currency,
                               creator_share_bps, creator_share_minor, confirm_after, occurred_at, confirmed_at, reversed_at, raw)
      values (${partner}, ${externalId}, ${click ? c.clickId! : null}, ${c.orderItemId ?? null}, ${isUuid(tripId) ? tripId : null}, ${isUuid(travelerId) ? travelerId : null},
              ${isUuid(creditUserId) ? creditUserId : null}, ${c.status}, ${c.mode ?? "live"}, ${c.bookingMinor ?? null}, ${c.commissionMinor}, ${currency},
              ${creditUserId ? CREATOR_SHARE_BPS : 0}, ${share}, ${c.confirmAfter ?? null}, ${c.occurredAt ?? new Date()},
              ${c.status === "confirmed" ? new Date() : null}, ${c.status === "reversed" ? new Date() : null}, ${jsonb(tx, c.raw ?? {})})
      on conflict (partner, external_id) do nothing
      returning id, status, commission_minor, currency, credit_user_id, trip_id, creator_share_minor, creator_share_bps, mode`;
    if (inserted) {
      const credited = inserted.status === "confirmed" ? await creditCreator(tx, inserted, env) : 0;
      return { id: inserted.id, status: inserted.status, created: true, credited, reversed: 0, creditUserId: inserted.credit_user_id };
    }

    const [row] = await tx<Row[]>`
      select id, status, commission_minor, currency, credit_user_id, trip_id, creator_share_minor, creator_share_bps, mode
      from commissions where partner = ${partner} and external_id = ${externalId} for update`;
    if (!row) throw new Error("commission vanished");
    return advance(tx, row, c.status, c.status === "pending" || row.status === "pending" ? { commissionMinor: c.commissionMinor, bookingMinor: c.bookingMinor ?? null } : null, env);
  });
}

/** Moves a commission forward (pending -> confirmed -> reversed; never back). Amounts may still change while pending. */
async function advance(tx: Tx, row: Row, to: CommissionStatus, amounts: { commissionMinor: number; bookingMinor: number | null } | null, env: Env): Promise<CommissionResult> {
  const base = { id: row.id, created: false, creditUserId: row.credit_user_id };
  if (RANK[to] < RANK[row.status] || (to === row.status && row.status !== "pending")) return { ...base, status: row.status, credited: 0, reversed: 0 };
  let current = row;
  if (amounts && row.status === "pending") {
    const share = row.credit_user_id ? creatorShare(amounts.commissionMinor, row.creator_share_bps || CREATOR_SHARE_BPS) : 0;
    const [u] = await tx<Row[]>`
      update commissions set commission_minor = ${amounts.commissionMinor}, booking_minor = coalesce(${amounts.bookingMinor}, booking_minor), creator_share_minor = ${share}, updated_at = now()
      where id = ${row.id}
      returning id, status, commission_minor, currency, credit_user_id, trip_id, creator_share_minor, creator_share_bps, mode`;
    if (u) current = u;
  }
  if (to === current.status) return { ...base, status: current.status, credited: 0, reversed: 0 };
  const wasConfirmed = current.status === "confirmed";
  const [moved] = await tx<Row[]>`
    update commissions set status = ${to}, updated_at = now(),
      confirmed_at = case when ${to}::text = 'confirmed' then now() else confirmed_at end,
      reversed_at = case when ${to}::text = 'reversed' then now() else reversed_at end
    where id = ${current.id}
    returning id, status, commission_minor, currency, credit_user_id, trip_id, creator_share_minor, creator_share_bps, mode`;
  if (!moved) throw new Error("commission vanished");
  if (to === "confirmed") return { ...base, status: to, credited: await creditCreator(tx, moved, env), reversed: 0 };
  // Reversed: take back what the author was credited (only if it was).
  const reversed = wasConfirmed ? await reverseCreator(tx, moved) : 0;
  return { ...base, status: to, credited: 0, reversed };
}

/** Cash creator credit: a live commission (a partner's real report, or a live checkout) once payouts are on. */
export const creatorCreditIsCash = (mode: ProviderMode, env: Env = process.env): boolean => mode === "live" && payoutsEnabled(env);

async function creditCreator(tx: Tx, row: Row, env: Env): Promise<number> {
  const share = num(row.creator_share_minor);
  if (!row.credit_user_id || share <= 0) return 0;
  const cash = creatorCreditIsCash(row.mode, env);
  const id = await appendEntry(tx, {
    userId: row.credit_user_id, kind: cash ? "creator" : "credit_demo", amountMinor: share, currency: row.currency, demo: !cash,
    idemKey: `commission:${row.id}:creator`, commissionId: row.id, tripId: row.trip_id, note: "Your share of a booking made from your trip",
  });
  if (!id) return 0;
  await notify(tx, {
    userId: row.credit_user_id, kind: "credit", tripId: row.trip_id,
    text: `Someone booked through your trip: you earned ${creditText(share, row.currency, !cash)}.`, href: "/wallet",
    data: { amountMinor: share, currency: row.currency, demo: !cash, commissionId: row.id },
  });
  return share;
}

/** Takes back exactly what was credited: the same amount, as demo or cash the way the credit was. */
async function reverseCreator(tx: Tx, row: Row): Promise<number> {
  if (!row.credit_user_id) return 0;
  const [credit] = await tx<{ amount_minor: string; currency: string; demo: boolean }[]>`
    select amount_minor, currency, demo from wallet_entries where idem_key = ${`commission:${row.id}:creator`}`;
  const share = num(credit?.amount_minor);
  if (!credit || share <= 0) return 0;
  const id = await appendEntry(tx, {
    userId: row.credit_user_id, kind: "adjustment", amountMinor: -share, currency: credit.currency, demo: credit.demo,
    idemKey: `commission:${row.id}:reversal`, commissionId: row.id, tripId: row.trip_id, note: "A booking from your trip was cancelled",
  });
  return id ? share : 0;
}

/** Moves a commission we know by id (our own checkout's) to a new status. */
export async function setCommissionStatus(db: Db, id: string, to: CommissionStatus, o: { env?: Env } = {}): Promise<CommissionResult | null> {
  if (!isUuid(id)) return null;
  return db.begin(async (tx) => {
    const [row] = await tx<Row[]>`
      select id, status, commission_minor, currency, credit_user_id, trip_id, creator_share_minor, creator_share_bps, mode from commissions where id = ${id} for update`;
    return row ? advance(tx, row, to, null, o.env ?? process.env) : null;
  });
}

/**
 * Mock bookings have no partner to report on them: they confirm themselves once their stay is over, the way a real
 * partner's report would. Sandbox and live commissions wait for the partner.
 */
export async function confirmDueMockCommissions(db: Db, o: { now?: Date; limit?: number; env?: Env } = {}): Promise<number> {
  const rows = await db<{ id: string }[]>`
    select id from commissions where status = 'pending' and mode = 'mock' and confirm_after is not null and confirm_after <= ${o.now ?? new Date()}
    order by confirm_after limit ${o.limit ?? 50}`;
  let n = 0;
  for (const r of rows) if ((await setCommissionStatus(db, r.id, "confirmed", { env: o.env }))?.status === "confirmed") n += 1;
  return n;
}
