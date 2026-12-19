import { getOrder } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { withSession } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The order's owner: its items, totals and payment state. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async (c) => json(await getOrder(c.db, { orderId: id, userId: c.user.id })));
}
