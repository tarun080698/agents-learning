import type { Dossier, FeedItem, Moment, PostDetail, PostDraft, PostMedia, PostPatch, PostSummary, ProfileCard, SpendLine, VerifiedLevel } from "@trip/protocol";
import { Moment as MomentZ, PostPatch as PostPatchZ, PostSummary as PostSummaryZ, SpendLine as SpendLineZ } from "@trip/protocol";
import { z } from "zod";
import { SocialError, iso, isUuid, jsonb, type Db, type Frag } from "./db";
import { profileRow, toCard, type ProfileRow } from "./profiles";
import { buildSummary, cleanTitle, destinationKeyOf, draftCaption, draftChangeNotes, draftMoments, originOf, verifiedLevel, type DebriefAnswers } from "./summary";

const LOCKED = new Set(["ready", "booked", "traveling", "completed"]);

/** One post row with everything a card needs: author, counts, media and what the viewer did with it. */
export interface PostRow {
  id: string; trip_id: string; author_id: string; status: PostDetail["status"]; caption: string; moments: unknown; change_notes: string; spend: unknown;
  summary: unknown; verified: VerifiedLevel; visible_from: Date | null; published_at: Date | null; earns: boolean; views: number; demo: boolean;
  origin_airport: string | null; destination_key: string | null; created_at: Date; updated_at: Date; show_spent?: boolean | null;
  share_token: string | null; forked_from: string | null;
  copies: number; booked_copies: number; saves_n: number; questions_n: number; media: unknown;
  viewer_saved: boolean; viewer_copied: boolean; viewer_follows: boolean; on_wishlist: boolean;
  author: ProfileRow;
}

/**
 * The shared select for posts, as a fragment: every column of the post plus its share token, counts, media and what
 * the viewer did with it. Counts only copies that count toward stars (locked, not a self-copy, not a fresh or guest
 * account). `viewer` may be null.
 */
export function postSelect(db: Db, viewer: string | null, where: Frag): Frag {
  const v = isUuid(viewer) ? viewer : null;
  return db`
    select p.*, t.share_token, t.forked_from,
      (select count(*)::int from trip_forks f where f.source_trip_id = p.trip_id and f.counts and f.locked_at is not null) as copies,
      (select count(*)::int from trip_forks f where f.source_trip_id = p.trip_id and f.counts and f.booked_at is not null) as booked_copies,
      (select count(*)::int from saves s where s.post_id = p.id) as saves_n,
      (select count(*)::int from post_questions q where q.post_id = p.id and q.status <> 'hidden') as questions_n,
      coalesce((select jsonb_agg(to_jsonb(m) order by m.ord, m.created_at) from post_media m where m.post_id = p.id), '[]'::jsonb) as media,
      exists (select 1 from saves s where s.post_id = p.id and s.user_id = ${v}::uuid) as viewer_saved,
      exists (select 1 from trip_forks f where f.source_trip_id = p.trip_id and f.forker_id = ${v}::uuid) as viewer_copied,
      exists (select 1 from follows f where f.follower_id = ${v}::uuid and f.followee_id = p.author_id) as viewer_follows,
      exists (select 1 from wishlist w where w.user_id = ${v}::uuid and w.destination_key = p.destination_key) as on_wishlist,
      to_jsonb(pr) as author
    from posts p
    join trips t on t.id = p.trip_id
    join profiles pr on pr.user_id = p.author_id
    where ${where}`;
}

export function postRows(db: Db, viewer: string | null, where: Frag, order: Frag, limit: number, offset = 0): Promise<PostRow[]> {
  return db<PostRow[]>`${postSelect(db, viewer, where)} order by ${order} limit ${limit} offset ${offset}` as unknown as Promise<PostRow[]>;
}

