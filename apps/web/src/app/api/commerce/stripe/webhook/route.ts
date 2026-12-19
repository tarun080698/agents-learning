import { handleStripeWebhook } from "@trip/commerce";
import { getEngine } from "@/lib/server/engine";
import { json } from "@/lib/server/http";
import { commerceFail } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Stripe's webhook (Connect payouts and Studio Plus billing). The raw body is verified against STRIPE_WEBHOOK_SECRET;
 * without the secret the route refuses (503). Each event is handled once.
 */
export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const { db } = getEngine();
    const result = await handleStripeWebhook(db, { rawBody, signature: request.headers.get("stripe-signature") });
    return json({ received: true, ...result });
  } catch (err) {
    return commerceFail(err);
  }
}
