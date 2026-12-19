import { isUuid, jsonb, type Db } from "./db";
import { fetchOembed, type EmbedFetchOptions } from "./embed";
import { thumbHostAllowed } from "./media";

/*
 * Background refresh of embed thumbnails. Instagram and TikTok sign their picture URLs and let them lapse, so a
 * post that was fine when it was written shows a blank card a week later. A worker pass asks each provider's
 * oEmbed again for embeds that have gone `ageDays` without a check, a few at a time, and writes the new picture
 * URL into the embed. Readers never wait for it: the page reads what is stored, and an embed whose picture can
 * no longer be found loses its thumbnail, so the book and the page show the plain link card instead.
 *
 * The state lives in the embed's own JSON (no schema of its own):
 *   thumbNextAt    when the next check is due; set when one is claimed, so two workers never take the same embed
 *   thumbCheckedAt the last time anything asked the provider (the reader-triggered refresh writes it too)
 *   thumbFailures  consecutive checks that found the post gone or the picture dead; each doubles the wait (to 16x)
 *   thumbBroken    the picture was dropped after too many failures; checks go on, at the slowest pace
 */

export interface EmbedRefreshOptions extends EmbedFetchOptions {
  now?: Date;
  /** Embeds checked per pass (default 10). */
  batch?: number;
  /** Days an embed's picture is trusted. YouTube's do not expire, so it is checked rarely. */
  ageDays?: { signed: number; youtube: number };
  /** Failures in a row before the picture is dropped (default 3; a post that is gone is dropped at once). */
  maxFailures?: number;
  /** Wait before asking again after the provider itself failed (default 1 hour). */
  retryMinutes?: number;
  /** Pause between requests, so a pass never bursts at a provider (default 400 ms). */
  pauseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Checked between items: stop early (the worker is shutting down). */
  shouldStop?: () => boolean;
  /** Only this post's embeds (used by tests, so a pass never touches other people's rows). */
  postId?: string;
}

export interface EmbedRefreshResult {
  checked: number;
  /** A new picture URL was stored. */
  refreshed: number;
  /** Still fine, nothing to change. */
  unchanged: number;
  /** The picture or the post is gone: failure recorded (and the picture dropped once it is final). */
  failed: number;
  /** The picture was dropped in this pass: the embed now shows as a link card. */
  broken: number;
  /** The provider failed (not the post): tried again in an hour. */
  retried: number;
  /** Providers set aside for the rest of the pass because they kept failing. */
  paused: string[];
}

export const EMBED_AGE_DAYS = { signed: 3, youtube: 30 } as const;
const BACKOFF_CAP = 16;
const PROVIDER_ERRORS_BEFORE_PAUSE = 3;

const wholeDays = (n: number | undefined, fallback: number): number => (n != null && Number.isFinite(n) ? Math.max(1, Math.round(n)) : fallback);

interface Claimed { id: string; url: string; provider: "instagram" | "tiktok" | "youtube"; thumb: string | null; failures: number }

/** Takes the most overdue embed, leasing it for a day so nothing else asks about it while this pass does. */
async function claimOne(db: Db, o: { now: Date; providers: string[]; signed: number; youtube: number; postId: string | null }): Promise<Claimed | null> {
  const lease = new Date(o.now.getTime() + 86_400_000).toISOString();
  const rows = await db<{ id: string; url: string; provider: Claimed["provider"]; thumb: string | null; failures: number }[]>`
    with due as (
      select m.id,
        coalesce((m.embed->>'thumbNextAt')::timestamptz,
          m.created_at + (case m.provider when 'youtube' then ${o.youtube}::int else ${o.signed}::int end) * interval '1 day') as due_at
      from post_media m join posts p on p.id = m.post_id
      where m.kind = 'embed' and m.url is not null and jsonb_typeof(m.embed) = 'object' and m.provider in ${db(o.providers)}
        and p.status <> 'removed' and (${o.postId}::uuid is null or m.post_id = ${o.postId}::uuid)
        and coalesce((m.embed->>'thumbCheckedAt')::timestamptz, '-infinity'::timestamptz) < ${o.now}::timestamptz - interval '1 hour'
      order by 2 asc limit 1
      for update of m skip locked
    )
    update post_media m
    set embed = m.embed || ${jsonb(db, { thumbNextAt: lease })}::jsonb
    from due
    where m.id = due.id and due.due_at < ${o.now}::timestamptz
    returning m.id, m.url, m.provider, m.embed->>'thumbnail' as thumb, coalesce((m.embed->>'thumbFailures')::int, 0) as failures`;
  return rows[0] ?? null;
}

async function patch(db: Db, id: string, change: Record<string, unknown>, drop: string[] = []): Promise<void> {
  await db`
    update post_media set embed = (embed - ${db.array(drop)}::text[]) || ${jsonb(db, change)}::jsonb
    where id = ${id} and kind = 'embed' and jsonb_typeof(embed) = 'object'`;
}