/** Published and visible now, and not by someone the viewer muted. */
export const liveWhere = (db: Db, viewer: string | null): Frag => {
  const v = isUuid(viewer) ? viewer : null;
  return db`p.status = 'published' and p.visible_from <= now() and not exists (select 1 from mutes m where m.user_id = ${v}::uuid and m.muted_id = p.author_id)`;
};

/** iframe sources we build ourselves from an ID; anything else stored in the row is not rendered. */
const SAFE_FRAME = /^https:\/\/(www\.youtube-nocookie\.com\/embed\/[\w-]{6,20}|www\.tiktok\.com\/embed\/v2\/\d{6,25}|www\.instagram\.com\/(p|reel)\/[\w-]{5,40}\/embed)(\/|\?[\w=&.-]*)?$/;

interface MediaRow { id: string; kind: PostMedia["kind"]; path: string | null; url: string | null; provider: string | null; embed: Record<string, unknown> | null; alt: string; width: number | null; height: number | null; duration_ms: number | null; day_index: number | null; created_at: string }

export function toMedia(raw: unknown): PostMedia[] {
  const list = Array.isArray(raw) ? (raw as MediaRow[]) : [];
  return list.map((m) => ({
    id: m.id,
    kind: m.kind,
    src: m.kind === "embed" ? null : `/api/media/${m.id}`,
    alt: m.alt ?? "",
    width: m.width ?? null,
    height: m.height ?? null,
    durationMs: m.duration_ms ?? null,
    dayIndex: m.day_index ?? null,
    url: m.url ?? null,
    provider: m.kind === "embed" ? ((["instagram", "tiktok", "youtube"].includes(m.provider ?? "") ? m.provider : "link") as PostMedia["provider"]) : null,
    embed: m.kind === "embed" && m.embed ? {
      title: typeof m.embed.title === "string" ? m.embed.title : null,
      author: typeof m.embed.author === "string" ? m.embed.author : null,
      // The third party's thumbnail is fetched by our server, so nothing loads from them before the reader taps.
      thumbnail: typeof m.embed.thumbnail === "string" && m.embed.thumbnail ? `/api/media/${m.id}/thumb` : null,
      frame: typeof m.embed.frame === "string" && SAFE_FRAME.test(m.embed.frame) ? m.embed.frame : null,
    } : null,
  }));
}

const parseList = <T>(schema: z.ZodType<T>, raw: unknown): T[] => (Array.isArray(raw) ? raw.flatMap((x) => { const r = schema.safeParse(x); return r.success ? [r.data] : []; }) : []);
const parseSummary = (raw: unknown): PostSummary => {
  const r = PostSummaryZ.safeParse(raw);
  // Posts stored before titles were cleaned still carry the date suffix: clean on the way out too.
  if (r.success) return { ...r.data, title: cleanTitle(r.data.title) };
  return { title: "Trip", destination: "Trip", country: null, start: null, end: null, nights: 0, days: [], travelers: { adults: 1, children: 0 }, origin: null, way: null, bases: [], path: [], cost: { currency: "USD", total: 0, perPerson: 0, spentPerPerson: null, unpriced: 0 }, cover: null, photos: [], highlights: [], pace: null };
};

function reasonFor(r: PostRow, viewerAirports: readonly string[]): string | null {
  if (r.viewer_follows) return "From someone you starred";
  if (r.origin_airport && viewerAirports.includes(r.origin_airport)) return `From ${r.origin_airport}`;
  if (r.on_wishlist) return "On your wishlist";
  if (r.booked_copies > 0) return `Booked by ${r.booked_copies} ${r.booked_copies === 1 ? "copier" : "copiers"}`;
  return null;
}

