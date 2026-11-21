import { runMonitor } from "@trip/engine";
import { fail, json, withUser } from "@/lib/server/http";
import { guardAction } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One Trip Monitor pass over a trip the caller owns. `{ force: true }` is "Check now": it ignores the interval and
 * always leaves a line in the Updates list. Without it the pass runs only when the trip is due, so opening a trip
 * twice costs nothing.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await request.json().catch(() => null)) as { force?: unknown } | null;
  const force = body?.force === true;
  return withUser(async ({ db, userId }) => {
    const refused = await guardAction(db, userId, id, { type: "booking_remove", bookingId: "monitor" });
    if (refused) return refused;
    const result = await runMonitor(db, { tripId: id, userId, force });
    if (result.reason === "not_found") return fail(404, "Trip not found.");
    return json({ ok: true, ...result });
  });
}
