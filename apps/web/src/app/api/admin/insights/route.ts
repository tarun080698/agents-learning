import { getEngine } from "@/lib/server/engine";
import { adminAllowed } from "@/lib/server/admin";
import { fail, handleError, json } from "@/lib/server/http";
import { loadInsights } from "@/lib/server/insights";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Read-only numbers behind /admin. `?days=7` narrows to trips created in the last 7 days; omit for all time. */
export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return fail(401, "Sign in to continue.");
  if (!adminAllowed(user)) return fail(403, "This page is not available to your account.");
  const raw = new URL(request.url).searchParams.get("days");
  const days = raw != null && /^\d{1,4}$/.test(raw) ? Number(raw) : null;
  try {
    const { db } = getEngine();
    return json(await loadInsights(db, { days }));
  } catch (err) {
    return handleError(err);
  }
}
