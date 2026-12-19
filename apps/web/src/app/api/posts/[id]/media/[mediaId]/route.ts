import { removeMedia } from "@trip/social";
import { json } from "@/lib/server/http";
import { withMember } from "@/lib/server/social";
import { removeStored } from "@/lib/server/socialMedia";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string; mediaId: string }> };

/** Author: removes a photo, clip or link from the post, and its stored file. */
export async function DELETE(_r: Request, ctx: P) {
  const { id, mediaId } = await ctx.params;
  return withMember(async ({ db, user }) => {
    const { path } = await removeMedia(db, { userId: user.id, postId: id, mediaId });
    if (path) await removeStored([path]);
    return json({ ok: true });
  });
}
