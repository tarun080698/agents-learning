import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { fail, withUser } from "@/lib/server/http";
import { spendHeader } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The Studio polls this while agents work, and most polls find nothing new. The body is hashed into an ETag:
 * a client that sends it back gets an empty 304 instead of the same ~90 KB of JSON again.
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return withUser(async ({ engine, db, userId }) => {
    const [view, extra] = await Promise.all([engine.getTripView(db, { tripId: id, userId }), spendHeader(db, id)]);
    if (!view) return fail(404, "Trip not found.");
    const body = JSON.stringify(view);
    const etag = `"${createHash("sha1").update(body).digest("base64url")}"`;
    const headers = { "cache-control": "no-store", etag, ...extra };
    // A proxy that compresses the body may hand the tag back as a weak one (W/"…"): compare without the prefix.
    const sent = (request.headers.get("if-none-match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
    if (sent.includes(etag)) return new NextResponse(null, { status: 304, headers });
    return new NextResponse(body, { status: 200, headers: { ...headers, "content-type": "application/json" } });
  });
}
