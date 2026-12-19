import { paymentProvider } from "@trip/commerce";
import { SHIPPING_LEVELS, createPrintOrder, listPrintOrders } from "@trip/social";
import { z } from "zod";
import { fail, json } from "@/lib/server/http";
import { body, withMember, withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

const OrderBody = z.object({
  quantity: z.number().int().min(1).max(20),
  level: z.enum(SHIPPING_LEVELS),
  // Checked field by field (with messages) by createPrintOrder.
  address: z.record(z.string(), z.unknown()),
  email: z.string().trim().max(200).optional(),
});

/** The caller's print orders for this post, newest first. */
export async function GET(_request: Request, ctx: P) {
  const { id } = await ctx.params;
  return withSession(async ({ db, user }) => json({ orders: await listPrintOrders(db, user.id, { postId: id }) }));
}

/**
 * Starts an order for printed copies of the caller's own published post: prices it for the full address and
 * saves it unpaid. The address is stored in the order only and is never logged or echoed back beyond the city.
 */
export async function POST(request: Request, ctx: P) {
  const { id } = await ctx.params;
  const input = await body(request, (r) => OrderBody.safeParse(r));
  if (!input) return fail(400, "Add the number of copies, a shipping speed and the address to ship to.");
  return withMember(async ({ db, user }) => {
    if (user.isGuest || !user.email) return fail(403, "Sign in with your email to order a printed book.");
    const payments = paymentProvider();
    const { order, quote } = await createPrintOrder(db, {
      userId: user.id, postId: id, quantity: input.quantity, level: input.level, address: input.address,
      email: input.email || user.email, payment: { provider: payments.name, mode: payments.mode },
    });
    return json({ order, quote }, { status: 201 });
  });
}
