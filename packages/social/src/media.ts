import type { PostMedia } from "@trip/protocol";
import { SocialError, isUuid, jsonb, type Db } from "./db";
import { resolveEmbed, type EmbedFetchOptions, type ResolvedEmbed } from "./embed";
import { ownedPost, toMedia } from "./posts";
import { avatarUrl, profileRow, setAvatarPath } from "./profiles";
import { isMediaPath, mimeForPath } from "./storage";

export const MAX_MEDIA_PER_POST = 20;
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

const SERVABLE = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime", "video/webm"]);
const notFound = () => new SocialError("not_found", "That post does not exist.", 404);
const full = () => new SocialError("media_full", `A post holds up to ${MAX_MEDIA_PER_POST} photos, clips and links.`, 409);

function cleanAlt(alt: string | null | undefined): string {
  const a = (alt ?? "").trim().replace(/\s+/g, " ");
  if (a.length > 300) throw new SocialError("alt", "Keep the description under 300 characters.");
  return a;
}

function cleanDay(day: number | null | undefined): number | null {
  if (day == null) return null;
  if (!Number.isInteger(day) || day < 0 || day > 400) throw new SocialError("day", "That day is not part of the trip.");
  return day;
}

const dim = (n: number | null | undefined): number | null => (n != null && Number.isInteger(n) && n > 0 && n < 100_000 ? n : null);

/** Checked before an upload, so a post that cannot take more never costs a storage write. */
export async function assertCanAddMedia(db: Db, userId: string, postId: string): Promise<void> {
  const post = await ownedPost(db, userId, postId);
  if (post.status === "removed") throw new SocialError("removed", "This post was removed.", 409);
  if (Array.isArray(post.media) && post.media.length >= MAX_MEDIA_PER_POST) throw full();
}

interface NewMedia {
  kind: PostMedia["kind"]; path: string | null; url: string | null; provider: string | null; embed: Record<string, unknown> | null;
  mime: string | null; alt: string; width: number | null; height: number | null; durationMs: number | null; dayIndex: number | null;
}

/** Inserts at the end of the post's media, with the post row locked so two uploads cannot both take slot 20. */
async function insertMedia(db: Db, userId: string, postId: string, m: NewMedia): Promise<PostMedia> {
  const row = await db.begin(async (tx) => {
    const post = await tx<{ status: string }[]>`select status from posts where id = ${postId} and author_id = ${userId} for update`;
    if (!post[0]) throw notFound();
    if (post[0].status === "removed") throw new SocialError("removed", "This post was removed.", 409);
    const [stat] = await tx<{ n: number; next: number }[]>`select count(*)::int as n, coalesce(max(ord) + 1, 0)::int as next from post_media where post_id = ${postId}`;
    if ((stat?.n ?? 0) >= MAX_MEDIA_PER_POST) throw full();
    if (m.kind === "embed" && m.url) {
      const dup = await tx`select 1 from post_media where post_id = ${postId} and kind = 'embed' and url = ${m.url}`;
      if (dup.length > 0) throw new SocialError("duplicate", "That link is already on this post.", 409);
    }
    const rows = await tx`
      insert into post_media (post_id, kind, path, url, provider, embed, mime, alt, width, height, duration_ms, day_index, ord)
      values (${postId}, ${m.kind}, ${m.path}, ${m.url}, ${m.provider}, ${m.embed ? jsonb(tx, m.embed) : null}, ${m.mime}, ${m.alt},
        ${m.width}, ${m.height}, ${m.durationMs}, ${m.dayIndex}, ${stat?.next ?? 0})
      returning *`;
    return rows[0];
  });
  const media = toMedia([row])[0];
  if (!media) throw new SocialError("media_failed", "That could not be added. Try again.", 500);
  return media;
}

