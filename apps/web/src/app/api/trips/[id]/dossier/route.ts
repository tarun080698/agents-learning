import { fail, json, withUser } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withUser(async ({ engine, db, userId }) => {
    const dossier = await engine.getDossier(db, { tripId: id, userId });
    return dossier ? json(dossier) : fail(404, "This trip is not locked yet.");
  });
}
