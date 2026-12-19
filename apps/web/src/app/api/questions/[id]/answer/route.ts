import { z } from "zod";
import { answerQuestion } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { body, withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Answer = z.object({ answer: z.string().trim().min(2).max(1000) });

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const b = await body(request, (r) => Answer.safeParse(r));
  if (!b) return fail(400, "Write an answer first.");
  return withMember(async ({ db, user }) => json(await answerQuestion(db, { userId: user.id, questionId: id, answer: b.answer })));
}
