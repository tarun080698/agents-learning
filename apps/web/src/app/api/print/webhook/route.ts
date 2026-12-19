import { getEngine } from "@/lib/server/engine";
import { handleLuluWebhook } from "@/lib/server/printOrders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Lulu's PRINT_JOB_STATUS_CHANGED webhook (see handleLuluWebhook). Only on with PRINT_ORDERS=1 and Lulu's keys: the
 * mock printer is driven by the dev simulator (/api/dev/print-orders/[id]) instead.
 */
export async function POST(request: Request) {
  return handleLuluWebhook(request, () => getEngine().db);
}
