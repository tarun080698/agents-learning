import { PriceLockConfirm } from "@trip/protocol";
import { confirmPriceLock } from "@trip/commerce";
import { fail, json } from "@/lib/server/http";
import { body, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner: completes a pending lock's fee payment (after Stripe.js confirmed it; sandbox: `testCard: true`). PriceLockView. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = PriceLockConfirm.safeParse((await body(request)) ?? {});
  if (!parsed.success) return fail(400, "Send { holder?, testCard? }.");
  return withSession(async (c) => json(await confirmPriceLock({ db: c.db }, { lockId: id, userId: c.user.id, holder: parsed.data.holder, testCard: parsed.data.testCard })));
}
