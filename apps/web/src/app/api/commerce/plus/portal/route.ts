import { plusBillingPortal } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { originOf, withSession } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Stripe's billing page (update the card, read invoices), returning to /plus. `{ url }`; `url` is null for a test subscription. */
export async function POST(request: Request) {
  return withSession(async (c) => json(await plusBillingPortal({ db: c.db }, { userId: c.user.id, returnUrl: `${originOf(request)}/plus` })));
}
