import { randomBytes } from "node:crypto";
import type { Profile, ProfileCard } from "@trip/protocol";
import { SocialError, iso, isUuid, type Db } from "./db";
import { HANDLE, handleFrom, isReservedHandle, nameFrom } from "./text";

export interface ProfileRow {
  user_id: string; handle: string; display_name: string; bio: string; home_airport: string | null; avatar_path: string | null;
  tick: ProfileCard["tick"]; tick_reason: string | null; demo: boolean; created_at: Date | string; updated_at?: Date | string;
}

/** The app URL an avatar is served from (cache-busted by its last change). */
export const avatarUrl = (userId: string, path: string | null, version?: string | Date | null): string | null =>
  path ? `/api/media/avatar/${userId}${version ? `?v=${encodeURIComponent(new Date(version).getTime().toString(36))}` : ""}` : null;

export function toCard(r: ProfileRow): ProfileCard {
  return {
    userId: r.user_id, handle: r.handle, name: r.display_name, avatar: avatarUrl(r.user_id, r.avatar_path, r.updated_at ?? null),
    tick: r.tick ?? null, tickReason: r.tick_reason ?? null, homeAirport: r.home_airport ?? null, demo: Boolean(r.demo),
  };
}

export async function profileRow(db: Db, userId: string): Promise<ProfileRow | null> {
  if (!isUuid(userId)) return null;
  const rows = await db<ProfileRow[]>`select * from profiles where user_id = ${userId}`;
  return rows[0] ?? null;
}

/**
 * The traveler's profile, created on first use with a handle made from their email (made unique with a suffix).
 * Guests (anonymous sessions) have no profile: posting, starring and being followed need an account.
 */
export async function ensureProfile(db: Db, user: { id: string; email: string | null; isGuest: boolean }): Promise<ProfileCard> {
  if (user.isGuest) throw new SocialError("guest", "Create an account to get a profile. Your trips come with you.", 403);
  const found = await profileRow(db, user.id);
  if (found) return toCard(found);
  const base = handleFrom(user.email ?? "traveler");
  for (let attempt = 0; attempt < 12; attempt++) {
    const suffix = attempt === 0 ? "" : attempt < 6 ? String(attempt + 1) : randomBytes(2).toString("hex");
    const handle = `${base.slice(0, 24 - suffix.length)}${suffix}`;
    if (!HANDLE.test(handle) || isReservedHandle(handle)) continue;
    const rows = await db<ProfileRow[]>`
      insert into profiles (user_id, handle, display_name) values (${user.id}, ${handle}, ${nameFrom(base)})
      on conflict do nothing returning *`;
    if (rows[0]) return toCard(rows[0]);
    const mine = await profileRow(db, user.id);
    if (mine) return toCard(mine);
  }
  throw new SocialError("handle", "A profile could not be created. Try again.", 409);
}

export async function cardsFor(db: Db, ids: readonly string[]): Promise<Map<string, ProfileCard>> {
  const list = [...new Set(ids.filter(isUuid))];
  if (list.length === 0) return new Map();
  const rows = await db<ProfileRow[]>`select * from profiles where user_id in ${db(list)}`;
  return new Map(rows.map((r) => [r.user_id, toCard(r)]));
}

export interface ProfilePatch { handle?: string; name?: string; bio?: string; homeAirport?: string | null }

export async function updateProfile(db: Db, userId: string, patch: ProfilePatch): Promise<ProfileCard> {
  const current = await profileRow(db, userId);
  if (!current) throw new SocialError("no_profile", "There is no profile to change.", 404);
  const handle = patch.handle === undefined ? current.handle : patch.handle.trim().toLowerCase().replace(/^@/, "");
  if (!HANDLE.test(handle)) throw new SocialError("handle", "Handles are 3 to 24 letters, numbers or underscores.");
  if (handle !== current.handle && isReservedHandle(handle)) throw new SocialError("handle", "That handle is reserved. Pick another.");
  const name = patch.name === undefined ? current.display_name : patch.name.trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 60) throw new SocialError("name", "Your name needs 1 to 60 characters.");
  const bio = patch.bio === undefined ? current.bio : patch.bio.trim();
  if (bio.length > 280) throw new SocialError("bio", "Keep the bio under 280 characters.");
  const airport = patch.homeAirport === undefined ? current.home_airport : patch.homeAirport ? patch.homeAirport.trim().toUpperCase() : null;
  if (airport != null && !/^[A-Z]{3}$/.test(airport)) throw new SocialError("airport", "Use the three-letter airport code, like JFK.");
  try {
    const rows = await db<ProfileRow[]>`
      update profiles set handle = ${handle}, display_name = ${name}, bio = ${bio}, home_airport = ${airport}, updated_at = now()
      where user_id = ${userId} returning *`;
    return toCard(rows[0]!);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "23505") throw new SocialError("handle_taken", "That handle is taken. Pick another.", 409);
    throw err;
  }
}

