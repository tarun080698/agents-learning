import { SocialError, iso, isUuid, type Db } from "./db";
import { toCard, type ProfileRow } from "./profiles";
import type { ProfileCard } from "@trip/protocol";

export const REPORT_REASONS = ["spam", "fake", "unsafe", "offensive", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** Distinct reports from established accounts that take a post down until someone looks at it. */
const AUTO_HIDE_AT = 3;

export async function reportPost(db: Db, args: { userId: string; postId: string; reason: ReportReason; note?: string }): Promise<void> {
  if (!isUuid(args.postId)) throw new SocialError("not_found", "That trip is not here any more.", 404);
  if (!REPORT_REASONS.includes(args.reason)) throw new SocialError("bad_reason", "Pick a reason.");
  const note = (args.note ?? "").trim().slice(0, 500);
  const [post] = await db<{ author_id: string; status: string }[]>`select author_id, status from posts where id = ${args.postId}`;
  if (!post || post.status === "removed") throw new SocialError("not_found", "That trip is not here any more.", 404);
  if (post.author_id === args.userId) throw new SocialError("own_post", "You cannot report your own trip.");
  await db.begin(async (tx) => {
    await tx`
      insert into reports (post_id, reporter_id, reason, note) values (${args.postId}, ${args.userId}, ${args.reason}, ${note})
      on conflict (post_id, reporter_id) do update set reason = excluded.reason, note = excluded.note, status = 'open', created_at = now(), resolved_at = null`;
    // Only accounts older than a week count toward the automatic hold, so a burst of new accounts cannot take a trip down.
    const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`
      select count(*)::int as n from reports r join auth.users u on u.id = r.reporter_id
      where r.post_id = ${args.postId} and r.status = 'open' and u.created_at <= now() - interval '7 days'`;
    if (n >= AUTO_HIDE_AT) await tx`update posts set status = 'hidden', updated_at = now() where id = ${args.postId} and status = 'published'`;
  });
}

export interface ReportGroup {
  id: string; postId: string; shareToken: string | null; title: string; author: ProfileCard; status: string;
  reasons: Record<string, number>; reason: string; detail: string; count: number; createdAt: string;
}

/** Open reports, one row per post, most reported first. */
export async function openReports(db: Db, limit = 100): Promise<ReportGroup[]> {
  const rows = await db<{ post_id: string; share_token: string | null; summary: { title?: string } | null; status: string; author: ProfileRow; reasons: Record<string, number>; latest_reason: string; latest_note: string; n: number; first_at: Date }[]>`
    select r.post_id, t.share_token, p.summary, p.status, to_jsonb(pr) as author,
      (select jsonb_object_agg(reason, c) from (select reason, count(*)::int as c from reports where post_id = r.post_id and status = 'open' group by reason) x) as reasons,
      (array_agg(r.reason order by r.created_at desc))[1] as latest_reason,
      (array_agg(r.note order by r.created_at desc))[1] as latest_note,
      count(*)::int as n, min(r.created_at) as first_at
    from reports r join posts p on p.id = r.post_id join trips t on t.id = p.trip_id join profiles pr on pr.user_id = p.author_id
    where r.status = 'open'
    group by r.post_id, p.id, t.id, pr.user_id
    order by n desc, first_at asc
    limit ${limit}`;
  return rows.map((r) => ({
    id: r.post_id, postId: r.post_id, shareToken: r.share_token, title: r.summary?.title ?? "Trip", author: toCard(r.author), status: r.status,
    reasons: r.reasons ?? {}, reason: r.latest_reason, detail: r.latest_note, count: r.n, createdAt: iso(r.first_at),
  }));
}

/**
 * A moderator's call on a reported post: "hide" upholds the reports and takes the post down (the author still sees
 * it); "dismiss" clears them and puts back a post the automatic hold took down.
 */
export async function resolveReports(db: Db, args: { postId: string; action: "hide" | "dismiss" }): Promise<void> {
  if (!isUuid(args.postId)) throw new SocialError("not_found", "That post does not exist.", 404);
  await db.begin(async (tx) => {
    if (args.action === "hide") {
      await tx`update reports set status = 'upheld', resolved_at = now() where post_id = ${args.postId} and status = 'open'`;
      await tx`update posts set status = 'hidden', updated_at = now() where id = ${args.postId} and status in ('published', 'hidden')`;
    } else {
      await tx`update reports set status = 'dismissed', resolved_at = now() where post_id = ${args.postId} and status = 'open'`;
      await tx`
        update posts set status = 'published', updated_at = now()
        where id = ${args.postId} and status = 'hidden' and published_at is not null
          and not exists (select 1 from reports where post_id = ${args.postId} and status = 'upheld')`;
    }
  });
}
