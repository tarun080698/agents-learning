import { recordClick } from "@trip/commerce";
import { NextResponse } from "next/server";
import { getEngine } from "@/lib/server/engine";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const notFound = (): NextResponse => new NextResponse("This link does not lead anywhere.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/**
 * Every outbound partner link: records the click (trip, post, the author to credit, the viewer, partner, product, and
 * the copy it came from) and redirects with the click id in the partner's sub-id parameter. Private links (Koolee)
 * open only for the traveler they were made for.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const { db } = getEngine();
    const user = await getSessionUser().catch(() => null);
    const click = await recordClick(db, { linkId: id, viewerId: user?.id ?? null });
    if (!click) return notFound();
    return NextResponse.redirect(click.url, { status: 302, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer-when-downgrade" } });
  } catch (err) {
    console.error("[go]", err instanceof Error ? err.message : "unknown error");
    return notFound();
  }
}
