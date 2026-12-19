import { SocialError, applyPrintStatus, parseLuluWebhook, printOrderFor, verifyLuluWebhook, type Db, type PrintOrderView } from "@trip/social";

/*
 * The two ways a printer's progress reaches an order, kept out of the route files so tests can drive them with a
 * plain Request: Lulu's signed webhook (real printer, PRINT_ORDERS=1 and keys) and the dev simulator (mock printer).
 */

const noStore = { "cache-control": "no-store" } as const;
const reply = (body: unknown, status = 200): Response => Response.json(body, { status, headers: noStore });
const fail = (status: number, error: string): Response => reply({ ok: false, error }, status);

/** Whether Lulu's webhook is live: the flag and both keys. Anything less and the route is simply not there. */
export const luluWebhookOn = (): boolean => process.env.PRINT_ORDERS === "1" && Boolean(process.env.LULU_CLIENT_SECRET?.trim()) && Boolean(process.env.LULU_CLIENT_KEY?.trim());

/**
 * Lulu's PRINT_JOB_STATUS_CHANGED webhook. The Lulu-HMAC-SHA256 header must match the raw body signed with our API
 * secret. Other topics and jobs we do not know are acknowledged (so Lulu does not retry them and switch the webhook
 * off). Bodies are never logged: a print job carries the shipping address.
 */
export async function handleLuluWebhook(request: Request, getDb: () => Db): Promise<Response> {
  const secret = process.env.LULU_CLIENT_SECRET?.trim();
  if (!luluWebhookOn() || !secret) return fail(404, "Not found.");
  const raw = await request.text().catch(() => "");
  if (!raw || raw.length > 512_000) return fail(400, "Empty or oversized body.");
  if (!verifyLuluWebhook(raw, request.headers.get("lulu-hmac-sha256"), secret)) return fail(401, "Bad signature.");
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail(400, "Not JSON.");
  }
  const event = parseLuluWebhook(parsed);
  if (!event) return reply({ ok: true, ignored: true });
  try {
    const result = await applyPrintStatus(getDb(), event);
    return reply({ ok: true, matched: Boolean(result) });
  } catch {
    return fail(500, "Could not record the update.");
  }
}

export const SIMULATED = ["in_production", "shipped", "rejected", "cancelled"] as const;
export type Simulated = (typeof SIMULATED)[number];
const NAMES: Record<Simulated, string> = { in_production: "IN_PRODUCTION", shipped: "SHIPPED", rejected: "REJECTED", cancelled: "CANCELED" };

/** The dev simulator exists everywhere but production. */
export const devPrintToolsOn = (): boolean => process.env.NODE_ENV !== "production";

/**
 * Plays the mock printer's webhook for one of the caller's own orders, through the same status code a real Lulu
 * webhook uses (so the author's notification, tracking and refunds behave exactly as they would live). Only a mock
 * order the printer has taken can be moved; it never touches a real one.
 */
export async function simulateMockPrinter(db: Db, userId: string, orderId: string, status: Simulated): Promise<{ order: PrintOrderView }> {
  if (!devPrintToolsOn()) throw new SocialError("not_found", "Not found.", 404);
  const order = await printOrderFor(db, orderId, userId);
  if (!order) throw new SocialError("not_found", "That order does not exist.", 404);
  if (order.printProvider !== "mock" || !order.printRef) throw new SocialError("not_simulable", "Only a mock order the printer has taken can be advanced here.", 409);
  await applyPrintStatus(db, {
    provider: "mock", printRef: order.printRef, externalId: order.id, status, statusName: NAMES[status],
    tracking: status === "shipped" ? `https://tracking.example.test/mock/${order.printRef}` : null,
  });
  const next = await printOrderFor(db, orderId, userId);
  return { order: next! };
}