export async function setAvatarPath(db: Db, userId: string, path: string | null): Promise<string | null> {
  const rows = await db<{ avatar_path: string | null }[]>`
    update profiles p set avatar_path = ${path}, updated_at = now() from (select avatar_path as old from profiles where user_id = ${userId}) o
    where p.user_id = ${userId} returning o.old as avatar_path`;
  return rows[0]?.avatar_path ?? null;
}

/** A public profile with its counts, and what the viewer's relationship to it is. */
export async function profileByHandle(db: Db, handle: string, viewerId: string | null): Promise<Profile | null> {
  const h = handle.trim().toLowerCase().replace(/^@/, "");
  if (!HANDLE.test(h)) return null;
  const viewer = isUuid(viewerId) ? viewerId : null;
  const rows = await db<(ProfileRow & { trips: number; stars: number; copies: number; booked_copies: number; followers: number; following: number; viewer_follows: boolean; viewer_muted: boolean })[]>`
    select p.*,
      (select count(*)::int from posts x where x.author_id = p.user_id and x.status = 'published' and x.visible_from <= now()) as trips,
      (select count(*)::int from stars s where s.receiver_id = p.user_id) as stars,
      (select count(*)::int from trip_forks f where f.author_id = p.user_id and f.counts and f.locked_at is not null) as copies,
      (select count(*)::int from trip_forks f where f.author_id = p.user_id and f.counts and f.booked_at is not null) as booked_copies,
      (select count(*)::int from follows f where f.followee_id = p.user_id) as followers,
      (select count(*)::int from follows f where f.follower_id = p.user_id) as following,
      exists (select 1 from follows f where f.follower_id = ${viewer}::uuid and f.followee_id = p.user_id) as viewer_follows,
      exists (select 1 from mutes m where m.user_id = ${viewer}::uuid and m.muted_id = p.user_id) as viewer_muted
    from profiles p where p.handle = ${h}`;
  const r = rows[0];
  if (!r) return null;
  return {
    ...toCard(r), bio: r.bio, createdAt: iso(r.created_at),
    stats: { trips: r.trips, stars: r.stars, copies: r.copies, bookedCopies: r.booked_copies, followers: r.followers, following: r.following },
    viewer: { self: viewer === r.user_id, following: r.viewer_follows, muted: r.viewer_muted, signedIn: viewer != null },
  };
}

/** Muting removes the follow and keeps a later copy from following again. The star stays: it is history. */
export async function mute(db: Db, userId: string, mutedId: string): Promise<void> {
  if (!isUuid(mutedId) || userId === mutedId) throw new SocialError("bad_target", "You cannot mute that account.");
  await db.begin(async (tx) => {
    await tx`insert into mutes (user_id, muted_id) values (${userId}, ${mutedId}) on conflict do nothing`;
    await tx`delete from follows where follower_id = ${userId} and followee_id = ${mutedId}`;
  });
}

/** Unmuting does not follow again: the next copy of one of their trips does. */
export async function unmute(db: Db, userId: string, mutedId: string): Promise<void> {
  if (!isUuid(mutedId)) return;
  await db`delete from mutes where user_id = ${userId} and muted_id = ${mutedId}`;
}

/** Who someone follows or is followed by (people come from copying, so this is "starred" and "starred by"). */
export async function people(db: Db, userId: string, which: "followers" | "following", limit = 60): Promise<ProfileCard[]> {
  const rows = which === "followers"
    ? await db<ProfileRow[]>`select p.* from follows f join profiles p on p.user_id = f.follower_id where f.followee_id = ${userId} order by f.created_at desc limit ${limit}`
    : await db<ProfileRow[]>`select p.* from follows f join profiles p on p.user_id = f.followee_id where f.follower_id = ${userId} order by f.created_at desc limit ${limit}`;
  return rows.map(toCard);
}