/** `viewerAirports`: the viewer's airport and the others serving the same city (a JFK traveler sees "From EWR" too). */
export function toFeedItem(r: PostRow, viewer: string | null, viewerAirports: string | readonly string[] | null = null): FeedItem {
  const airports = viewerAirports == null ? [] : typeof viewerAirports === "string" ? [viewerAirports] : viewerAirports;
  return {
    id: r.id,
    shareToken: r.share_token ?? "",
    author: toCard(r.author),
    caption: r.caption,
    moments: parseList(MomentZ, r.moments),
    verified: r.verified,
    summary: parseSummary(r.summary),
    media: toMedia(r.media),
    stats: { copies: r.copies, bookedCopies: r.booked_copies, saves: r.saves_n, views: r.views, questions: r.questions_n },
    visibleFrom: iso(r.visible_from ?? r.created_at),
    earns: r.earns,
    demo: r.demo,
    viewer: { saved: r.viewer_saved, self: viewer === r.author_id, copied: r.viewer_copied },
    reason: viewer === r.author_id ? null : reasonFor(r, airports),
  };
}

/* ------------------------------------------------------------------ */
/* Drafting, editing and publishing                                     */
/* ------------------------------------------------------------------ */

/** When "after I'm home" makes a post visible: the morning after the trip ends, or now if it already has. */
export function homeAt(d: Pick<Dossier, "brief" | "status">, now = new Date()): Date {
  if (d.status === "completed") return now;
  const end = d.brief.dates.end ?? d.brief.dates.start;
  if (!end) return now;
  const after = new Date(`${end}T00:00:00Z`);
  after.setUTCDate(after.getUTCDate() + 1);
  return after > now ? after : now;
}

export async function ownedPost(db: Db, userId: string, postId: string): Promise<PostRow> {
  if (!isUuid(postId)) throw new SocialError("not_found", "That post does not exist.", 404);
  const rows = await postRows(db, userId, db`p.id = ${postId}`, db`p.created_at`, 1);
  const r = rows[0];
  if (!r || r.author_id !== userId) throw new SocialError("not_found", "That post does not exist.", 404);
  return r;
}

export function toDraft(r: PostRow): PostDraft {
  const visible = r.visible_from ? iso(r.visible_from) : null;
  const publishWhen: PostDraft["publishWhen"] = (r.summary as { publishWhen?: string } | null)?.publishWhen === "now" ? "now" : "home";
  return {
    id: r.id, tripId: r.trip_id, status: r.status, caption: r.caption, moments: parseList(MomentZ, r.moments), changeNotes: r.change_notes,
    spend: parseList(SpendLineZ, r.spend), media: toMedia(r.media), summary: parseSummary(r.summary), verified: r.verified,
    publishWhen, visibleFrom: visible, earns: r.earns, shareToken: r.share_token, author: toCard(r.author),
  };
}

/** The summary as stored: the feed card plus the author's "publish when" choice. */
const storedSummary = (summary: PostSummary, publishWhen: PostDraft["publishWhen"]): PostSummary & { publishWhen: string } => ({ ...summary, publishWhen });

/**
 * The composer's post for a locked trip: drafted from the trip and the debrief the first time, then kept. Each
 * call refreshes what comes from the trip (the card, the verified level) and keeps everything the author wrote.
 */
