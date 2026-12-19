import { KooleeEventType } from "@trip/protocol";
import { simulateKooleeEvent } from "@trip/commerce";
import { z } from "zod";
import { devRoutesEnabled } from "@/lib/devRoutes";
import { fail, json } from "@/lib/server/http";
import { body, ownerTrip, withSession } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ tripId: z.uuid(), type: KooleeEventType, bags: z.number().int().min(1).max(12).optional(), airport: z.enum(["JFK", "LGA", "EWR"]).optional() });

/**
 * Development only: sends a signed Koolee event for one of your trips through the real webhook handler (signed with
 * KOOLEE_WEBHOOK_SECRET, or a throwaway secret when none is set), so the timeline and the notification can be seen.
 */
export async function POST(request: Request) {
  if (!devRoutesEnabled()) return fail(404, "Not found.");
  const parsed = Body.safeParse(await body(request));
  if (!parsed.success) return fail(400, "Send { tripId, type, bags?, airport? }.");
  return withSession(async (c) => {
    const { trip } = await ownerTrip(c, parsed.data.tripId, c.user.id);
    return json(await simulateKooleeEvent(c.db, { tripId: trip.id, ownerId: c.user.id, type: parsed.data.type, bags: parsed.data.bags, airport: parsed.data.airport }));
  });
}
