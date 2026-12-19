import { getPriceLock } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { withSession } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Owner: one Price Lock. PriceLockView. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async (c) => json(await getPriceLock(c.db, { lockId: id, userId: c.user.id })));
}
