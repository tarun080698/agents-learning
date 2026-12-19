import { moreLikeThis } from "@trip/social";
import { json } from "@/lib/server/http";
import { withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_r: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withViewer(async ({ db, user }) => json({ items: await moreLikeThis(db, id, user?.id ?? null) }));
}
