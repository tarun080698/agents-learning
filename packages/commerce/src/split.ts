import type { GroupShare, GroupSplit, OrderStatus, SettleRequest, SettlementStatus } from "@trip/protocol";
import { CommerceError, iso, isoOrNull, isUuid, num, type Db, type Sql } from "./db";
import { formatMoney } from "./money";
import { notify } from "./notify";

/*
 * The group cost split (Phase 4). On a group trip (trip_members), the organizer pays the whole order at checkout and
 * each traveler's share is recorded: who owes the organizer what. Trip Studio never moves money between travelers
 * (that would be money transmission): members settle up with the organizer directly, mark their share paid, and the
 * organizer confirms it.
 */

export const SPLIT_NOTE = "Trip Studio doesn't move money between travelers. The organizer paid for everyone: settle up with them directly (cash, a bank transfer or a payments app), then mark your share paid.";

/** Shares by weight, rounded down; what is left over goes to the organizer. The same rule as @trip/social's splitCost. */
export function splitShares(totalMinor: number, members: readonly { userId: string; weight: number; organizer?: boolean }[]): { userId: string; amountMinor: number }[] {
  const list = members.filter((m) => m.weight > 0);
  if (list.length === 0 || totalMinor <= 0) return members.map((m) => ({ userId: m.userId, amountMinor: 0 }));
  const sum = list.reduce((a, m) => a + m.weight, 0);
  const parts = members.map((m) => ({ userId: m.userId, amountMinor: m.weight > 0 ? Math.floor((totalMinor * m.weight) / sum) : 0 }));
  const left = totalMinor - parts.reduce((a, p) => a + p.amountMinor, 0);
  const lead = members.findIndex((m) => m.organizer && m.weight > 0);
  const target = lead >= 0 ? lead : members.findIndex((m) => m.weight > 0);
  parts[target]!.amountMinor += left;
  return parts;
}

interface Member { user_id: string; role: "organizer" | "member"; share_weight: string }
interface ShareRow {
  order_id: string; user_id: string; trip_id: string | null; role: "organizer" | "member"; weight: string; amount_minor: string; currency: string; status: SettlementStatus;
  marked_at: Date | null; confirmed_at: Date | null; created_at: Date; display_name: string | null; handle: string | null;
}
interface OrderRow { id: string; trip_id: string | null; user_id: string | null; status: OrderStatus; currency: string; charge_minor: string; captured_minor: string; refunded_minor: string; created_at: Date }

/** What the organizer paid and kept paying: the capture, less refunds after it (refunded_minor also counts what was released unpaid). */
export function netPaid(o: Pick<OrderRow, "charge_minor" | "captured_minor" | "refunded_minor">): number {
  const captured = num(o.captured_minor);
  const released = Math.max(0, num(o.charge_minor) - captured);
  return Math.max(0, captured - Math.max(0, num(o.refunded_minor) - released));
}
const PAID: ReadonlySet<OrderStatus> = new Set<OrderStatus>(["confirmed", "partial"]);

async function tripTitle(db: Sql, tripId: string | null): Promise<string> {
  if (!tripId) return "your trip";
  const [t] = await db<{ title: string }[]>`select title from trips where id = ${tripId}`;
  return t?.title || "your trip";
}

async function nameOf(db: Sql, userId: string): Promise<string> {
  const [p] = await db<{ display_name: string }[]>`select display_name from profiles where user_id = ${userId}`;
  return p?.display_name || "A traveler";
}

/**
 * Records the split of a paid order on a group trip (two or more travelers). Once per order; returns how many shares
 * were written (0 when the trip is not a group trip or the order already has its split).
 */
