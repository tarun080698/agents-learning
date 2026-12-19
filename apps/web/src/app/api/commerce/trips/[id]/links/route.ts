import { tripLinks } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { ownerTrip, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner: partner links for the trip's activities, hotels, eSIM and insurance. On a copy, bookings credit the source's author. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async (c) => {
    const { trip, dossier } = await ownerTrip(c, id, c.user.id);
    return json(await tripLinks(c.db, { trip, dossier, viewerId: c.user.id }));
  });
}