/** A stored photo or clip (already scrubbed and uploaded) added to the end of the author's post. */
export async function addMedia(db: Db, args: {
  userId: string; postId: string; kind: "image" | "video"; path: string; mime: string;
  alt?: string | null; dayIndex?: number | null; width?: number | null; height?: number | null; durationMs?: number | null;
}): Promise<PostMedia> {
  await ownedPost(db, args.userId, args.postId);
  if (!isMediaPath(args.path) || !args.path.startsWith(`posts/${args.postId.toLowerCase()}/`)) throw new SocialError("bad_path", "That file could not be added.", 400);
  return insertMedia(db, args.userId, args.postId, {
    kind: args.kind, path: args.path, url: null, provider: null, embed: null, mime: args.mime, alt: cleanAlt(args.alt),
    width: dim(args.width), height: dim(args.height), durationMs: args.durationMs != null && args.durationMs > 0 ? Math.round(args.durationMs) : null,
    dayIndex: cleanDay(args.dayIndex),
  });
}

/**
 * A pasted Instagram, TikTok or YouTube link, embedded (never copied). The ID and iframe source are kept with the
 * oEmbed title so the reader's page can build its click-to-load facade without asking the provider again.
 */
export async function addEmbed(db: Db, args: {
  userId: string; postId: string; link: ResolvedEmbed; alt?: string | null; dayIndex?: number | null;
  /** Set by an account import (never by a pasted link), so a data-deletion request can find what it brought in. */
  imported?: { from: "instagram"; igUser: string; igScoped: string | null; media: string };
}): Promise<PostMedia> {
  await ownedPost(db, args.userId, args.postId);
  const l = args.link;
  return insertMedia(db, args.userId, args.postId, {
    kind: "embed", path: null, url: l.url, provider: l.provider, mime: null, alt: cleanAlt(args.alt), width: null, height: null, durationMs: null,
    dayIndex: cleanDay(args.dayIndex),
    embed: {
      title: l.info.title, author: l.info.author, thumbnail: l.info.thumbnail, id: l.id, frame: l.iframeSrc, pasted: l.pasted,
      ...(args.imported ? { imported: args.imported } : {}),
    },
  });
}

/** Removes one item from the author's post. Returns the stored file to delete (null for an embed). */
export async function removeMedia(db: Db, args: { userId: string; postId: string; mediaId: string }): Promise<{ path: string | null }> {
  await ownedPost(db, args.userId, args.postId);
  if (!isUuid(args.mediaId)) throw new SocialError("not_found", "That photo is not on this post.", 404);
  const rows = await db<{ path: string | null }[]>`delete from post_media where id = ${args.mediaId} and post_id = ${args.postId} returning path`;
  if (!rows[0]) throw new SocialError("not_found", "That photo is not on this post.", 404);
  return { path: rows[0].path };
}

export interface ServableMedia { path: string; mime: string; kind: "image" | "video"; /** Anyone may see it (the post is live). */ visible: boolean }

/**
 * A photo or clip the viewer may load: anyone's when its post is published and visible, otherwise only the author's
 * (drafts, scheduled, hidden and removed posts). Null when it does not exist or the viewer may not see it.
 */
export async function mediaForServe(db: Db, mediaId: string, viewer: string | null): Promise<ServableMedia | null> {
  if (!isUuid(mediaId)) return null;
  const v = isUuid(viewer) ? viewer : null;
  const rows = await db<{ path: string; mime: string | null; kind: "image" | "video"; visible: boolean; mine: boolean }[]>`
    select m.path, m.mime, m.kind,
      coalesce(p.status = 'published' and p.visible_from <= now(), false) as visible,
      coalesce(p.author_id = ${v}::uuid, false) as mine
    from post_media m join posts p on p.id = m.post_id
    where m.id = ${mediaId} and m.kind in ('image', 'video') and m.path is not null`;
  const r = rows[0];
  if (!r || !isMediaPath(r.path) || (!r.visible && !r.mine)) return null;
  return { path: r.path, mime: r.mime && SERVABLE.has(r.mime) ? r.mime : mimeForPath(r.path), kind: r.kind, visible: r.visible };
}

/** Points the profile at a newly stored avatar. Returns the new URL and the file it replaced (to delete). */
export async function setAvatar(db: Db, userId: string, path: string): Promise<{ avatarUrl: string | null; previous: string | null }> {
  if (!isMediaPath(path) || !path.startsWith(`avatars/${userId.toLowerCase()}/`)) throw new SocialError("bad_path", "That photo could not be used.", 400);
  if (!(await profileRow(db, userId))) throw new SocialError("no_profile", "Create your profile first.", 409);
  const previous = await setAvatarPath(db, userId, path);
  const row = await profileRow(db, userId);
  return { avatarUrl: row ? avatarUrl(userId, row.avatar_path, row.updated_at ?? null) : null, previous: previous === path ? null : previous };
}

