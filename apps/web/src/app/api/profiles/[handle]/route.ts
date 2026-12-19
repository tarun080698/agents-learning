import { postsByAuthor, profileByHandle } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ handle: string }> };

/** Public: a traveler's profile and their trips. */
export async function GET(request: Request, ctx: P) {
  const { handle } = await ctx.params;
  const offset = Number(new URL(request.url).searchParams.get("offset") ?? 0) || 0;
  return withViewer(async ({ db, user }) => {
    const profile = await profileByHandle(db, handle, user?.id ?? null);
    if (!profile) return fail(404, "There is no one here by that name.");
    return json({ profile, posts: await postsByAuthor(db, profile.userId, user?.id ?? null, { offset }) });
  });
}
