import { z } from "zod";
import { REPORT_REASONS, reportPost } from "@trip/social";
import { fail, json } from "@/lib/server/http";
import { body, withMember } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Report = z.object({ reason: z.enum(REPORT_REASONS), detail: z.string().max(500).optional() });

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const b = await body(request, (r) => Report.safeParse(r));
  if (!b) return fail(400, "Pick a reason.");
  return withMember(async ({ db, user }) => {
    await reportPost(db, { userId: user.id, postId: id, reason: b.reason, note: b.detail });
    return json({ ok: true });
  });
}