export async function draftForTrip(db: Db, args: { userId: string; tripId: string; dossier: Dossier; debrief: DebriefAnswers | null; earns?: boolean }): Promise<PostDraft> {
  const d = args.dossier;
  if (!d.status || !LOCKED.has(d.status)) throw new SocialError("not_locked", "Lock the plan first: a post is a whole trip.", 409);
  const author = await profileRow(db, args.userId);
  if (!author) throw new SocialError("no_profile", "Create your profile first.", 409);
  const existing = await db<{ id: string; spend: unknown; summary: unknown }[]>`select id, spend, summary from posts where trip_id = ${args.tripId}`;
  const verified = verifiedLevel(d);
  const origin = originOf(d);
  const destKey = destinationKeyOf(d);
  if (existing[0]) {
    const spend = parseList(SpendLineZ, existing[0].spend);
    const when = (existing[0].summary as { publishWhen?: string } | null)?.publishWhen === "now" ? "now" : "home";
    const summary = buildSummary(d, { spend });
    await db`update posts set summary = ${jsonb(db, storedSummary(summary, when))}, verified = ${verified}, origin_airport = ${origin}, destination = ${summary.destination}, destination_key = ${destKey}, updated_at = now() where id = ${existing[0].id}`;
    return toDraft(await ownedPost(db, args.userId, existing[0].id));
  }
  const summary = buildSummary(d);
  const rows = await db<{ id: string }[]>`
    insert into posts (trip_id, author_id, caption, moments, change_notes, summary, verified, origin_airport, destination, destination_key, earns)
    values (${args.tripId}, ${args.userId}, ${draftCaption(d, args.debrief)}, ${jsonb(db, draftMoments(d, args.debrief))}, ${draftChangeNotes(args.debrief)},
      ${jsonb(db, storedSummary(summary, "home"))}, ${verified}, ${origin}, ${summary.destination}, ${destKey}, ${args.earns ?? true})
    on conflict (trip_id) do update set updated_at = now()
    returning id`;
  return toDraft(await ownedPost(db, args.userId, rows[0]!.id));
}

export async function getDraft(db: Db, userId: string, postId: string): Promise<PostDraft> {
  return toDraft(await ownedPost(db, userId, postId));
}

export async function draftByTrip(db: Db, userId: string, tripId: string): Promise<PostDraft | null> {
  if (!isUuid(tripId)) return null;
  const rows = await postRows(db, userId, db`p.trip_id = ${tripId} and p.author_id = ${userId}`, db`p.created_at`, 1);
  return rows[0] ? toDraft(rows[0]) : null;
}

/** The author's edits. What comes from the trip (the card, the level) is never edited by hand. */
export async function updatePost(db: Db, args: { userId: string; postId: string; patch: PostPatch; dossier?: Dossier | null }): Promise<PostDraft> {
  const parsed = PostPatchZ.safeParse(args.patch);
  if (!parsed.success) throw new SocialError("invalid", parsed.error.issues[0]?.message ?? "That change does not fit the post.");
  const p = parsed.data;
  const current = await ownedPost(db, args.userId, args.postId);
  if (current.status === "removed") throw new SocialError("removed", "This post was removed.", 409);
  const caption = p.caption?.trim() ?? current.caption;
  const moments: Moment[] = p.moments ?? parseList(MomentZ, current.moments);
  const notes = p.changeNotes?.trim() ?? current.change_notes;
  const spend: SpendLine[] = p.spend ?? parseList(SpendLineZ, current.spend);
  const draft = toDraft(current);
  const when = p.publishWhen ?? draft.publishWhen;
  const earns = p.earns ?? current.earns;
  const summary = args.dossier ? buildSummary(args.dossier, { spend }) : draft.summary;
  await db.begin(async (tx) => {
    await tx`
      update posts set caption = ${caption}, moments = ${jsonb(tx, moments)}, change_notes = ${notes}, spend = ${jsonb(tx, spend)},
        summary = ${jsonb(tx, storedSummary(summary, when))}, earns = ${earns}, updated_at = now()
      where id = ${args.postId}`;
    if (p.mediaOrder) {
      for (const [i, id] of p.mediaOrder.entries()) if (isUuid(id)) await tx`update post_media set ord = ${i} where id = ${id} and post_id = ${args.postId}`;
    }
    if (p.mediaAlt) {
      for (const [id, alt] of Object.entries(p.mediaAlt)) if (isUuid(id)) await tx`update post_media set alt = ${alt.trim()} where id = ${id} and post_id = ${args.postId}`;
    }
  });
  return toDraft(await ownedPost(db, args.userId, args.postId));
}

/**
 * Publishes: the card is rebuilt from the trip as it is now, and the post becomes visible at once or (the default)
 * the morning after the trip ends. People who starred the author hear about it when it becomes visible.
 */
