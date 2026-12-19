import { isUuid, type Db } from "./db";
import type { DebriefAnswers } from "./summary";

/** The traveler's answers to the "how was it?" card, when they gave them: they seed the post's caption and notes. */
export async function debriefFor(db: Db, tripId: string): Promise<DebriefAnswers | null> {
  if (!isUuid(tripId)) return null;
  const rows = await db<{ payload: { answered?: boolean; bestId?: string | null; issues?: string[]; note?: string | null; activities?: { id: string; title: string }[] } }[]>`
    select payload from cards where trip_id = ${tripId} and type = 'debrief' order by created_at desc limit 1`;
  const p = rows[0]?.payload;
  if (!p?.answered) return null;
  const best = p.bestId ? p.activities?.find((a) => a.id === p.bestId)?.title ?? null : null;
  return { best, bestId: p.bestId ?? null, issues: Array.isArray(p.issues) ? p.issues : [], note: p.note ?? null };
}
