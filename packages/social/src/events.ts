import { z } from "zod";
import { isUuid, type Db } from "./db";

/*
 * Taps and shares that the roadmap's cheap tests count: "Copy this trip" taps on a trip page (test 1: 8% of visitors
 * tap Copy) and story card or route reel shares (test 5: 20 shares bring 5 or more copies).
 */

export const SocialEventKind = z.enum(["copy_tap", "share", "download", "link_copy"]);
export type SocialEventKind = z.infer<typeof SocialEventKind>;

/** What the share kit made: a 9:16 story card or a route reel. */
export const ShareChannel = z.enum(["card", "reel"]);
export type ShareChannel = z.infer<typeof ShareChannel>;

/** How a visitor reached the trip they copied: a story card link or a route reel link. */
export const CopyVia = z.enum(["story", "reel"]);
export type CopyVia = z.infer<typeof CopyVia>;

/** The body of POST /api/posts/{id}/event: a copy tap has no channel, every share-kit action has one. */
export const SocialEventBody = z
  .object({ kind: SocialEventKind, channel: ShareChannel.optional() })
  .refine((e) => (e.kind === "copy_tap") === (e.channel === undefined), { message: "A copy tap has no channel; a share needs one." });
export type SocialEventBody = z.infer<typeof SocialEventBody>;

/** The link a share-kit action should carry, so a copy made from it can be traced back to the share. */
export const viaFor = (channel: ShareChannel): CopyVia => (channel === "card" ? "story" : "reel");

/**
 * Records one tap or share on a published post and says whether it counted. A copy tap counts from anyone but the
 * author, signed in or not. Shares, downloads and link copies count only from the author, whose share kit it is.
 */
export async function recordSocialEvent(db: Db, e: SocialEventBody & { postId: string; userId: string | null }): Promise<boolean> {
  if (!isUuid(e.postId)) return false;
  const [post] = await db<{ author_id: string }[]>`select author_id from posts where id = ${e.postId} and status = 'published'`;
  if (!post) return false;
  if (e.kind === "copy_tap" ? e.userId === post.author_id : e.userId !== post.author_id) return false;
  await db`insert into social_events (kind, channel, post_id, user_id) values (${e.kind}, ${e.channel ?? null}, ${e.postId}, ${e.userId})`;
  return true;
}

/** Marks a copy as reached through a story card or route reel link. Only a copy the caller owns, and only once. */
export async function markCopyVia(db: Db, forkTripId: string, forkerId: string, via: CopyVia): Promise<boolean> {
  if (!isUuid(forkTripId)) return false;
  const rows = await db`update trip_forks set via = ${via} where fork_trip_id = ${forkTripId} and forker_id = ${forkerId} and via is null returning 1`;
  return rows.length > 0;
}
