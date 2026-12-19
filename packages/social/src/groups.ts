import { randomBytes } from "node:crypto";
import type { GroupMember, GroupRole, GroupState, GroupTally, ProfileCard } from "@trip/protocol";
import { SocialError, iso, isUuid, type Db } from "./db";
import { toCard, type ProfileRow } from "./profiles";

/** Group size, organizer included. Bigger groups plan by committee and never lock. */
export const GROUP_MAX = 12;

const TARGET = /^(duel|slot):[A-Za-z0-9:_\-]{1,100}$/;

export async function roleOf(db: Db, tripId: string, userId: string): Promise<GroupRole | null> {
  if (!isUuid(tripId) || !isUuid(userId)) return null;
  const [r] = await db<{ owner: boolean; member: boolean }[]>`
    select t.owner_id = ${userId} as owner,
      exists (select 1 from trip_members m where m.trip_id = t.id and m.user_id = ${userId}) as member
    from trips t where t.id = ${tripId} and t.status <> 'archived'`;
  if (!r) return null;
  return r.owner ? "organizer" : r.member ? "member" : null;
}

async function requireRole(db: Db, tripId: string, userId: string, need: GroupRole | "any"): Promise<GroupRole> {
  const role = await roleOf(db, tripId, userId);
  if (!role || (need === "organizer" && role !== "organizer")) throw new SocialError("not_found", "That trip is not here.", 404);
  return role;
}

async function ownerOf(db: Db, tripId: string): Promise<string> {
  const [t] = await db<{ owner_id: string }[]>`select owner_id from trips where id = ${tripId}`;
  if (!t) throw new SocialError("not_found", "That trip is not here.", 404);
  return t.owner_id;
}

/**
 * How many travelers the organizer's trips may hold: their plan's group size (Studio Plus, decided outside this
 * package), never more than GROUP_MAX. Without it, GROUP_MAX.
 */
export type GroupLimit = (organizerId: string) => Promise<number>;
const sizeFor = async (limit: GroupLimit | undefined, organizerId: string): Promise<number> => {
  if (!limit) return GROUP_MAX;
  const n = await limit(organizerId).catch(() => GROUP_MAX);
  return Number.isInteger(n) && n >= 2 ? Math.min(n, GROUP_MAX) : GROUP_MAX;
};

/** The organizer's invite link: the open one when there is one, else a new one (valid 14 days, up to the group size). */
export async function createInvite(db: Db, args: { userId: string; tripId: string; origin?: string; limit?: GroupLimit }): Promise<NonNullable<GroupState["invite"]>> {
  await requireRole(db, args.tripId, args.userId, "organizer");
  await db`insert into trip_members (trip_id, user_id, role) values (${args.tripId}, ${args.userId}, 'organizer') on conflict do nothing`;
  const [open] = await db<{ token: string; expires_at: Date; uses: number; max_uses: number }[]>`
    select token, expires_at, uses, max_uses from trip_invites
    where trip_id = ${args.tripId} and revoked_at is null and expires_at > now() and uses < max_uses
    order by created_at desc limit 1`;
  const row = open ?? (await db<{ token: string; expires_at: Date; uses: number; max_uses: number }[]>`
    insert into trip_invites (token, trip_id, created_by, max_uses) values (${randomBytes(18).toString("base64url")}, ${args.tripId}, ${args.userId}, ${(await sizeFor(args.limit, args.userId)) - 1})
    returning token, expires_at, uses, max_uses`)[0]!;
  return { token: row.token, url: `${args.origin ?? ""}/join/${row.token}`, expiresAt: iso(row.expires_at), usesLeft: Math.max(0, row.max_uses - row.uses) };
}

export async function revokeInvites(db: Db, args: { userId: string; tripId: string }): Promise<void> {
  await requireRole(db, args.tripId, args.userId, "organizer");
  await db`update trip_invites set revoked_at = now() where trip_id = ${args.tripId} and revoked_at is null`;
}

/** What an invite leads to, for the join page (no membership needed). */
export async function invitePreview(db: Db, token: string): Promise<{ tripId: string; title: string; organizer: ProfileCard | null; members: number; open: boolean } | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [r] = await db<{ trip_id: string; title: string; organizer: ProfileRow | null; members: number; open: boolean }[]>`
    select i.trip_id, t.title, case when pr.user_id is null then null else to_jsonb(pr) end as organizer,
      (select count(*)::int from trip_members m where m.trip_id = i.trip_id) as members,
      (i.revoked_at is null and i.expires_at > now() and i.uses < i.max_uses and t.status <> 'archived') as open
    from trip_invites i join trips t on t.id = i.trip_id left join profiles pr on pr.user_id = t.owner_id
    where i.token = ${token}`;
  return r ? { tripId: r.trip_id, title: r.title, organizer: r.organizer ? toCard(r.organizer) : null, members: Math.max(1, r.members), open: r.open } : null;
}

