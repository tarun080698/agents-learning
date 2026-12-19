import { adminAllowed } from "@/lib/server/admin";
import { getEngine } from "@/lib/server/engine";
import { loadGrowth } from "@/lib/server/growth";
import { fail, handleError, json } from "@/lib/server/http";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The roadmap's phase exit numbers (the same as /admin/growth), read live. Admins only. */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return fail(401, "Sign in to continue.");
  if (!adminAllowed(user)) return fail(403, "This page is not available to your account.");
  try {
    return json(await loadGrowth(getEngine().db));
  } catch (err) {
    return handleError(err);
  }
}
