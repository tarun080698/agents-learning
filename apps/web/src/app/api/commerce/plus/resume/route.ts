import { resumePlus } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { withSession } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Takes back a cancellation while Plus is still in force, so it renews again. No-op when nothing was cancelled. PlusStatus. */
export async function POST() {
  return withSession(async (c) => json(await resumePlus({ db: c.db }, { userId: c.user.id })));
}
