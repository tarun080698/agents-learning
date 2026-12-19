import { PayoutsRequest } from "@trip/protocol";
import { payoutsView, refreshAccount, requestPayout, startOnboarding } from "@trip/commerce";
import { fail, json } from "@/lib/server/http";
import { body, originOf, withSession } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Creator payouts (PAYOUTS=1): the payout account, the balance that can be paid out, and past payouts. */
export async function GET() {
  return withSession(async (c) => json(await payoutsView({ db: c.db }, c.user.id)));
}

/**
 * { action: "onboard" } -> { url } (Stripe's onboarding; mock: back to the wallet, ready at once).
 * { action: "refresh" } -> PayoutsView. { action: "payout", amountMinor?, idempotencyKey? } -> PayoutView.
 */
export async function POST(request: Request) {
  const parsed = PayoutsRequest.safeParse(await body(request));
  if (!parsed.success) return fail(400, 'Send { action: "onboard" | "refresh" | "payout" }.');
  return withSession(async (c) => {
    if (c.user.isGuest) return fail(403, "Sign in with an account to get paid.", "guest");
    const deps = { db: c.db };
    const req = parsed.data;
    if (req.action === "onboard") {
      const origin = originOf(request);
      return json(await startOnboarding(deps, { userId: c.user.id, email: c.user.email, refreshUrl: `${origin}/wallet?payouts=refresh`, returnUrl: `${origin}/wallet?payouts=return` }));
    }
    if (req.action === "refresh") return json(await refreshAccount(deps, c.user.id));
    return json(await requestPayout(deps, { userId: c.user.id, amountMinor: req.amountMinor, idempotencyKey: req.idempotencyKey }));
  });
}
