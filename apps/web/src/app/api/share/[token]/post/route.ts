import { postForShareToken } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: the post for a shared trip, when its author published one. */
export async function GET(_r: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!token || token.length > 200) return fail(404, "This link does not lead anywhere.");
  return withViewer(async ({ db, user }) => json({ post: await postForShareToken(db, token, user?.id ?? null) }));
}