/** Joins the trip behind an invite. Joining twice is fine; the organizer hears about a new member. */
export async function joinGroup(db: Db, args: { userId: string; token: string; limit?: GroupLimit }): Promise<{ tripId: string }> {
  const preview = await invitePreview(db, args.token);
  if (!preview) throw new SocialError("not_found", "This invite does not lead anywhere.", 404);
  const owner = await ownerOf(db, preview.tripId);
  if (owner === args.userId) return { tripId: preview.tripId };
  const already = await db`select 1 from trip_members where trip_id = ${preview.tripId} and user_id = ${args.userId}`;
  if (already.length) return { tripId: preview.tripId };
  if (!preview.open) throw new SocialError("closed", "This invite has expired. Ask for a new link.", 410);
  const max = await sizeFor(args.limit, owner);
  await db.begin(async (tx) => {
    await tx`insert into trip_members (trip_id, user_id, role) values (${preview.tripId}, ${owner}, 'organizer') on conflict do nothing`;
    const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`select count(*)::int as n from trip_members where trip_id = ${preview.tripId}`;
    if (n >= max) throw new SocialError("full", `This trip already has ${max} travelers.`, 409);
    const [used] = await tx<{ token: string }[]>`
      update trip_invites set uses = uses + 1 where token = ${args.token} and uses < max_uses and revoked_at is null and expires_at > now() returning token`;
    if (!used) throw new SocialError("closed", "This invite has expired. Ask for a new link.", 410);
    await tx`insert into trip_members (trip_id, user_id, role, invited_by) values (${preview.tripId}, ${args.userId}, 'member', ${owner}) on conflict do nothing`;
    await tx`insert into notifications (user_id, kind, actor_id, trip_id, data) values (${owner}, 'group_join', ${args.userId}, ${preview.tripId}, ${tx.json({ href: `/trips/${preview.tripId}` })})`;
  });
  return { tripId: preview.tripId };
}

/** A member leaves, or the organizer removes someone. The organizer cannot leave their own trip. */
export async function removeMember(db: Db, args: { userId: string; tripId: string; memberId: string }): Promise<void> {
  const role = await requireRole(db, args.tripId, args.userId, "any");
  if (args.memberId !== args.userId && role !== "organizer") throw new SocialError("forbidden", "Only the organizer can remove someone.", 403);
  if ((await ownerOf(db, args.tripId)) === args.memberId) throw new SocialError("organizer", "The organizer stays with the trip.", 400);
  await db.begin(async (tx) => {
    await tx`delete from trip_members where trip_id = ${args.tripId} and user_id = ${args.memberId}`;
    await tx`delete from trip_votes where trip_id = ${args.tripId} and user_id = ${args.memberId}`;
  });
}

export async function setShare(db: Db, args: { userId: string; tripId: string; memberId: string; weight: number }): Promise<void> {
  await requireRole(db, args.tripId, args.userId, "organizer");
  if (!Number.isFinite(args.weight) || args.weight < 0 || args.weight > 100) throw new SocialError("bad_share", "A share is between 0 and 100.");
  await db`insert into trip_members (trip_id, user_id, role) values (${args.tripId}, ${args.userId}, 'organizer') on conflict do nothing`;
  const r = await db`update trip_members set share_weight = ${Math.round(args.weight * 1000) / 1000} where trip_id = ${args.tripId} and user_id = ${args.memberId} returning 1`;
  if (r.length === 0) throw new SocialError("not_found", "They are not on this trip.", 404);
}

/** Checks that a vote names something open on this trip: a taste duel card, or one of a slot's proposed options. */
async function validTarget(db: Db, tripId: string, target: string, choice: string): Promise<boolean> {
  if (!TARGET.test(target)) return false;
  const [kind, id] = [target.slice(0, target.indexOf(":")), target.slice(target.indexOf(":") + 1)];
  if (kind === "duel") {
    if (choice !== "a" && choice !== "b") return false;
    if (!isUuid(id)) return false;
    const r = await db`select 1 from cards where id = ${id} and trip_id = ${tripId} and type = 'duel'`;
    return r.length > 0;
  }
  if (!isUuid(choice)) return false;
  const r = await db`select 1 from options where id = ${choice} and trip_id = ${tripId} and slot_id = ${id} and status in ('proposed', 'chosen')`;
  return r.length > 0;
}

/** One vote per member and question; voting again changes it. The organizer hears about the first vote of each member per hour at most. */
export async function castVote(db: Db, args: { userId: string; tripId: string; target: string; choice: string }): Promise<GroupTally[]> {
  const role = await requireRole(db, args.tripId, args.userId, "any");
  if (!(await validTarget(db, args.tripId, args.target, args.choice))) throw new SocialError("bad_vote", "That choice is not open any more.", 409);
  const owner = await ownerOf(db, args.tripId);
  await db.begin(async (tx) => {
    await tx`
      insert into trip_votes (trip_id, user_id, target, choice) values (${args.tripId}, ${args.userId}, ${args.target}, ${args.choice})
      on conflict (trip_id, user_id, target) do update set choice = excluded.choice, updated_at = now()`;
    if (role === "member") {
      await tx`
        insert into notifications (user_id, kind, actor_id, trip_id, data)
        select ${owner}, 'group_vote', ${args.userId}, ${args.tripId}, ${tx.json({ href: `/trips/${args.tripId}` })}
        where not exists (select 1 from notifications where user_id = ${owner} and kind = 'group_vote' and actor_id = ${args.userId} and trip_id = ${args.tripId} and created_at > now() - interval '1 hour')`;
    }
  });
  return tallies(db, args.tripId, args.userId);
}

