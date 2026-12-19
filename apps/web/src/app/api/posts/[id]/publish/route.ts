import { getDraft, publishPost } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Publishes (or re-publishes) the post. "When I'm home" posts appear on the timeline the morning after the trip. */
export async function POST(_r: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withMember(async ({ db, engine, user }) => {
    const draft = await getDraft(db, user.id, id);
    const dossier = await engine.getDossier(db, { tripId: draft.tripId, userId: user.id });
    if (!dossier) return fail(404, "That trip is not here.");
    return json(await publishPost(db, { userId: user.id, postId: id, dossier }));
  });
}
