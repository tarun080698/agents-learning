import type { FeedItem } from "@trip/protocol";
import { airportGroup, feed } from "@trip/social";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { DiscoverLink, DiscoverPage, type DiscoverChip } from "@/components/social/Discover";
import { airportByCode } from "@/lib/airports";
import { placeSlug, toHref } from "@/lib/social/format";
import { siteOrigin, softly, tripListLd, viewer } from "@/lib/social/server";

export const dynamic = "force-dynamic";

const codeOf = (raw: string): string | null => {
  let t = raw;
  try { t = decodeURIComponent(raw); } catch { /* keep it as sent */ }
  t = t.trim();
  return /^[A-Za-z]{3}$/.test(t) ? t.toUpperCase() : null;
};

/** "JFK, LGA or EWR" for the lede. */
const airportList = (codes: string[]): string => (codes.length > 1 ? `${codes.slice(0, -1).join(", ")} or ${codes[codes.length - 1]}` : codes[0] ?? "");

const load = cache(async (code: string, viewerId: string | null) => softly("from-airport", (db) => feed(db, { viewer: viewerId, tab: "airport", airport: code, limit: 12 })));

function place(code: string) {
  const metro = airportGroup(code);
  const city = airportByCode(code)?.city ?? code;
  return { metro: metro.length ? metro : [code], city };
}

export async function generateMetadata({ params }: { params: Promise<{ airport: string }> }): Promise<Metadata> {
  const { airport } = await params;
  const code = codeOf(airport);
  if (!code) return { title: "Trips" };
  const { metro, city } = place(code);
  const [me, base] = await Promise.all([viewer(), siteOrigin()]);
  const page = await load(code, me.user?.id ?? null);
  const items = page?.items ?? [];
  const title = `Trips from ${code}`;
  const description = `Trips people took from ${city === code ? code : `${city} (${metro.join(", ")})`}: the route, the days and what it really cost. Copy one and make it yours.`;
  const url = `${base}/from/${code}`;
  return {
    title, description,
    alternates: { canonical: url },
    // The preview image is opengraph-image.tsx beside this page.
    openGraph: { title, description, type: "website", url, siteName: "Trip Studio" },
    twitter: { card: "summary_large_image", title, description },
    // an empty page, or one with only demo trips, is nothing a search engine should send anyone to
    robots: items.some((i) => !i.demo) ? undefined : { index: false },
  };
}

export default async function Page({ params }: { params: Promise<{ airport: string }> }) {
  const { airport } = await params;
  const code = codeOf(airport);
  if (!code) notFound();
  if (airport !== code) permanentRedirect(`/from/${code}`);

  const [me, base] = await Promise.all([viewer(), siteOrigin()]);
  const page = await load(code, me.user?.id ?? null);
  const items: FeedItem[] = page?.items ?? [];
  const { metro, city } = place(code);

  // where these trips went, most trips first; counts only when the list is the whole of it
  const places = new Map<string, { name: string; n: number }>();
  for (const it of items) {
    const name = it.summary.destination && it.summary.destination !== "Trip" ? it.summary.destination : it.summary.country;
    const slug = name ? placeSlug(name) : "";
    if (!name || !slug) continue;
    const p = places.get(slug) ?? { name, n: 0 };
    p.n += 1;
    places.set(slug, p);
  }
  const complete = page != null && !page.next;
  const chips: DiscoverChip[] = [...places.values()].sort((a, b) => b.n - a.n).slice(0, 12).flatMap((p) => {
    const href = toHref(p.name, code);
    return href ? [{ href, label: p.name, sub: complete ? String(p.n) : null }] : [];
  });

  const home = me.homeAirport && !metro.includes(me.homeAirport) ? me.homeAirport : null;
  const lede = metro.length > 1
    ? <>Every trip here started at {airportList(metro)}, so the flights already work from {city}. The route, the days and what it really cost. Copy one and change what is different for you.</>
    : <>Every trip here started at {code}{city !== code ? ` in ${city}` : ""}. The route, the days and what it really cost. Copy one and change what is different for you.</>;

  return (
    <>
      {items.length > 0 ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: tripListLd(base, `Trips from ${code}`, items) }} /> : null}
      <DiscoverPage
        kind="from"
        eyebrow={`Leaving from ${city}`}
        title={<>Trips from <span className="italic">{code}</span></>}
        lede={lede}
        board={{ word: code, lines: <>{city}{metro.length > 1 ? <> · {metro.join(" ")}</> : null}</> }}
        chipsLabel="Where they went"
        chips={chips}
        items={items}
        next={page?.next ?? null}
        airport={code}
        signedIn={Boolean(me.user)}
        viewerAirport={me.homeAirport}
        empty={page == null ? {
          title: "These trips did not load",
          body: "Something went wrong on our side. Try again in a moment.",
          actions: <Link href={`/from/${code}`} className="inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Try again</Link>,
        } : {
          title: `No trips from ${code} yet`,
          body: <>Nobody has posted a trip that left from {city} so far. Trips from anywhere can still be copied: your airport goes in when you copy.</>,
          actions: (
            <>
              <Link href="/timeline" className="inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">See all trips</Link>
              <Link href="/" className="inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[14px] font-semibold hover:bg-sunken">Plan a trip</Link>
            </>
          ),
        }}
        footer={
          <div className="flex flex-col items-start gap-1 desk:flex-row desk:items-center desk:gap-6">
            <p className="eyebrow mr-2">Keep looking</p>
            {home ? <DiscoverLink href={`/from/${home}`}>Trips from your airport, {home}</DiscoverLink> : null}
            <DiscoverLink href="/timeline">Every trip on the timeline</DiscoverLink>
          </div>
        }
      />
    </>
  );
}
