import { requestWarm } from "@trip/engine";
import { getEngine } from "@/lib/server/engine";
import { fail } from "@/lib/server/http";
import { warmAllowed } from "@/lib/server/rateStore";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const quiet = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

/**
 * "A traveler is about to type": asks the worker to keep its model connection open, so the first reply is quick.
 * A database NOTIFY and nothing else: no trip, no model call, and at most one per user every two minutes. Whatever
 * happens, a signed-in caller gets an empty 204; the page never waits on this and never shows it.
 */
export async function POST() {
  const user = await getSessionUser();
  if (!user) return fail(401, "Sign in to continue.");
  try {
    const { db } = getEngine();
    if (await warmAllowed(db, user.id)) await requestWarm(db);
  } catch (err) {
    console.error("[api] warm", err instanceof Error ? err.message : "unknown error");
  }
  return quiet();
}
