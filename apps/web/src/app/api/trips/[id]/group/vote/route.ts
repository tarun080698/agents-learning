import { z } from "zod";
import { castVote, clearVote } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { body, withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { params: Promise<{ id: string }> };
const Vote = z.object({ target: z.string().min(5).max(120), choice: z.string().min(1).max(64) });

/** Body: `{ target: "duel:<card id>" | "slot:<slot id>", choice: "a" | "b" | <option id> }`. */
export async function POST(request: Request, ctx: P) {
  const { id } = await ctx.params;
  const b = await body(request, (r) => Vote.safeParse(r));
  if (!b) return fail(400, "Pick one.");
  return withMember(async ({ db, user }) => json({ tallies: await castVote(db, { userId: user.id, tripId: id, target: b.target, choice: b.choice }) }));
}

export async function DELETE(request: Request, ctx: P) {
  const { id } = await ctx.params;
  const target = new URL(request.url).searchParams.get("target") ?? "";
  if (!target || target.length > 120) return fail(400, "Which vote?");
  return withMember(async ({ db, user }) => json({ tallies: await clearVote(db, { userId: user.id, tripId: id, target }) }));
}