export async function recordSplit(db: Sql, a: { orderId: string; tripId: string | null; organizerId: string; totalMinor: number; currency: string; notifyMembers?: boolean }): Promise<number> {
  if (!a.tripId || a.totalMinor <= 0) return 0;
  const members = await db<Member[]>`select user_id, role, share_weight from trip_members where trip_id = ${a.tripId} order by (role = 'organizer') desc, joined_at, user_id`;
  const list = members.map((m) => ({ userId: m.user_id, weight: Number(m.share_weight), organizer: m.user_id === a.organizerId }));
  if (!list.some((m) => m.organizer)) list.unshift({ userId: a.organizerId, weight: 1, organizer: true });
  if (list.length < 2) return 0;
  const shares = splitShares(a.totalMinor, list);
  let written = 0;
  for (const s of shares) {
    const m = list.find((x) => x.userId === s.userId)!;
    const organizer = m.organizer;
    const [row] = await db`
      insert into group_settlements (order_id, user_id, trip_id, role, weight, amount_minor, currency, status)
      values (${a.orderId}, ${s.userId}, ${a.tripId}, ${organizer ? "organizer" : "member"}, ${m.weight}, ${s.amountMinor}, ${a.currency},
              ${organizer ? "organizer" : s.amountMinor > 0 ? "owed" : "waived"})
      on conflict (order_id, user_id) do nothing returning user_id`;
    if (row) written += 1;
  }
  if (written > 0 && a.notifyMembers !== false) {
    const title = await tripTitle(db, a.tripId);
    const organizer = await nameOf(db, a.organizerId);
    for (const s of shares) {
      if (s.userId === a.organizerId || s.amountMinor <= 0) continue;
      await notify(db, {
        userId: s.userId, kind: "settlement", tripId: a.tripId,
        text: `${organizer} booked ${title}. Your share is ${formatMoney(s.amountMinor, a.currency)}: pay ${organizer} back directly, then mark it paid.`,
        href: `/trips/${a.tripId}?split=${a.orderId}`, data: { orderId: a.orderId, amountMinor: s.amountMinor, currency: a.currency },
      });
    }
  }
  return written;
}

/**
 * After a cancellation: the shares follow what the organizer still paid. Nothing left: every share is void. Less: the
 * amounts are split again by the same weights (statuses stay; a confirmed share stays confirmed).
 */
export async function resplit(db: Sql, a: { orderId: string; netMinor: number }): Promise<void> {
  if (a.netMinor <= 0) {
    await db`update group_settlements set status = 'void', updated_at = now() where order_id = ${a.orderId} and status <> 'void'`;
    return;
  }
  const rows = await db<ShareRow[]>`select * from group_settlements where order_id = ${a.orderId} and status <> 'void' order by (role = 'organizer') desc, user_id`;
  if (rows.length === 0) return;
  const shares = splitShares(a.netMinor, rows.map((r) => ({ userId: r.user_id, weight: Number(r.weight), organizer: r.role === "organizer" })));
  for (const s of shares) await db`update group_settlements set amount_minor = ${s.amountMinor}, updated_at = now() where order_id = ${a.orderId} and user_id = ${s.userId}`;
}

async function sharesOf(db: Sql, orderId: string): Promise<ShareRow[]> {
  return db<ShareRow[]>`
    select g.*, p.display_name, p.handle from group_settlements g left join profiles p on p.user_id = g.user_id
    where g.order_id = ${orderId} order by (g.role = 'organizer') desc, g.created_at, g.user_id`;
}

function splitView(o: OrderRow, rows: ShareRow[], viewer: string): GroupSplit {
  const shares: GroupShare[] = rows.map((r) => ({
    userId: r.user_id, name: r.display_name, handle: r.handle, role: r.role, weight: Number(r.weight), amount: { minor: num(r.amount_minor), currency: r.currency },
    status: r.status, markedAt: isoOrNull(r.marked_at), confirmedAt: isoOrNull(r.confirmed_at),
  }));
  const outstanding = rows.filter((r) => r.status === "owed" || r.status === "marked_paid").reduce((s, r) => s + num(r.amount_minor), 0);
  return {
    orderId: o.id, tripId: o.trip_id, orderStatus: o.status, total: { minor: netPaid(o), currency: o.currency }, shares,
    you: { userId: viewer, role: viewer === o.user_id ? "organizer" : "member" },
    outstanding: { minor: outstanding, currency: o.currency }, note: SPLIT_NOTE, createdAt: iso(rows[0]?.created_at ?? o.created_at),
  };
}

async function canSee(db: Sql, o: OrderRow, viewer: string): Promise<boolean> {
  if (viewer === o.user_id) return true;
  const [s] = await db`select 1 from group_settlements where order_id = ${o.id} and user_id = ${viewer}`;
  return !!s;
}

/**
 * The splits of a group trip's paid orders, for the organizer and every member. A paid order from before the split
 * existed gets its split now (without notifications). Not a member: 404.
 */
