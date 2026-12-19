import { debriefFor, draftByTrip, draftForTrip } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { LOCKED, withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

/** The trip's post, if one was started. */
export async function GET(_r: Request, ctx: P) {
  const { id } = await ctx.params;
  return withMember(async ({ db, user }) => json({ post: await draftByTrip(db, user.id, id) }));
}

/** Opens the composer: the trip's post, drafted from the trip and the debrief the first time. */
export async function POST(_r: Request, ctx: P) {
  const { id } = await ctx.params;
  return withMember(async ({ db, engine, user }) => {
    const dossier = await engine.getDossier(db, { tripId: id, userId: user.id });
    if (!dossier) return fail(404, "That trip is not here.");
    if (!dossier.status || !LOCKED.has(dossier.status)) return fail(409, "Lock the plan first: a post is a whole trip.");
    // Authors are in the creator share unless it is switched off (CREATOR_SHARE=off); a post that can earn says so
    // ("Earns from bookings"), and the author can opt a post out in the composer.
    const earns = process.env.CREATOR_SHARE !== "off";
    const draft = await draftForTrip(db, { userId: user.id, tripId: id, dossier, debrief: await debriefFor(db, id), earns });
    return json(draft);
  });
}