/** Removes the avatar. Returns the file it pointed at (to delete). */
export async function clearAvatar(db: Db, userId: string): Promise<{ previous: string | null }> {
  if (!isUuid(userId)) return { previous: null };
  return { previous: await setAvatarPath(db, userId, null) };
}

/** The stored avatar for a profile, when it has one. Avatars are public. */
export async function avatarForServe(db: Db, userId: string): Promise<{ path: string; mime: string } | null> {
  if (!isUuid(userId)) return null;
  const rows = await db<{ avatar_path: string | null }[]>`select avatar_path from profiles where user_id = ${userId}`;
  const path = rows[0]?.avatar_path;
  return isMediaPath(path) ? { path, mime: mimeForPath(path) } : null;
}

/** Hosts an embed thumbnail may come from (the providers' image CDNs). */
const THUMB_HOSTS = [/(^|\.)ytimg\.com$/, /(^|\.)tiktokcdn(-[a-z]+)?\.com$/, /(^|\.)tiktokcdn\.(com|us)$/, /(^|\.)cdninstagram\.com$/, /(^|\.)fbcdn\.net$/];

export function thumbHostAllowed(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && THUMB_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}

/** The third-party thumbnail behind an embed, when its post is live (or the viewer wrote it) and the host is known. */
export async function embedThumbFor(db: Db, mediaId: string, viewer: string | null): Promise<{ url: string; visible: boolean } | null> {
  if (!isUuid(mediaId)) return null;
  const v = isUuid(viewer) ? viewer : null;
  const rows = await db<{ thumb: string | null; visible: boolean; mine: boolean }[]>`
    select m.embed->>'thumbnail' as thumb,
      coalesce(p.status = 'published' and p.visible_from <= now(), false) as visible,
      coalesce(p.author_id = ${v}::uuid, false) as mine
    from post_media m join posts p on p.id = m.post_id
    where m.id = ${mediaId} and m.kind = 'embed'`;
  const r = rows[0];
  if (!r?.thumb || (!r.visible && !r.mine) || !thumbHostAllowed(r.thumb)) return null;
  return { url: r.thumb, visible: r.visible };
}

/** Instagram and TikTok sign their thumbnail URLs and expire them; YouTube's do not. */
const REFRESH_EVERY_MS = 3_600_000;

/**
 * An embed's stored thumbnail stopped loading (its CDN answered 403 or 404): asks the provider's oEmbed for a
 * fresh one, at most once an hour per item. The attempt is recorded before asking, so readers arriving together
 * cause one request. Returns the new thumbnail URL, or null when there is nothing new to try.
 */
export async function refreshEmbedThumb(db: Db, mediaId: string, o: EmbedFetchOptions & { now?: Date } = {}): Promise<string | null> {
  if (!isUuid(mediaId)) return null;
  const now = o.now ?? new Date();
  const since = new Date(now.getTime() - REFRESH_EVERY_MS);
  const rows = await db<{ url: string | null; thumb: string | null }[]>`
    update post_media set embed = jsonb_set(embed, '{thumbCheckedAt}', to_jsonb(${now.toISOString()}::text))
    where id = ${mediaId} and kind = 'embed' and provider in ('instagram', 'tiktok') and jsonb_typeof(embed) = 'object'
      and coalesce((embed->>'thumbCheckedAt')::timestamptz, '-infinity'::timestamptz) < ${since}
    returning url, embed->>'thumbnail' as thumb`;
  const r = rows[0];
  if (!r?.url) return null;
  const fresh = await resolveEmbed(r.url, o).catch(() => null);
  const thumb = fresh?.info.thumbnail ?? null;
  if (!thumb || !thumbHostAllowed(thumb) || thumb === r.thumb) return null;
  await db`update post_media set embed = jsonb_set(embed, '{thumbnail}', to_jsonb(${thumb}::text)) where id = ${mediaId} and kind = 'embed'`;
  return thumb;
}
