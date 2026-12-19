import { ProviderError, paymentProvider } from "@trip/commerce";
import { SocialError, markPrintOrderPaid, printOrderFor, printOrderForPayment, recordPrintDeclined, recordPrintPayment } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** "Ada Lovelace" -> first and last name for the card holder (one word is used for both). */
function holderName(name: string | null): { firstName: string; lastName: string } {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const first = (words[0] ?? "Traveler").slice(0, 60);
  return { firstName: first, lastName: (words.slice(1).join(" ") || first).slice(0, 60) };
}

/**
 * Pays for an order with the commerce payment provider: authorized now, captured by the worker once the printer
 * has accepted the job (and released if it never does). Mock by default; Stripe test mode confirms with a test
 * card on the server. Live cards need a browser card step that does not exist yet, so live mode refuses.
 */
export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async ({ db, user }) => {
    const order = await printOrderForPayment(db, id, user.id);
    if (!order) throw new SocialError("not_found", "That order does not exist.", 404);
    if (order.status !== "quoted") return json({ order: await printOrderFor(db, id, user.id) });
    const provider = paymentProvider();
    if (order.paymentProvider !== provider.name) return fail(409, "Payments changed since this order was priced. Start the order again.");
    if (provider.mode === "live") return fail(503, "Card payments for printed books are not available yet.");
    try {
      let ref = order.paymentRef;
      if (!ref) {
        const intent = await provider.create({ orderId: order.id, amountMinor: order.totalMinor, currency: order.currency });
        ref = await recordPrintPayment(db, order.id, { ref: intent.ref, status: intent.status });
        if (!ref) return json({ order: await printOrderFor(db, id, user.id) });
      }
      const holder = { ...holderName(order.holderName), email: order.email ?? user.email ?? "" };
      const auth = await provider.authorize({ ref, holder, testCard: provider.mode === "sandbox" });
      if (!auth.authorized) {
        await recordPrintDeclined(db, order.id, { paymentStatus: auth.status });
        return json({ ok: false, error: auth.reason ?? "The payment did not go through.", code: "declined" }, { status: 402 });
      }
      return json({ order: await markPrintOrderPaid(db, order.id, user.id, { paymentStatus: auth.status }) });
    } catch (err) {
      if (err instanceof ProviderError) return json({ ok: false, error: err.message, code: err.code }, { status: err.code === "declined" ? 402 : 502 });
      throw err;
    }
  });
}
