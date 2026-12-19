import { cancelOrder } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { checkoutDeps, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cancels the order: releases holds and the payment, or cancels confirmed items and refunds what the provider returns. */
export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async (c) => json(await cancelOrder(checkoutDeps(c), { orderId: id, userId: c.user.id })));
}
