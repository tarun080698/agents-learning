import { mediaForServe } from "@trip/social";
import { getEngine } from "@/lib/server/engine";
import { mediaNotFound, serveObject } from "@/lib/server/media";
import { socialFail } from "@/lib/server/social";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

/**
 * A post's photo or clip: anyone's once the post is live, otherwise only its author's. Live media is checked first
 * without a session lookup, so feed images do not each cost a round trip to the auth server.
 */
export async function GET(request: Request, ctx: P) {
  const { id } = await ctx.params;
  try {
    const { db } = getEngine();
    let found = await mediaForServe(db, id, null);
    if (!found) {
      const user = await getSessionUser();
      if (user) found = await mediaForServe(db, id, user.id);
    }
    if (!found) return mediaNotFound();
    return await serveObject(request, found.path, found.mime, found.visible ? "private, max-age=3600" : "no-store");
  } catch (err) {
    return socialFail(err);
  }
}
