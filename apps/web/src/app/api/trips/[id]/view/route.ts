import { fail, json, withUser } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withUser(async ({ engine, db, userId }) => {
    const view = await engine.getTripView(db, { tripId: id, userId });
    return view ? json(view) : fail(404, "Trip not found.");
  });
}
