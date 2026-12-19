import { FeedTab } from "@trip/protocol";
import { feed, profileRow } from "@trip/social";
import { json } from "@/lib/server/http";
import { withViewer } from "@/lib/server/social";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: the three timeline tabs. The airport tab uses ?airport= or the viewer's home airport. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const tab = FeedTab.safeParse(q.get("tab") ?? "for_you");
  return withViewer(async ({ db, user }) => {
    const viewer = user && !user.isGuest ? user.id : user?.id ?? null;
    let airport = q.get("airport")?.toUpperCase() ?? null;
    if (!airport && viewer) airport = (await profileRow(db, viewer))?.home_airport ?? null;
    return json(await feed(db, { viewer, tab: tab.success ? tab.data : "for_you", airport, cursor: q.get("cursor") }));
  });
}
