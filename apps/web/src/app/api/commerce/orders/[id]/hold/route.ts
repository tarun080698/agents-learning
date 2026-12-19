import { holdOrder } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { checkoutDeps, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Holds the quoted prices and sets up the payment. Call again after a reload to get the Stripe client secret back. */
export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async (c) => json(await holdOrder(checkoutDeps(c), { orderId: id, userId: c.user.id })));
}
