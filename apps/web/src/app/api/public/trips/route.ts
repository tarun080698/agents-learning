import { NextResponse } from "next/server";
import { airportGroup, tripsTo } from "@trip/social";
import { getEngine } from "@/lib/server/engine";
import { fail } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Partner sites allowed to call this from a browser (Koolee's confirmation page). Comma-separated in PARTNER_ORIGINS. */
function allowedOrigin(request: Request): string | null {
  const origin = request.headers.get("origin");
  const list = (process.env.PARTNER_ORIGINS ?? "https://getkoolee.com,https://www.getkoolee.com").split(",").map((s) => s.trim()).filter(Boolean);
  return origin && list.includes(origin) ? origin : null;
}

function cors(request: Request): Record<string, string> {
  const origin = allowedOrigin(request);
  return origin ? { "access-control-allow-origin": origin, vary: "origin", "access-control-allow-methods": "GET, OPTIONS" } : { vary: "origin" };
}

export function OPTIONS(request: Request) {
  return new NextResponse(null, { status: 204, headers: { ...cors(request), "access-control-max-age": "86400" } });
}

/**
 * Public, for partners ("Heading to Lisbon? See verified Lisbon trips from New Yorkers."):
 * `?to=Lisbon&from=JFK` (from widens to the city's airports). Only what the public trip pages already show.
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const to = (q.get("to") ?? "").trim().slice(0, 80);
  if (to.length < 2) return fail(400, "Say where the traveler is going (?to=).");
  const from = (q.get("from") ?? "").trim().toUpperCase();
  const limit = Math.min(12, Number(q.get("limit")) || 6);
  try {
    const items = await tripsTo(getEngine().db, { destination: to, airports: from ? airportGroup(from) : [], limit });
    const base = new URL(request.url).origin;
    const trips = items.map((i) => ({
      title: i.summary.title, url: `${base}/share/${i.shareToken}`, author: i.author.name, handle: i.author.handle, tick: i.author.tick,
      nights: i.summary.nights, travelers: i.summary.travelers, origin: i.summary.origin, perPerson: i.summary.cost.perPerson,
      currency: i.summary.cost.currency, verified: i.verified, cover: i.summary.cover ? new URL(i.summary.cover, base).toString() : null, demo: i.demo,
    }));
    return NextResponse.json({ to, from: from || null, trips }, { headers: { ...cors(request), "cache-control": "public, max-age=300, s-maxage=300" } });
  } catch {
    return NextResponse.json({ ok: false, error: "Something went wrong on our side." }, { status: 500, headers: cors(request) });
  }
}
