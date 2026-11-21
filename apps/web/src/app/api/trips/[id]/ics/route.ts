import { NextResponse } from "next/server";
import { slugify } from "@/lib/format";
import { fail, withUser } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withUser(async ({ engine, db, userId }) => {
    const dossier = await engine.getDossier(db, { tripId: id, userId });
    if (!dossier) return fail(404, "This trip is not locked yet.");
    return new NextResponse(dossier.ics, {
      status: 200,
      headers: {
        "content-type": "text/calendar; charset=utf-8",
        "content-disposition": `attachment; filename="${slugify(dossier.title)}.ics"`,
        "cache-control": "no-store",
      },
    });
  });
}
