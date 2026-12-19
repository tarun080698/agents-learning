import { walletView } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { withSession } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The caller's wallet: balances (demo credit separate from cash) and entries, newest first (`?cursor=`). */
export async function GET(request: Request) {
  const cursor = new URL(request.url).searchParams.get("cursor");
  return withSession(async (c) => json(await walletView(c.db, c.user.id, cursor)));
}
