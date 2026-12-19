import { tripLinks } from "@trip/commerce";
import { fail, json } from "@/lib/server/http";
import { withViewer } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: partner links on a shared trip page. Bookings through them credit the trip's author (when their post earns). */
export async function GET(_request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!token || token.length < 8 || token.length > 200) return fail(404, "This link does not lead anywhere.");
  return withViewer(async (c) => {
    const dossier = await c.engine.getSharedDossier(c.db, { shareToken: token });
    if (!dossier) return fail(404, "This link does not lead anywhere.");
    const [row] = await c.db<{ id: string; owner_id: string; post_id: string | null }[]>`
      select t.id, t.owner_id, (select p.id from posts p where p.trip_id = t.id and p.status = 'published' limit 1) as post_id
      from trips t where t.share_token = ${token}`;
    if (!row) return fail(404, "This link does not lead anywhere.");
    return json(await tripLinks(c.db, { trip: { id: row.id, ownerId: row.owner_id }, dossier, viewerId: c.user?.id ?? null, postId: row.post_id }));
  });
}
