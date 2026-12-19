import { hideQuestion } from "@trip/social";
import { json } from "@/lib/server/http";
import { withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_r: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withMember(async ({ db, user }) => {
    await hideQuestion(db, { userId: user.id, questionId: id });
    return json({ ok: true });
  });
}
