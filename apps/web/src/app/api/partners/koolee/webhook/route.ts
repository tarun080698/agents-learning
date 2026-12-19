import { handleKooleeWebhook, KOOLEE } from "@trip/commerce";
import { commerceFail } from "@/app/api/commerce/_shared";
import { getEngine } from "@/lib/server/engine";
import { json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Koolee's webhook: bag pickup events for a trip. HMAC-SHA256 of `${timestamp}.${raw body}` with KOOLEE_WEBHOOK_SECRET
 * in x-koolee-signature, the Unix time in x-koolee-timestamp (refused when older than 5 minutes). Without the secret
 * the route refuses (503). Each event id is stored once.
 */
export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const { db } = getEngine();
    const result = await handleKooleeWebhook(db, {
      rawBody, signature: request.headers.get(KOOLEE.webhook.signatureHeader), timestamp: request.headers.get(KOOLEE.webhook.timestampHeader),
    });
    return json({ received: true, ...result }, { status: result.duplicate ? 200 : result.matched ? 200 : 202 });
  } catch (err) {
    return commerceFail(err);
  }
}