export async function publishPost(db: Db, args: { userId: string; postId: string; dossier: Dossier }): Promise<PostDraft> {
  const current = await ownedPost(db, args.userId, args.postId);
  if (current.status === "removed" || current.status === "hidden") throw new SocialError("hidden", "This post cannot be published.", 409);
  const d = args.dossier;
  if (!d.status || !LOCKED.has(d.status)) throw new SocialError("not_locked", "Lock the plan first.", 409);
  if (!current.share_token) throw new SocialError("no_link", "This trip has no public page yet. Lock it again to make one.", 409);
  const draft = toDraft(current);
  const summary = buildSummary(d, { spend: draft.spend });
  const visible = draft.publishWhen === "now" ? new Date() : homeAt(d);
  const verified = verifiedLevel(d);
  await db.begin(async (tx) => {
    await tx`
      update posts set status = 'published', summary = ${jsonb(tx, storedSummary(summary, draft.publishWhen))}, verified = ${verified},
        origin_airport = ${originOf(d)}, destination = ${summary.destination}, destination_key = ${destinationKeyOf(d)},
        visible_from = ${visible}, published_at = coalesce(published_at, now()), updated_at = now()
      where id = ${args.postId}`;
    // Only the first time: re-publishing after an edit is not news.
    if (current.published_at == null) {
      await tx`
        insert into notifications (user_id, kind, actor_id, post_id, created_at)
        select f.follower_id, 'new_post', ${args.userId}, ${args.postId}, ${visible}
          from follows f where f.followee_id = ${args.userId}
          limit 5000`;
    }
  });
  return toDraft(await ownedPost(db, args.userId, args.postId));
}

export async function unpublishPost(db: Db, args: { userId: string; postId: string }): Promise<PostDraft> {
  await ownedPost(db, args.userId, args.postId);
  await db`update posts set status = 'draft', updated_at = now() where id = ${args.postId} and status = 'published'`;
  await db`delete from notifications where post_id = ${args.postId} and kind = 'new_post' and created_at > now()`;
  return getDraft(db, args.userId, args.postId);
}

export async function deletePost(db: Db, args: { userId: string; postId: string }): Promise<{ paths: string[] }> {
  await ownedPost(db, args.userId, args.postId);
  const media = await db<{ path: string | null }[]>`select path from post_media where post_id = ${args.postId}`;
  await db`delete from posts where id = ${args.postId} and author_id = ${args.userId}`;
  return { paths: media.flatMap((m) => (m.path ? [m.path] : [])) };
}

/* ------------------------------------------------------------------ */
/* Reading                                                              */
/* ------------------------------------------------------------------ */

/**
 * The post behind a public trip page. Anyone sees a published, visible post; its author also sees it before then
 * (a preview), and nobody sees a hidden or removed one except its author.
 */
export async function postForShareToken(db: Db, token: string, viewer: string | null): Promise<PostDetail | null> {
  if (!token || token.length > 200) return null;
  const v = isUuid(viewer) ? viewer : null;
  const rows = await postRows(db, v, db`t.share_token = ${token} and ((p.status = 'published' and p.visible_from <= now()) or p.author_id = ${v}::uuid)`, db`p.created_at`, 1);
  const r = rows[0];
  if (!r) return null;
  return detailOf(db, r, v);
}

export async function postById(db: Db, postId: string, viewer: string | null): Promise<PostDetail | null> {
  if (!isUuid(postId)) return null;
  const v = isUuid(viewer) ? viewer : null;
  const rows = await postRows(db, v, db`p.id = ${postId} and ((p.status = 'published' and p.visible_from <= now()) or p.author_id = ${v}::uuid)`, db`p.created_at`, 1);
  return rows[0] ? detailOf(db, rows[0], v) : null;
}

