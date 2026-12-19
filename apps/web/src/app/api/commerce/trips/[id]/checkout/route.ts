import { CheckoutRequest } from "@trip/protocol";
import { createQuote, tripOrders } from "@trip/commerce";
import { fail, json } from "@/lib/server/http";
import { body, checkoutDeps, ownerTrip, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner: the trip's checkout orders, newest first. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async (c) => {
    const { trip } = await ownerTrip(c, id, c.user.id);
    return json({ orders: await tripOrders(c.db, { tripId: trip.id, userId: c.user.id }) });
  });
}

/** Owner: "Book this trip". Quotes every unbooked stay (plus Koolee when asked) and returns the new order. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = CheckoutRequest.safeParse((await body(request)) ?? {});
  if (!parsed.success) return fail(400, "That checkout request is not valid.");
  return withSession(async (c) => {
    const { trip, dossier } = await ownerTrip(c, id, c.user.id);
    const order = await createQuote(checkoutDeps(c), { tripId: trip.id, userId: c.user.id, dossier, request: parsed.data });
    return json(order, { status: 201 });
  });
}
