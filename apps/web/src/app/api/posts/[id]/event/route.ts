import { NextResponse } from "next/server";
import { recordSocialEvent, SocialEventBody } from "@trip/social";
import { fail } from "@/lib/server/http";
import { withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Public: a "Copy this trip" tap from a visitor, or a share, download or link copy from the author's share kit. These
 * feed the roadmap's cheap tests. A tap or share that does not count (the author's own tap, someone else's share, a
 * draft) is still answered 204, so the page never has to care.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = SocialEventBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, "That event is not one we count.");
  return withViewer(async ({ db, user }) => {
    await recordSocialEvent(db, { ...parsed.data, postId: id, userId: user?.id ?? null });
    return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}
