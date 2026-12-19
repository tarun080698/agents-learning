import { groupMaxFor } from "@trip/commerce";
import { groupFor } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The group page: members, the organizer's invite link and every vote tally. 404 for anyone not on the trip. */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withMember(async ({ db, user }) => {
    const group = await groupFor(db, id, user.id, new URL(request.url).origin, (organizer) => groupMaxFor(db, organizer));
    return group ? json(group) : fail(404, "That trip is not here.");
  });
}
