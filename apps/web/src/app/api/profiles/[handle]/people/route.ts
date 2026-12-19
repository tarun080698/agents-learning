import { people, profileByHandle } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ handle: string }> }) {
  const { handle } = await ctx.params;
  const which = new URL(request.url).searchParams.get("which") === "following" ? "following" : "followers";
  return withViewer(async ({ db, user }) => {
    const profile = await profileByHandle(db, handle, user?.id ?? null);
    if (!profile) return fail(404, "There is no one here by that name.");
    return json({ people: await people(db, profile.userId, which) });
  });
}
