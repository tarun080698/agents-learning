import { PostPatch } from "@trip/protocol";
import { deletePost, getDraft, postById, updatePost } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { body, withSession, withViewer } from "@/lib/server/social";
import { removeStored } from "@/lib/server/socialMedia";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

/** Public: a published post, or the author's own in any state. */
export async function GET(_r: Request, ctx: P) {
  const { id } = await ctx.params;
  return withViewer(async ({ db, user }) => {
    const post = await postById(db, id, user?.id ?? null);
    return post ? json(post) : fail(404, "That trip is not here any more.");
  });
}

export async function PATCH(request: Request, ctx: P) {
  const { id } = await ctx.params;
  const patch = await body(request, (r) => PostPatch.safeParse(r));
  if (!patch) return fail(400, "That change does not fit the post.");
  return withSession(async ({ db, engine, user }) => {
    // A new spend log changes the cost card, which is built from the trip.
    const dossier = patch.spend ? await engine.getDossier(db, { tripId: (await getDraft(db, user.id, id)).tripId, userId: user.id }) : null;
    return json(await updatePost(db, { userId: user.id, postId: id, patch, dossier }));
  });
}

export async function DELETE(_r: Request, ctx: P) {
  const { id } = await ctx.params;
  return withSession(async ({ db, user }) => {
    const { paths } = await deletePost(db, { userId: user.id, postId: id });
    await removeStored(paths);
    return json({ ok: true });
  });
}
