import { Action } from "@trip/protocol";
import { fail, json, withUser } from "@/lib/server/http";
import { guardAction } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = Action.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, "That action is not valid.");
  return withUser(async ({ engine, db, userId }) => {
    // Rate limit, then the per-trip spend guard, before the engine sees anything.
    const refused = await guardAction(db, userId, id, parsed.data);
    if (refused) return refused;
    const result = await engine.dispatch(db, { tripId: id, userId, action: parsed.data });
    return result.ok ? json(result) : json(result, { status: 409 });
  });
}