export async function tripSplits(db: Db, a: { tripId: string; userId: string }): Promise<GroupSplit[]> {
  if (!isUuid(a.tripId) || !isUuid(a.userId)) throw new CommerceError("not_found", "Trip not found.", 404);
  const [trip] = await db<{ owner_id: string }[]>`select owner_id from trips where id = ${a.tripId}`;
  const [member] = await db`select 1 from trip_members where trip_id = ${a.tripId} and user_id = ${a.userId}`;
  if (!trip || (trip.owner_id !== a.userId && !member)) throw new CommerceError("not_found", "Trip not found.", 404);
  const orders = await db<OrderRow[]>`
    select id, trip_id, user_id, status, currency, charge_minor, captured_minor, refunded_minor, created_at from orders
    where trip_id = ${a.tripId} and (status in ('confirmed', 'partial') or exists (select 1 from group_settlements g where g.order_id = orders.id))
    order by created_at desc limit 20`;
  const out: GroupSplit[] = [];
  for (const o of orders) {
    let rows = await sharesOf(db, o.id);
    if (rows.length === 0 && PAID.has(o.status) && o.user_id) {
      await recordSplit(db, { orderId: o.id, tripId: o.trip_id, organizerId: o.user_id, totalMinor: netPaid(o), currency: o.currency, notifyMembers: false });
      rows = await sharesOf(db, o.id);
    }
    if (rows.length === 0 || !(await canSee(db, o, a.userId))) continue;
    out.push(splitView(o, rows, a.userId));
  }
  return out;
}

/**
 * Marks a share. A member: "paid" / "unpaid" for their own share. The organizer: "confirm", "waive" or "reopen" for a
 * member's share. Returns the order's split.
 */
export async function settleShare(db: Db, a: { orderId: string; userId: string; request: SettleRequest }): Promise<GroupSplit> {
  if (!isUuid(a.orderId) || !isUuid(a.userId)) throw new CommerceError("not_found", "Order not found.", 404);
  const [o] = await db<OrderRow[]>`select id, trip_id, user_id, status, currency, charge_minor, captured_minor, refunded_minor, created_at from orders where id = ${a.orderId}`;
  if (!o || !(await canSee(db, o, a.userId))) throw new CommerceError("not_found", "Order not found.", 404);
  const organizer = o.user_id === a.userId;
  const { action } = a.request;
  const target = a.request.userId ?? a.userId;
  if (!isUuid(target)) throw new CommerceError("bad_request", "That traveler is not part of this split.");
  const memberAction = action === "paid" || action === "unpaid";
  if (memberAction && target !== a.userId) throw new CommerceError("forbidden", "You can only mark your own share.", 403);
  if (!memberAction && !organizer) throw new CommerceError("forbidden", "Only the organizer can do that.", 403);

  const [share] = await db<ShareRow[]>`select * from group_settlements where order_id = ${o.id} and user_id = ${target}`;
  if (!share || share.role !== "member") throw new CommerceError("bad_request", "That traveler has no share to settle in this order.");
  const from: Record<SettleRequest["action"], SettlementStatus[]> = {
    paid: ["owed"], unpaid: ["marked_paid"], confirm: ["owed", "marked_paid"], waive: ["owed", "marked_paid"], reopen: ["confirmed", "waived", "marked_paid"],
  };
  if (share.status === "void") throw new CommerceError("bad_state", "This booking was cancelled: nothing is owed.", 409);
  const to: SettlementStatus = action === "paid" ? "marked_paid" : action === "confirm" ? "confirmed" : action === "waive" ? "waived" : "owed";
  if (share.status !== to) {
    if (!from[action].includes(share.status)) throw new CommerceError("bad_state", `This share is ${share.status.replace("_", " ")} already.`, 409);
    await db`
      update group_settlements set status = ${to}, updated_at = now(),
        marked_at = case when ${to}::text = 'marked_paid' then now() when ${to}::text = 'owed' then null else marked_at end,
        confirmed_at = case when ${to}::text = 'confirmed' then now() when ${to}::text = 'owed' then null else confirmed_at end
      where order_id = ${o.id} and user_id = ${target}`;
    const amount = formatMoney(num(share.amount_minor), share.currency);
    const title = await tripTitle(db, o.trip_id);
    const href = o.trip_id ? `/trips/${o.trip_id}?split=${o.id}` : null;
    if (action === "paid" && o.user_id) {
      await notify(db, { userId: o.user_id, kind: "settlement", tripId: o.trip_id, text: `${await nameOf(db, target)} says they paid you back ${amount} for ${title}. Confirm it when you have it.`, href, data: { orderId: o.id, userId: target, status: to } });
    } else if (action === "confirm" || action === "waive") {
      const who = o.user_id ? await nameOf(db, o.user_id) : "The organizer";
      await notify(db, { userId: target, kind: "settlement", tripId: o.trip_id, text: action === "confirm" ? `${who} confirmed your ${amount} share of ${title} is settled.` : `${who} let your ${amount} share of ${title} go: you owe nothing.`, href, data: { orderId: o.id, status: to } });
    }
  }
  return splitView(o, await sharesOf(db, o.id), a.userId);
}
