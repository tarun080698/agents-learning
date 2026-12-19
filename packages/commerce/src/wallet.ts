import type { WalletEntry, WalletEntryKind, WalletView } from "@trip/protocol";
import { iso, isUuid, num, type Sql } from "./db";
import { formatMoney, normCurrency } from "./money";

/*
 * The wallet: an append-only ledger (the database refuses updates and deletes). Phase 1 creator earnings and every
 * credit from a mock or sandbox order are demo credit: clearly labelled, not cash, never paid out.
 */

export const DEMO_NOTE = "Demo credit: not cash. It can't be withdrawn yet; payouts start once bookings are live.";
const CASH_NOTE = "Credit you can use on your next booking.";

export interface NewEntry {
  userId: string;
  kind: WalletEntryKind;
  /** Signed: credits are positive, adjustments that take credit back and payouts are negative. */
  amountMinor: number;
  currency: string;
  demo: boolean;
  /** Makes the entry happen once ("commission:<id>:creator", "match:<itemId>"). */
  idemKey: string;
  commissionId?: string | null;
  orderId?: string | null;
  tripId?: string | null;
  note?: string;
}

/** Appends one entry. Returns its id, or null when an entry with the same key already exists (or the amount is 0). */
export async function appendEntry(db: Sql, e: NewEntry): Promise<string | null> {
  if (!isUuid(e.userId) || !Number.isInteger(e.amountMinor) || e.amountMinor === 0) return null;
  const [row] = await db<{ id: string }[]>`
    insert into wallet_entries (user_id, kind, amount_minor, currency, demo, idem_key, commission_id, order_id, trip_id, note)
    values (${e.userId}, ${e.kind}, ${e.amountMinor}, ${normCurrency(e.currency)}, ${e.demo}, ${e.idemKey}, ${e.commissionId ?? null}, ${e.orderId ?? null}, ${e.tripId ?? null}, ${(e.note ?? "").slice(0, 300)})
    on conflict (idem_key) do nothing
    returning id::text as id`;
  return row?.id ?? null;
}

export interface Balance { currency: string; demo: boolean; minor: number }

export async function balances(db: Sql, userId: string): Promise<Balance[]> {
  if (!isUuid(userId)) return [];
  const rows = await db<{ currency: string; demo: boolean; balance_minor: string }[]>`
    select currency, demo, balance_minor from wallet_balances where user_id = ${userId} order by demo, currency`;
  return rows.map((r) => ({ currency: r.currency, demo: r.demo, minor: num(r.balance_minor) }));
}

const PAGE = 50;

export async function walletView(db: Sql, userId: string, cursor?: string | null): Promise<WalletView> {
  const before = cursor && /^\d{1,18}$/.test(cursor) ? cursor : null;
  const rows = isUuid(userId) ? await db<{ id: string; kind: WalletEntryKind; amount_minor: string; currency: string; demo: boolean; note: string; trip_id: string | null; created_at: Date }[]>`
    select id::text as id, kind, amount_minor, currency, demo, note, trip_id, created_at from wallet_entries
    where user_id = ${userId} ${before ? db`and id < ${before}::bigint` : db``}
    order by id desc limit ${PAGE + 1}` : [];
  const entries: WalletEntry[] = rows.slice(0, PAGE).map((r) => ({
    id: r.id, kind: r.kind, amount: { minor: num(r.amount_minor), currency: r.currency }, demo: r.demo, note: r.note, tripId: r.trip_id, createdAt: iso(r.created_at),
  }));
  const bal = await balances(db, userId);
  return {
    balances: bal.filter((b) => b.minor !== 0).map((b) => ({ amount: { minor: b.minor, currency: b.currency }, demo: b.demo })),
    entries,
    next: rows.length > PAGE ? entries[entries.length - 1]!.id : null,
    note: bal.some((b) => !b.demo && b.minor !== 0) ? CASH_NOTE : DEMO_NOTE,
  };
}

/** "$4.18 in demo credit". */
export const creditText = (minor: number, currency: string, demo: boolean): string => `${formatMoney(minor, currency)} in ${demo ? "demo " : ""}credit`;
