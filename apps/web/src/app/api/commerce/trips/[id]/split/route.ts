import { tripSplits } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The organizer and members of a group trip: each paid order's split (who owes the organizer what). GroupSplit[]. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async (c) => json({ splits: await tripSplits(c.db, { tripId: id, userId: c.user.id }) }));
}
