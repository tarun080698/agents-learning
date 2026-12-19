import { SettleRequest } from "@trip/protocol";
import { settleShare } from "@trip/commerce";
import { fail, json } from "@/lib/server/http";
import { body, withSession } from "../../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Marks a share of a group order. Member: { action: "paid" | "unpaid" } for their own share. Organizer:
 * { action: "confirm" | "waive" | "reopen", userId } for a member's share. No money moves. GroupSplit.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = SettleRequest.safeParse(await body(request));
  if (!parsed.success) return fail(400, 'Send { action: "paid" | "unpaid" | "confirm" | "waive" | "reopen", userId? }.');
  return withSession(async (c) => json(await settleShare(c.db, { orderId: id, userId: c.user.id, request: parsed.data })));
}