async function detailOf(db: Db, r: PostRow, viewer: string | null): Promise<PostDetail> {
  let lineage: PostDetail["lineage"] = null;
  if (r.forked_from) {
    const src = await db<{ title: string; share_token: string | null; handle: string | null; visible: boolean }[]>`
      select t.title, t.share_token, pr.handle,
        exists (select 1 from posts x where x.trip_id = t.id and x.status = 'published' and x.visible_from <= now()) as visible
      from trips t left join profiles pr on pr.user_id = t.owner_id where t.id = ${r.forked_from}`;
    const s = src[0];
    // The original is named, and linked only when its own post is public.
    if (s) lineage = { handle: s.visible ? s.handle : null, title: s.title, shareToken: s.visible ? s.share_token : null };
  }
  return { ...toFeedItem(r, viewer), status: r.status, changeNotes: r.change_notes, spend: parseList(SpendLineZ, r.spend), lineage };
}

/** An author's published trips (their profile grid). The author also sees drafts and scheduled posts. */
export async function postsByAuthor(db: Db, authorId: string, viewer: string | null, o: { limit?: number; offset?: number } = {}): Promise<FeedItem[]> {
  const v = isUuid(viewer) ? viewer : null;
  const self = v === authorId;
  const where = self ? db`p.author_id = ${authorId} and p.status in ('published', 'draft')` : db`p.author_id = ${authorId} and p.status = 'published' and p.visible_from <= now()`;
  const rows = await postRows(db, v, where, db`coalesce(p.visible_from, p.created_at) desc, p.id desc`, Math.min(o.limit ?? 30, 60), o.offset ?? 0);
  return rows.map((r) => toFeedItem(r, v));
}

export async function savedPosts(db: Db, userId: string, o: { limit?: number; offset?: number } = {}): Promise<FeedItem[]> {
  const rows = await postRows(db, userId, db`${liveWhere(db, userId)} and exists (select 1 from saves s where s.post_id = p.id and s.user_id = ${userId})`, db`p.visible_from desc, p.id desc`, Math.min(o.limit ?? 30, 60), o.offset ?? 0);
  return rows.map((r) => toFeedItem(r, userId));
}

/** Other published trips to the same place (the "more trips like this" row on a trip page). */
export async function moreLikeThis(db: Db, postId: string, viewer: string | null, limit = 6): Promise<FeedItem[]> {
  if (!isUuid(postId)) return [];
  const rows = await postRows(db, viewer, db`${liveWhere(db, viewer)} and p.id <> ${postId} and p.destination_key = (select destination_key from posts where id = ${postId})`, db`p.visible_from desc`, limit);
  return rows.map((r) => toFeedItem(r, viewer));
}

export async function toggleSave(db: Db, userId: string, postId: string): Promise<{ saved: boolean }> {
  if (!isUuid(postId)) throw new SocialError("not_found", "That post does not exist.", 404);
  const live = await db`select 1 from posts where id = ${postId} and status = 'published'`;
  if (live.length === 0) throw new SocialError("not_found", "That post does not exist.", 404);
  const removed = await db`delete from saves where user_id = ${userId} and post_id = ${postId} returning 1`;
  if (removed.length > 0) return { saved: false };
  await db`insert into saves (user_id, post_id) values (${userId}, ${postId}) on conflict do nothing`;
  return { saved: true };
}

export async function addView(db: Db, postId: string): Promise<void> {
  if (!isUuid(postId)) return;
  await db`update posts set views = views + 1 where id = ${postId} and status = 'published'`;
}

/** The profile card of whoever wrote a post (used by API routes that need the author alone). */
export async function authorOf(db: Db, postId: string): Promise<ProfileCard | null> {
  if (!isUuid(postId)) return null;
  const rows = await db<ProfileRow[]>`select pr.* from posts p join profiles pr on pr.user_id = p.author_id where p.id = ${postId}`;
  return rows[0] ? toCard(rows[0]) : null;
}

export { PostSummaryZ };
