import { z } from "zod";
import { ForkChanges } from "@trip/protocol";
import { CopyVia, markCopyVia } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { guardTripCreate } from "@/lib/server/limits";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// `via`: the visitor came from a story card or route reel link. An unknown value is dropped, never refused.
const Fork = z.object({ shareToken: z.string().min(1).max(200), changes: ForkChanges.optional(), via: CopyVia.optional().catch(undefined) });

/**
 * "Copy this trip": a new trip of the caller's own, with the original's choices kept and only what the changes
 * touch planned again. Locking the copy later stars and follows the author (database trigger).
 */
export async function POST(request: Request) {
  const raw = await request.json().catch(() => null);
  const parsed = Fork.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return json({ ok: false, error: issue?.message && !issue.message.startsWith("Invalid") ? issue.message : "Those changes do not fit a trip.", code: "bad_changes" }, { status: 400 });
  }
  return withSession(async ({ db, engine, user }) => {
    const refused = await guardTripCreate(db, user.id, user.isGuest);
    if (refused) return refused;
    const { tripId } = await engine.forkTrip(db, { ownerId: user.id, shareToken: parsed.data.shareToken, changes: parsed.data.changes });
    if (parsed.data.via) await markCopyVia(db, tripId, user.id, parsed.data.via);
    return json({ tripId }, { status: 201 });
  });
}
