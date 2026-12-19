import { toggleSave } from "@trip/social";
import { json } from "@/lib/server/http";
import { withSession } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Toggles the save. Guests can save too: saves come with them when they make an account. */
export async function POST(_r: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withSession(async ({ db, user }) => json(await toggleSave(db, user.id, id)));
}
