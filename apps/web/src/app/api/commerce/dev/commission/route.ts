import { bookingMode, setCommissionStatus } from "@trip/commerce";
import { z } from "zod";
import { devRoutesEnabled } from "@/lib/devRoutes";
import { fail, json } from "@/lib/server/http";
import { body, withSession } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ orderId: z.uuid(), status: z.enum(["confirmed", "reversed"]).default("confirmed") });

/**
 * Development, mock mode only: plays the partner confirming (or reversing) the commissions of one of your mock orders
 * now, instead of after the stay, so the creator credit and the wallet can be seen.
 */
export async function POST(request: Request) {
  if (!devRoutesEnabled()) return fail(404, "Not found.");
  const parsed = Body.safeParse(await body(request));
  if (!parsed.success) return fail(400, "Send { orderId, status? }.");
  return withSession(async (c) => {
    if (bookingMode() !== "mock") return fail(409, "Only in mock mode.");
    const rows = await c.db<{ id: string }[]>`
      select cm.id from commissions cm join order_items i on i.id = cm.order_item_id join orders o on o.id = i.order_id
      where o.id = ${parsed.data.orderId} and o.user_id = ${c.user.id} and o.mode = 'mock'`;
    if (rows.length === 0) return fail(404, "No mock commissions on that order.");
    const results = [];
    for (const r of rows) results.push(await setCommissionStatus(c.db, r.id, parsed.data.status));
    return json({ results });
  });
}
