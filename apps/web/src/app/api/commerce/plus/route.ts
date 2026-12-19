import { plusStatus, startPlusCheckout } from "@trip/commerce";
import { fail, json } from "@/lib/server/http";
import { originOf, withSession } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Studio Plus: your entitlements, your subscription (if any), the price and what Plus adds. PlusStatus. */
export async function GET() {
  return withSession(async (c) => json(await plusStatus({ db: c.db }, c.user.id)));
}

/** Starts Studio Plus. Mock: active at once. Stripe (test mode): { status: "pending", url } to Stripe Checkout. PlusCheckout. */
export async function POST(request: Request) {
  return withSession(async (c) => {
    if (c.user.isGuest) return fail(403, "Sign in with an account to subscribe.", "guest");
    const origin = originOf(request);
    return json(await startPlusCheckout({ db: c.db }, { userId: c.user.id, email: c.user.email, successUrl: `${origin}/plus?checkout=done`, cancelUrl: `${origin}/plus?checkout=cancelled` }));
  });
}
