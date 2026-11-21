import { adminAllowed } from "@/lib/server/admin";
import { loadAgentSettings, saveAgentSetting, saveAllAgents } from "@/lib/server/agentSettings";
import { getEngine } from "@/lib/server/engine";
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

/** Which model each agent runs on. The worker re-reads this every few seconds. */
export async function GET() {
  const a = await admin();
  if ("error" in a) return a.error;
  try {
    return json(await loadAgentSettings(getEngine().db));
  } catch (err) {
    return handleError(err);
  }
}

/** Body: `{ agent, model?, effort? }` for one agent, or `{ all: model }` to set every agent at once. */
export async function PUT(request: Request) {
  const a = await admin();
  if ("error" in a) return a.error;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "Send JSON.");
  }
  try {
    const { db } = getEngine();
    const error = "all" in body ? await saveAllAgents(db, a.user.id, body.all) : await saveAgentSetting(db, a.user.id, body);
    if (error) return fail(400, error);
    return json(await loadAgentSettings(db));
  } catch (err) {
    return handleError(err);
  }
}
