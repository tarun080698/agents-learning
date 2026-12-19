import { jsonb, type Sql, type Tx } from "./db";

/**
 * The notification kinds commerce sends: wallet credit, Koolee, a price drop on a watched item, checkout or booking
 * updates, payouts, Price Lock, Studio Plus and the group cost split. `data.text` and `data.href` are the sentence
 * and the link the inbox shows (the social layer's shape).
 */
export type CommerceNotice = "credit" | "koolee" | "price_drop" | "booking" | "payout" | "price_lock" | "plus" | "settlement";

const inTransaction = (db: Sql): db is Tx => typeof (db as Partial<Tx>).savepoint === "function";

/**
 * Best effort: a notification that cannot be stored (say, a database whose notification kinds are older than this
 * code) is logged and skipped, never allowed to fail a payment, a ledger entry or a sweep. Inside a transaction the
 * insert runs in a savepoint, so a refused row does not abort the rest. Returns whether it was stored.
 */
export async function notify(db: Sql, n: { userId: string; kind: CommerceNotice; tripId?: string | null; postId?: string | null; text: string; href: string | null; data?: Record<string, unknown> }): Promise<boolean> {
  const insert = (q: Sql) => q`
    insert into notifications (user_id, kind, trip_id, post_id, data)
    values (${n.userId}, ${n.kind}, ${n.tripId ?? null}, ${n.postId ?? null}, ${jsonb(q, { ...(n.data ?? {}), text: n.text, href: n.href })})`;
  try {
    if (inTransaction(db)) await db.savepoint((sp) => insert(sp));
    else await insert(db);
    return true;
  } catch (err) {
    console.error("[commerce] notification not stored", JSON.stringify({ kind: n.kind, code: (err as { code?: unknown }).code ?? null }));
    return false;
  }
}
