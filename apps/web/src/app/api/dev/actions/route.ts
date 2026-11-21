import { Action } from "@trip/protocol";
import { devRoutesEnabled } from "@/lib/devRoutes";
import { fail, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fixture sink for /dev/studio: validates the action exactly like the real route, then echoes it. No engine, no auth. */
export async function POST(request: Request) {
  if (!devRoutesEnabled()) return fail(404, "Not found.");
  const parsed = Action.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, "That action is not valid.");
  return json({ ok: true, seq: 0, action: parsed.data });
}
