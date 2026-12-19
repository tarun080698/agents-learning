import { groupTrips } from "@trip/social";
import { json } from "@/lib/server/http";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Trips the traveler joined as a member. */
export async function GET() {
  return withSession(async ({ db, user }) => json({ trips: await groupTrips(db, user.id) }));
}
