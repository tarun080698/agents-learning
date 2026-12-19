import type { NotificationItem } from "@trip/protocol";
import { iso, isUuid, type Db } from "./db";
import { toCard, type ProfileRow } from "./profiles";

const PAGE = 30;

interface NotificationRow {
  id: string; kind: NotificationItem["kind"]; data: Record<string, unknown> | null; read_at: Date | null; created_at: Date;
  actor: ProfileRow | null; title: string | null; share_token: string | null; own_handle: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const quote = (s: string): string => `“${s.length > 90 ? `${s.slice(0, 89)}…` : s}”`;

/** The sentence a notification shows, and where tapping it goes. */
export function describe(r: Pick<NotificationRow, "kind" | "data" | "title" | "share_token" | "own_handle"> & { actorName: string | null }): { text: string; href: string | null } {
  const who = r.actorName ?? "Someone";
  const title = r.title ?? "your trip";
  const page = r.share_token ? `/share/${r.share_token}` : null;
  const d = r.data ?? {};
  switch (r.kind) {
    case "copied": return { text: `${who} copied ${title}.`, href: page };
    case "booked_copy": return { text: `${who} booked their copy of ${title}.`, href: page };
    case "new_post": return { text: `${who} shared ${title}.`, href: page };
    case "question": return { text: `${who} asked about ${title}: ${quote(str(d.body) ?? "")}`, href: page ? `${page}#questions` : null };
    case "answer": return { text: `${who} answered your question about ${title}.`, href: page ? `${page}#questions` : null };
    case "tick": return { text: str(d.text) ?? `You earned the ${d.level === "trusted_guide" ? "Trusted guide" : "Verified traveler"} tick.`, href: str(d.href) ?? (r.own_handle ? `/u/${r.own_handle}` : null) };
    case "credit": return { text: str(d.text) ?? "You earned travel credit.", href: str(d.href) ?? "/wallet" };
    case "koolee": return { text: str(d.text) ?? "Koolee can take your bags from your door to the bag drop.", href: str(d.href) };
    case "group_join": return { text: `${who} joined ${title}.`, href: str(d.href) };
    case "group_vote": return { text: str(d.text) ?? `${who} voted on ${title}.`, href: str(d.href) };
    case "price_drop": return { text: str(d.text) ?? `A price on ${title} dropped.`, href: str(d.href) };
    case "booking": return { text: str(d.text) ?? `There is news about a booking on ${title}.`, href: str(d.href) };
    case "payout": return { text: str(d.text) ?? "There is news about your payout.", href: str(d.href) ?? "/wallet" };
    case "price_lock": return { text: str(d.text) ?? `There is news about the Price Lock on ${title}.`, href: str(d.href) };
    case "plus": return { text: str(d.text) ?? "There is news about your Studio Plus membership.", href: str(d.href) };
    case "settlement": return { text: str(d.text) ?? `There is news about splitting the cost of ${title}.`, href: str(d.href) };
  }
}

/**
 * The inbox, newest first. A new-trip notice waits until the trip shows on the timeline (its created_at is the time
 * the post becomes visible), and posts by people the reader muted are left out.
 */
export async function notifications(db: Db, userId: string, cursor?: string | null): Promise<{ items: NotificationItem[]; unread: number; next: string | null }> {
  const before = cursor && /^\d{1,18}$/.test(cursor) ? cursor : null;
  const rows = await db<NotificationRow[]>`
    select n.id::text as id, n.kind, n.data, n.read_at, n.created_at,
      case when a.user_id is null then null else to_jsonb(a) end as actor,
      coalesce(p.summary->>'title', pt.summary->>'title', t.title) as title,
      coalesce(tp.share_token, t.share_token) as share_token,
      me.handle as own_handle
    from notifications n
    left join profiles a on a.user_id = n.actor_id
    left join posts p on p.id = n.post_id
    left join trips tp on tp.id = p.trip_id
    left join trips t on t.id = n.trip_id
    left join posts pt on pt.trip_id = n.trip_id
    left join profiles me on me.user_id = n.user_id
    where n.user_id = ${userId} and n.created_at <= now()
      and (p.id is null or p.status = 'published' or n.kind in ('question', 'answer'))
      and not exists (select 1 from mutes m where m.user_id = ${userId} and m.muted_id = n.actor_id and n.kind = 'new_post')
      ${before ? db`and n.id < ${before}::bigint` : db``}
    order by n.id desc limit ${PAGE + 1}`;
  const items = rows.slice(0, PAGE).map((r): NotificationItem => {
    const actor = r.actor ? toCard(r.actor) : null;
    const { text, href } = describe({ ...r, actorName: actor?.name ?? null });
    return { id: r.id, kind: r.kind, actor, text, href, createdAt: iso(r.created_at), read: r.read_at != null };
  });
  return { items, unread: await unreadCount(db, userId), next: rows.length > PAGE ? items[items.length - 1]!.id : null };
}

export async function unreadCount(db: Db, userId: string): Promise<number> {
  if (!isUuid(userId)) return 0;
  const [{ n } = { n: 0 }] = await db<{ n: number }[]>`
    select count(*)::int as n from notifications n
    where n.user_id = ${userId} and n.read_at is null and n.created_at <= now()
      and not exists (select 1 from mutes m where m.user_id = ${userId} and m.muted_id = n.actor_id and n.kind = 'new_post')`;
  return n;
}

/** Marks some notifications read, or all of them when no ids are given. */
export async function markRead(db: Db, userId: string, ids?: readonly string[] | null): Promise<number> {
  const list = (ids ?? []).filter((id) => /^\d{1,18}$/.test(id));
  if (ids && ids.length > 0 && list.length === 0) return unreadCount(db, userId);
  await db`
    update notifications set read_at = now()
    where user_id = ${userId} and read_at is null and created_at <= now() ${list.length ? db`and id in ${db(list.map((x) => BigInt(x).toString()))}` : db``}`;
  return unreadCount(db, userId);
}

/** A notification from outside the social layer (credit, Koolee): one row, with its own sentence and link. */
export async function notify(db: Db, n: { userId: string; kind: NotificationItem["kind"]; actorId?: string | null; postId?: string | null; tripId?: string | null; data?: Record<string, unknown> }): Promise<void> {
  await db`
    insert into notifications (user_id, kind, actor_id, post_id, trip_id, data)
    values (${n.userId}, ${n.kind}, ${n.actorId ?? null}, ${n.postId ?? null}, ${n.tripId ?? null}, ${db.json((n.data ?? {}) as never)})`;
}
