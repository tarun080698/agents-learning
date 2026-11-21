import { devRoutesEnabled } from "@/lib/devRoutes";
import { fail, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fixture sink for "Check now": echoes what was asked. No engine, no auth. */
export async function POST(request: Request) {
  if (!devRoutesEnabled()) return fail(404, "Not found.");
  const body = (await request.json().catch(() => null)) as { force?: unknown } | null;
  return json({ ok: true, ran: true, added: 0, checkedAt: new Date().toISOString(), force: body?.force === true });
}
