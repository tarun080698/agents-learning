import { adminAllowed } from "@/lib/server/admin";
import { getEngine } from "@/lib/server/engine";
import { loadFlagSettings, saveFlagSetting } from "@/lib/server/flags";
import { fail, handleError, json } from "@/lib/server/http";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function admin() {
  const user = await getSessionUser();
  if (!user) return { error: fail(401, "Sign in to continue.") } as const;
  if (!adminAllowed(user)) return { error: fail(403, "This page is not available to your account.") } as const;
  return { user } as const;
}

/** Every feature flag: its spec, default, value in effect, whether it is overridden and when it was last changed. */
export async function GET() {
  const a = await admin();
  if ("error" in a) return a.error;
  try {
    return json(await loadFlagSettings(getEngine().db));
  } catch (err) {
    return handleError(err);
  }
}

/** Body: `{ key, value }`. A value equal to the default removes the override. Answers with the new state of every flag. */
export async function POST(request: Request) {
  const a = await admin();
  if ("error" in a) return a.error;
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail(400, "Send JSON.");
    body = parsed as Record<string, unknown>;
  } catch {
    return fail(400, "Send JSON.");
  }
  try {
    const { db } = getEngine();
    const error = await saveFlagSetting(db, body);
    if (error) return fail(400, error);
    return json(await loadFlagSettings(db));
  } catch (err) {
    return handleError(err);
  }
}
