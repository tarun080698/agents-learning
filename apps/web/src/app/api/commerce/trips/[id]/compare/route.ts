import { compareWithSource } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { fxLookup, ownerTrip, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner: a copy's prices today against the original trip's (the "Same price or better" badge). */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async (c) => {
    const { trip, dossier } = await ownerTrip(c, id, c.user.id);
    return json(await compareWithSource(c.db, { copyTripId: trip.id, copy: dossier, fx: fxLookup }));
  });
}
