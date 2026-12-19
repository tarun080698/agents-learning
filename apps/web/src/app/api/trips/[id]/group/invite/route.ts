import { groupMaxFor } from "@trip/commerce";
import { createInvite, revokeInvites } from "@trip/social";
import { json } from "@/lib/server/http";
import { withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

/** The organizer's invite link (the open one, or a new one). */
export async function POST(request: Request, ctx: P) {
  const { id } = await ctx.params;
  return withMember(async ({ db, user }) => json(await createInvite(db, { userId: user.id, tripId: id, origin: new URL(request.url).origin, limit: (organizer) => groupMaxFor(db, organizer) })));
}

/** Closes every open invite link. People already on the trip stay. */
export async function DELETE(_r: Request, ctx: P) {
  const { id } = await ctx.params;
  return withMember(async ({ db, user }) => {
    await revokeInvites(db, { userId: user.id, tripId: id });
    return json({ ok: true });
  });
}
