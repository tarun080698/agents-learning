import { EMBED_AGE_DAYS, refreshStaleEmbedThumbs, type EmbedRefreshOptions, type EmbedRefreshResult } from "@trip/social";
import type postgres from "postgres";

type Db = postgres.Sql;
type LogFn = (event: string, data: Record<string, string | number | boolean | null>) => void;

/*
 * Embed thumbnail refresh. Instagram and TikTok sign their picture URLs and let them expire, so a post written last
 * month can show a blank card today. A small pass every few minutes asks each provider's oEmbed again for the
 * embeds that have gone a few days unchecked (YouTube's pictures do not expire, so they wait a month), a handful at
 * a time, backing off per embed and per provider (see refreshStaleEmbedThumbs). It runs beside the page, never in
 * it: readers get what is stored, and an embed whose picture is gone shows as a plain link card.
 * Logs carry counts only, never a link, a title or a token.
 */

export interface EmbedSchedule {
  everyMs: number;
  batch: number;
  ageDays: { signed: number; youtube: number };
}

const whole = (raw: string | undefined, fallback: number, min: number, max: number): number => {
  const n = Number(raw);
  return raw != null && raw.trim() !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** EMBED_REFRESH_MINUTES (15), EMBED_REFRESH_BATCH (10), EMBED_REFRESH_DAYS (3, for Instagram and TikTok); YouTube waits ten times as long. */
export function embedSchedule(env: Record<string, string | undefined> = process.env): EmbedSchedule {
  const signed = whole(env.EMBED_REFRESH_DAYS, EMBED_AGE_DAYS.signed, 1, 60);
  return {
    everyMs: whole(env.EMBED_REFRESH_MINUTES, 15, 1, 24 * 60) * 60_000,
    batch: whole(env.EMBED_REFRESH_BATCH, 10, 1, 50),
    ageDays: { signed, youtube: Math.min(365, signed * 10) },
  };
}

/** One pass, as the scheduler runs it. Exported so it can be driven by hand and in tests. */
export async function runEmbedPass(db: Db, o: EmbedRefreshOptions & { log: LogFn; schedule?: EmbedSchedule }): Promise<EmbedRefreshResult> {
  const schedule = o.schedule ?? embedSchedule();
  const result = await refreshStaleEmbedThumbs(db, { batch: schedule.batch, ageDays: schedule.ageDays, ...o });
  if (result.checked > 0) {
    o.log("embeds.refresh", {
      checked: result.checked, refreshed: result.refreshed, unchanged: result.unchanged, failed: result.failed, broken: result.broken, retried: result.retried,
      paused: result.paused.join(",") || null,
    });
  }
  return result;
}

/** On by default; EMBED_REFRESH=0 turns it off. The first pass waits a minute after the worker starts. */
export function startEmbedScheduler(db: Db, o: { log: LogFn; signal: AbortSignal; schedule?: EmbedSchedule }): void {
  if (process.env.EMBED_REFRESH === "0") return;
  const schedule = o.schedule ?? embedSchedule();
  let running = false;
  const pass = async (): Promise<void> => {
    if (running || o.signal.aborted) return;
    running = true;
    try {
      await runEmbedPass(db, { log: o.log, schedule, shouldStop: () => o.signal.aborted });
    } catch (error) {
      o.log("embeds.refresh_failed", { error: error instanceof Error ? error.name : "unexpected" });
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void pass(), 60_000);
  const timer = setInterval(() => void pass(), schedule.everyMs);
  first.unref();
  timer.unref();
  o.signal.addEventListener("abort", () => { clearTimeout(first); clearInterval(timer); }, { once: true });
}
