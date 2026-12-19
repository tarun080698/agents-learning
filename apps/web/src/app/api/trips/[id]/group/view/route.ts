import type { TripView } from "@trip/protocol";
import { roleOf } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cards a member sees: the choices on the table and the plan, not the organizer's conversation. */
const SHARED_CARDS = new Set(["options", "duel", "day_plan", "dining", "review", "notice", "discovery", "checklist"]);

/**
 * Read-only: the trip as its organizer sees it, for the people they invited. Members act only through votes; the
 * organizer's messages and bookings stay private.
 */
export async function GET(_r: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withMember(async ({ db, engine, user }) => {
    const role = await roleOf(db, id, user.id);
    if (!role) return fail(404, "That trip is not here.");
    const [t] = await db<{ owner_id: string }[]>`select owner_id from trips where id = ${id}`;
    const view = t ? await engine.getTripView(db, { tripId: id, userId: t.owner_id }) : null;
    if (!view) return fail(404, "That trip is not here.");
    if (role === "organizer") return json(view);
    const shared: TripView = {
      ...view,
      feed: view.feed.filter((c) => SHARED_CARDS.has(c.payload.type)),
      bookings: undefined, bookables: undefined, bookingPending: undefined, updates: undefined, unmet: undefined,
    };
    return json(shared);
  });
}