/** Whether a stored picture is dead: a definite 403, 404 or 410, or a host we would not load. A slow answer is not a verdict. */
async function pictureDead(url: string, o: { fetch?: typeof fetch; timeoutMs?: number }): Promise<boolean> {
  if (!thumbHostAllowed(url)) return true;
  try {
    const res = await (o.fetch ?? globalThis.fetch)(url, { redirect: "error", signal: AbortSignal.timeout(o.timeoutMs ?? 5000), headers: { accept: "image/*", range: "bytes=0-0" } });
    await res.body?.cancel().catch(() => undefined);
    return res.status === 403 || res.status === 404 || res.status === 410;
  } catch {
    return false;
  }
}

/** One pass: checks up to `batch` overdue embeds, one at a time, backing off per embed and per provider. */
export async function refreshStaleEmbedThumbs(db: Db, o: EmbedRefreshOptions = {}): Promise<EmbedRefreshResult> {
  const now = o.now ?? new Date();
  const batch = Math.min(Math.max(o.batch ?? 10, 1), 50);
  const signed = wholeDays(o.ageDays?.signed, EMBED_AGE_DAYS.signed);
  const youtube = wholeDays(o.ageDays?.youtube, EMBED_AGE_DAYS.youtube);
  const maxFailures = Math.max(1, o.maxFailures ?? 3);
  const retryMs = Math.max(1, o.retryMinutes ?? 60) * 60_000;
  const pauseMs = o.pauseMs ?? 400;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const token = o.metaToken === undefined ? (process.env.META_OEMBED_TOKEN?.trim() || null) : o.metaToken;
  const out: EmbedRefreshResult = { checked: 0, refreshed: 0, unchanged: 0, failed: 0, broken: 0, retried: 0, paused: [] };
  const providerErrors = new Map<string, number>();
  const stamp = now.toISOString();
  const at = (ms: number): string => new Date(now.getTime() + ms).toISOString();

  while (out.checked < batch && !o.shouldStop?.()) {
    // Instagram's oEmbed needs a Meta token: without one there is nothing to ask, so it is not even claimed.
    const providers = ["instagram", "tiktok", "youtube"].filter((p) => !out.paused.includes(p) && (p !== "instagram" || token));
    if (providers.length === 0) break;
    const item = await claimOne(db, { now, providers, signed, youtube, postId: o.postId && isUuid(o.postId) ? o.postId : null });
    if (!item) break;
    if (out.checked > 0) await sleep(pauseMs);
    out.checked += 1;
    const ageMs = (item.provider === "youtube" ? youtube : signed) * 86_400_000;
    const verdict = await fetchOembed(item.url, { ...o, metaToken: token });

    if (verdict.state === "error" || verdict.state === "skipped") {
      // The provider failed, not the post: nothing is held against the embed, and it is asked again soon.
      await patch(db, item.id, { thumbCheckedAt: stamp, thumbNextAt: at(retryMs) });
      out.retried += 1;
      const n = (providerErrors.get(item.provider) ?? 0) + 1;
      providerErrors.set(item.provider, n);
      if (n >= PROVIDER_ERRORS_BEFORE_PAUSE) out.paused.push(item.provider);
      continue;
    }
    providerErrors.set(item.provider, 0);

    const fresh = verdict.state === "ok" && verdict.info.thumbnail && thumbHostAllowed(verdict.info.thumbnail) ? verdict.info.thumbnail : null;
    if (fresh) {
      await patch(db, item.id, { thumbnail: fresh, thumbCheckedAt: stamp, thumbFailures: 0, thumbNextAt: at(ageMs) }, ["thumbBroken"]);
      if (fresh !== item.thumb) out.refreshed += 1; else out.unchanged += 1;
      continue;
    }

    // The post named no picture we can use, or it is gone. A stored picture stays only while it still loads.
    const gone = verdict.state === "gone";
    if (!gone && item.thumb && !(await pictureDead(item.thumb, o))) {
      await patch(db, item.id, { thumbCheckedAt: stamp, thumbFailures: 0, thumbNextAt: at(ageMs) });
      out.unchanged += 1;
      continue;
    }
    const failures = item.failures + 1;
    const final = gone || failures >= maxFailures;
    const next = at(ageMs * Math.min(2 ** failures, BACKOFF_CAP));
    if (final) {
      await patch(db, item.id, { thumbnail: null, thumbBroken: true, thumbCheckedAt: stamp, thumbFailures: failures, thumbNextAt: next });
      if (item.thumb) out.broken += 1;
    } else {
      await patch(db, item.id, { thumbCheckedAt: stamp, thumbFailures: failures, thumbNextAt: next });
    }
    out.failed += 1;
  }
  return out;
}
