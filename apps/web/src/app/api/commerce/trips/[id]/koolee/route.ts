import type { KooleeTrip } from "@trip/protocol";
import { kooleeOffer, kooleeTimeline } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { ownerTrip, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Owner: Koolee door to gate for a flight out of JFK, LGA or EWR (`?bags=` 1-12, default one per adult), plus what
 * Koolee has reported for the trip: `status` (the latest event, for the trip page's status line) and `timeline`.
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const bags = Number(new URL(request.url).searchParams.get("bags"));
  return withSession(async (c) => {
    const { trip, dossier } = await ownerTrip(c, id, c.user.id);
    const offer = await kooleeOffer(c.db, { trip, dossier, viewerId: c.user.id, ...(Number.isInteger(bags) && bags >= 1 && bags <= 12 ? { bags } : {}) });
    const out: KooleeTrip = { ...offer, ...(await kooleeTimeline(c.db, trip.id)) };
    return json(out);
  });
}
