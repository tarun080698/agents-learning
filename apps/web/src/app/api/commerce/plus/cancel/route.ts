import { cancelPlus } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { withSession } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cancels Studio Plus at the end of the period (Plus stays until then; no refund for the rest). PlusStatus. */
export async function POST() {
  return withSession(async (c) => json(await cancelPlus({ db: c.db }, { userId: c.user.id })));
}
