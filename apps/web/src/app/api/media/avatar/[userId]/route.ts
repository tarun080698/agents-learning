import { avatarForServe } from "@trip/social";
import { getEngine } from "@/lib/server/engine";
import { mediaNotFound, serveObject } from "@/lib/server/media";
import { socialFail } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ userId: string }> };

/** Public: a profile photo. Its URL carries a version, so a new photo is a new URL. */
export async function GET(request: Request, ctx: P) {
  const { userId } = await ctx.params;
  try {
    const { db } = getEngine();
    const found = await avatarForServe(db, userId);
    if (!found) return mediaNotFound();
    return await serveObject(request, found.path, found.mime, "public, max-age=3600");
  } catch (err) {
    return socialFail(err);
  }
}
