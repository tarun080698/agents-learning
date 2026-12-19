import { groupMaxFor } from "@trip/commerce";
import { invitePreview, joinGroup } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { withMember, withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ token: string }> };

/** Public: what an invite leads to (trip title, organizer, how many are going). */
export async function GET(_r: Request, ctx: P) {
  const { token } = await ctx.params;
  return withViewer(async ({ db }) => {
    const preview = await invitePreview(db, token);
    return preview ? json(preview) : fail(404, "This invite does not lead anywhere.");
  });
}

/** Joins the trip. Needs an account (guests are asked to make one: their trips come with them). */
export async function POST(_r: Request, ctx: P) {
  const { token } = await ctx.params;
  // The group's size follows the organizer's plan (Studio Plus); with enforcement off, everyone gets the full size.
  return withMember(async ({ db, user }) => json(await joinGroup(db, { userId: user.id, token, limit: (organizer) => groupMaxFor(db, organizer) })));
}
