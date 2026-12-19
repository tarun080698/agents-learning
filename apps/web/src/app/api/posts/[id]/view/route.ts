import { NextResponse } from "next/server";
import { addView, authorOf, isUuid } from "@trip/social";
import { withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: counts a view (the author's own views do not count). */
export async function POST(_r: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withViewer(async ({ db, user }) => {
    if (isUuid(id)) {
      const author = await authorOf(db, id);
      if (author && author.userId !== user?.id) await addView(db, id);
    }
    return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
  });
}
