import { PriceLockBuy } from "@trip/protocol";
import { buyPriceLock, priceLockState } from "@trip/commerce";
import { fail, json } from "@/lib/server/http";
import { body, fxLookup, ownerTrip, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner: the trip's Price Lock (if any), and what a new one would cost and cover. PriceLockState. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async (c) => {
    const { trip, dossier } = await ownerTrip(c, id, c.user.id);
    return json(await priceLockState({ db: c.db, fx: fxLookup }, { tripId: trip.id, userId: c.user.id, dossier }));
  });
}

/** Owner: buys a Price Lock (PRICE_LOCK=1). Mock: paid at once. Stripe: returns the lock pending with a clientSecret. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = PriceLockBuy.safeParse((await body(request)) ?? {});
  if (!parsed.success) return fail(400, "Send { holder?, idempotencyKey? }.");
  return withSession(async (c) => {
    const { trip, dossier } = await ownerTrip(c, id, c.user.id);
    return json(await buyPriceLock({ db: c.db, fx: fxLookup }, { tripId: trip.id, userId: c.user.id, dossier, holder: parsed.data.holder, idempotencyKey: parsed.data.idempotencyKey }));
  });
}
