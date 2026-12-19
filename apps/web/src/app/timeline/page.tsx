import { FeedTab } from "@trip/protocol";
import { feed } from "@trip/social";
import type { Metadata } from "next";
import { softly, viewer } from "@/lib/social/server";
import { Timeline } from "./Timeline";

export const metadata: Metadata = {
  title: "Timeline",
  description: "Trips people actually took: the route, the days and what it really cost. Copy one and make it yours.",
};
export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const [sp, me] = await Promise.all([searchParams, viewer()]);
  const parsed = FeedTab.safeParse(sp.tab);
  const tab = parsed.success ? parsed.data : "for_you";
  // The first page arrives with the HTML; the rest pages in as the reader scrolls.
  const first = tab === "airport" && !me.homeAirport ? null : await softly("feed", (db) => feed(db, { viewer: me.user?.id ?? null, tab, airport: me.homeAirport }));
  return (
    <Timeline
      signedIn={Boolean(me.user)} hasProfile={Boolean(me.user && !me.user.isGuest)} homeAirport={me.homeAirport}
      initialTab={tab} initial={first ? { tab, items: first.items, next: first.next } : null}
    />
  );
}
