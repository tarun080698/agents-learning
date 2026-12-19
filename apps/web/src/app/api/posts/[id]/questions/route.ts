import { z } from "zod";
import { askQuestion, listQuestions } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { body, withMember, withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };

export async function GET(_r: Request, ctx: P) {
  const { id } = await ctx.params;
  return withViewer(async ({ db, user }) => json({ questions: await listQuestions(db, id, user?.id ?? null) }));
}

const Ask = z.object({ body: z.string().trim().min(3).max(500), place: z.string().trim().max(200).nullable().optional() });

/** "Ask the traveler". */
export async function POST(request: Request, ctx: P) {
  const { id } = await ctx.params;
  const b = await body(request, (r) => Ask.safeParse(r));
  if (!b) return fail(400, "Ask a little more so they can answer.");
  return withMember(async ({ db, user }) => json(await askQuestion(db, { userId: user.id, postId: id, body: b.body, place: b.place ?? null }), { status: 201 }));
}
