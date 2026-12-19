import { SocialError, printOrderFor } from "@trip/social";
import { json } from "@/lib/server/http";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One of the caller's print orders (status, price, tracking; the address only as a city and country). */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async ({ db, user }) => {
    const order = await printOrderFor(db, id, user.id);
    if (!order) throw new SocialError("not_found", "That order does not exist.", 404);
    return json({ order });
  });
}
