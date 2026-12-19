import { airportGroup, tripsToPage } from "@trip/social";
import { json } from "@/lib/server/http";
import { withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: the next page of "Trips to …" (?destination=, optional ?from=<airport> and ?cursor=), seen as the viewer. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const destination = (q.get("destination") ?? "").trim().slice(0, 80);
  if (!destination) return json({ ok: false, error: "Say where the trips go (?destination=)." }, { status: 400 });
  const from = (q.get("from") ?? "").trim().toUpperCase();
  return withViewer(async ({ db, user }) =>
    json(await tripsToPage(db, { destination, airports: /^[A-Z]{3}$/.test(from) ? airportGroup(from) : [], viewer: user?.id ?? null, cursor: q.get("cursor"), limit: 12 })));
}
