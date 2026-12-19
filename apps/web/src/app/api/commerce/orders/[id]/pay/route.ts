import { PayRequest } from "@trip/protocol";
import { payOrder } from "@trip/commerce";
import { fail, json } from "@/lib/server/http";
import { body, checkoutDeps, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Pays and confirms: mock pays at once; sandbox needs the Stripe PaymentIntent confirmed in the browser first (or
 * `testCard: true`). Failed items are never charged. Answers with the final order (confirmed, partial or failed).
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = PayRequest.safeParse(await body(request));
  if (!parsed.success) return fail(400, "Add the lead traveler's first name, last name and email.");
  return withSession(async (c) => json(await payOrder(checkoutDeps(c), { orderId: id, userId: c.user.id, holder: parsed.data.holder, testCard: parsed.data.testCard })));
}
