import { openReports } from "@trip/social";
import { adminAllowed } from "@/lib/server/admin";
import { getEngine } from "@/lib/server/engine";
import { fail, json } from "@/lib/server/http";
import { socialFail } from "@/lib/server/social";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Open reports, one row per post (`id` is the post id). */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return fail(401, "Sign in to continue.");
  if (!adminAllowed(user)) return fail(403, "This page is not available to your account.");
  try {
    return json({ reports: await openReports(getEngine().db) });
  } catch (err) {
    return socialFail(err);
  }
}