export async function clearVote(db: Db, args: { userId: string; tripId: string; target: string }): Promise<GroupTally[]> {
  await requireRole(db, args.tripId, args.userId, "any");
  await db`delete from trip_votes where trip_id = ${args.tripId} and user_id = ${args.userId} and target = ${args.target}`;
  return tallies(db, args.tripId, args.userId);
}

export async function tallies(db: Db, tripId: string, viewer: string): Promise<GroupTally[]> {
  const rows = await db<{ target: string; choice: string; user_id: string; voter: ProfileRow | null }[]>`
    select v.target, v.choice, v.user_id, case when pr.user_id is null then null else to_jsonb(pr) end as voter
    from trip_votes v left join profiles pr on pr.user_id = v.user_id
    where v.trip_id = ${tripId} order by v.created_at`;
  const by = new Map<string, GroupTally>();
  for (const r of rows) {
    const t = by.get(r.target) ?? { target: r.target, counts: {}, voters: {}, mine: null };
    t.counts[r.choice] = (t.counts[r.choice] ?? 0) + 1;
    if (r.voter) (t.voters[r.choice] ??= []).push(toCard(r.voter));
    if (r.user_id === viewer) t.mine = r.choice;
    by.set(r.target, t);
  }
  return [...by.values()];
}

/** The group page: members, the organizer's invite, and every tally. Null for anyone not on the trip. */
export async function groupFor(db: Db, tripId: string, viewer: string, origin = "", limit?: GroupLimit): Promise<GroupState | null> {
  const role = await roleOf(db, tripId, viewer);
  if (!role) return null;
  const [trip] = await db<{ title: string; status: string; owner_id: string }[]>`select title, status, owner_id from trips where id = ${tripId}`;
  if (!trip) return null;
  const rows = await db<{ user_id: string; role: GroupRole; share_weight: string; joined_at: Date; profile: ProfileRow | null }[]>`
    select m.user_id, m.role, m.share_weight, m.joined_at, case when pr.user_id is null then null else to_jsonb(pr) end as profile
    from trip_members m left join profiles pr on pr.user_id = m.user_id
    where m.trip_id = ${tripId} order by (m.role = 'organizer') desc, m.joined_at`;
  const members: GroupMember[] = rows.flatMap((r) => (r.profile ? [{ profile: toCard(r.profile), role: r.role, shareWeight: Number(r.share_weight), joinedAt: iso(r.joined_at) }] : []));
  let invite: GroupState["invite"] = null;
  if (role === "organizer") {
    const [open] = await db<{ token: string; expires_at: Date; uses: number; max_uses: number }[]>`
      select token, expires_at, uses, max_uses from trip_invites
      where trip_id = ${tripId} and revoked_at is null and expires_at > now() and uses < max_uses order by created_at desc limit 1`;
    if (open) invite = { token: open.token, url: `${origin}/join/${open.token}`, expiresAt: iso(open.expires_at), usesLeft: open.max_uses - open.uses };
  }
  return { tripId, title: trip.title, status: trip.status, you: { userId: viewer, role }, members, invite, tallies: await tallies(db, tripId, viewer), maxMembers: await sizeFor(limit, trip.owner_id) };
}

/** Trips the traveler joined as a member (their own trips are listed elsewhere). */
export async function groupTrips(db: Db, userId: string): Promise<{ tripId: string; title: string; status: string; organizer: ProfileCard | null; members: number }[]> {
  const rows = await db<{ trip_id: string; title: string; status: string; organizer: ProfileRow | null; members: number }[]>`
    select t.id as trip_id, t.title, t.status, case when pr.user_id is null then null else to_jsonb(pr) end as organizer,
      (select count(*)::int from trip_members x where x.trip_id = t.id) as members
    from trip_members m join trips t on t.id = m.trip_id left join profiles pr on pr.user_id = t.owner_id
    where m.user_id = ${userId} and m.role = 'member' and t.status <> 'archived'
    order by t.updated_at desc limit 50`;
  return rows.map((r) => ({ tripId: r.trip_id, title: r.title, status: r.status, organizer: r.organizer ? toCard(r.organizer) : null, members: r.members }));
}

/**
 * Splits a total (in minor units) by share weight. Shares are whole minor units; what rounding leaves over goes to
 * the organizer (listed first), so the parts always add up to the total.
 */
export function splitCost(totalMinor: number, members: readonly { userId: string; weight: number; organizer?: boolean }[]): { userId: string; amountMinor: number }[] {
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
