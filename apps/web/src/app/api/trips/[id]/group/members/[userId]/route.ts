import { z } from "zod";
import { removeMember, setShare } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { body, withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string; userId: string }> };

/** A member leaves (their own id), or the organizer removes someone. */
export async function DELETE(_r: Request, ctx: P) {
  const { id, userId } = await ctx.params;
  return withMember(async ({ db, user }) => {
    await removeMember(db, { userId: user.id, tripId: id, memberId: userId });
    return json({ ok: true });
  });
}

const Share = z.object({ shareWeight: z.number().min(0).max(100) });

/** The organizer sets someone's share of the cost (1 = an equal share, 0 = covered by the others). */
export async function PATCH(request: Request, ctx: P) {
  const { id, userId } = await ctx.params;
  const b = await body(request, (r) => Share.safeParse(r));
  if (!b) return fail(400, "A share is between 0 and 100.");
  return withMember(async ({ db, user }) => {
    await setShare(db, { userId: user.id, tripId: id, memberId: userId, weight: b.shareWeight });
    return json({ ok: true });
  });
}
