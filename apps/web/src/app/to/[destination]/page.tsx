import type { FeedItem } from "@trip/protocol";
import { airportGroup, tripsTo, tripsToPage } from "@trip/social";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { DiscoverLink, DiscoverPage, type DiscoverChip } from "@/components/social/Discover";
import { airportByCode } from "@/lib/airports";
import { airportCode, placeSlug } from "@/lib/social/format";
import { siteOrigin, softly, tripListLd, viewer } from "@/lib/social/server";

export const dynamic = "force-dynamic";

type Params = Promise<{ destination: string }>;
type Search = Promise<{ from?: string | string[] }>;

const slugOf = (raw: string): string => {
  let t = raw;
  try { t = decodeURIComponent(raw); } catch { /* keep it as sent */ }
  return placeSlug(t);
};

const load = cache(async (slug: string, from: string | null) =>
  softly("to-destination", (db) => tripsTo(db, { destination: slug, airports: from ? airportGroup(from) : [], limit: 24 })));

/** The place as people wrote it ("Vietnam", "Hội An"), from a trip whose key matches; else the slug in title case. */
function nameOf(slug: string, items: FeedItem[]): string {
  const exact = items.find((i) => placeSlug(i.summary.destination) === slug);
  if (exact) return exact.summary.destination;
  return slug.split("-").filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
}

const cityOf = (code: string): string => airportByCode(code)?.city ?? code;

async function resolve(params: Params, searchParams: Search) {
  const [{ destination }, sp] = await Promise.all([params, searchParams]);
  const slug = slugOf(destination);
  const from = airportCode(Array.isArray(sp.from) ? sp.from[0] : sp.from);
  return { raw: destination, slug, from };
}

export async function generateMetadata({ params, searchParams }: { params: Params; searchParams: Search }): Promise<Metadata> {
  const { slug, from } = await resolve(params, searchParams);
  if (!slug) return { title: "Trips" };
  const [all, base] = await Promise.all([load(slug, null), siteOrigin()]);
  const items = (from ? await load(slug, from) : all) ?? [];
  const name = nameOf(slug, all ?? []);
  const title = from ? `Trips to ${name} from ${from}` : `Trips to ${name}`;
  const description = `Trips people took to ${name}${from ? ` from ${cityOf(from)}` : ""}, verified ones first: the route, the days and what it really cost. Copy one and make it yours.`;
  const url = `${base}/to/${slug}${from ? `?from=${from}` : ""}`;
  return {
    title, description,
    alternates: { canonical: url },
    // The preview image is opengraph-image.tsx beside this page.
    openGraph: { title, description, type: "website", url, siteName: "Trip Studio" },
    twitter: { card: "summary_large_image", title, description },
    robots: items.some((i) => !i.demo) ? undefined : { index: false },
  };
}

export default async function Page({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { raw, slug, from } = await resolve(params, searchParams);
  if (!slug) notFound();
  if (raw !== slug) permanentRedirect(`/to/${slug}${from ? `?from=${from}` : ""}`);

  const [me, base, all] = await Promise.all([viewer(), siteOrigin(), load(slug, null)]);
  // The list itself is seen as the reader (their saves and copies, minus authors they muted) and pages on.
  const first = await softly("to-destination-page", (db) => tripsToPage(db, { destination: slug, airports: from ? airportGroup(from) : [], viewer: me.user?.id ?? null, limit: 12 }));
  const shown = first?.items ?? null;
  const items = shown ?? [];
  const name = nameOf(slug, all ?? []);
  const country = (all ?? []).find((i) => i.summary.country && i.summary.country !== name)?.summary.country ?? null;
  const group = from ? airportGroup(from) : [];
  const fromCity = from ? cityOf(from) : null;

  // where these trips flew from, one chip per city (JFK, LGA and EWR are one New York); most trips first
  const cities = new Map<string, { code: string; codes: Set<string>; n: number }>();
  for (const it of all ?? []) {
    const code = airportCode(it.summary.origin);
    if (!code) continue;
    const key = [...airportGroup(code)].sort().join("|") || code;
    const c = cities.get(key) ?? { code, codes: new Set<string>(), n: 0 };
    c.codes.add(code);
    c.n += 1;
    cities.set(key, c);
  }
  const chips: DiscoverChip[] = [
    { href: `/to/${slug}`, label: "Anywhere", on: !from },
    ...[...cities.values()].sort((a, b) => b.n - a.n).slice(0, 10).map((c) => ({
      href: `/to/${slug}?from=${c.code}`, label: cityOf(c.code), sub: [...c.codes].join(" "), on: Boolean(from && group.includes(c.code)),
    })),
  ];
  // a city picked by link that none of these trips left from still shows as picked
  if (from && !chips.some((c) => c.on)) chips.push({ href: `/to/${slug}?from=${from}`, label: fromCity ?? from, sub: from, on: true });

  const home = me.homeAirport;
  const empty = shown == null ? {
    title: "These trips did not load",
    body: "Something went wrong on our side. Try again in a moment.",
    actions: <Link href={`/to/${slug}${from ? `?from=${from}` : ""}`} className="inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Try again</Link>,
  } : from && (all?.length ?? 0) > 0 ? {
    title: `None from ${fromCity} yet`,
    body: <>There are trips to {name} from other cities. Copy one and your own airport goes in, so the flights are planned from {fromCity}.</>,
    actions: <Link href={`/to/${slug}`} className="inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Trips from anywhere</Link>,
  } : {
    title: `No trips to ${name} yet`,
    body: <>Nobody has posted a trip there so far. Plan one, take it, and yours could be the first.</>,
    actions: (
      <>
        <Link href={`/?prompt=${encodeURIComponent(`A trip to ${name}`)}`} className="inline-flex h-11 items-center rounded-full bg-accent px-5 text-[14px] font-semibold text-accent-ink hover:bg-accent-deep">Plan a trip to {name}</Link>
        <Link href="/timeline" className="inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[14px] font-semibold hover:bg-sunken">See all trips</Link>
      </>
    ),
  };

  return (
    <>
      {items.length > 0 ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: tripListLd(base, from ? `Trips to ${name} from ${from}` : `Trips to ${name}`, items) }} /> : null}
      <DiscoverPage
        kind="to"
        eyebrow={from ? `Leaving from ${fromCity}` : country ? `Going to ${country}` : "Destination"}
        title={<>Trips to <span className="italic">{name}</span></>}
        lede={<>Trips people took to {name}{from ? <> from {fromCity} ({group.length > 1 ? group.join(", ") : from})</> : null}, verified ones first. The route, the days and what it really cost. Copy one and your own airport goes in.</>}
        board={{ word: name, lines: <>{country ? `${country} · ` : ""}{from ? `from ${fromCity}` : items.length ? "verified trips first" : "nothing posted yet"}</> }}
        chipsLabel="Where they flew from"
        chips={chips.length > 1 ? chips : []}
        items={items}
        next={first?.next ?? null}
        destination={{ slug, from }}
        signedIn={Boolean(me.user)}
        viewerAirport={home}
        empty={empty}
        footer={
          <div className="flex flex-col items-start gap-1 desk:flex-row desk:items-center desk:gap-6">
            <p className="eyebrow mr-2">Keep looking</p>
            {from ? <DiscoverLink href={`/from/${from}`}>Everywhere people went from {from}</DiscoverLink> : null}
            {!from && home ? <DiscoverLink href={`/from/${home}`}>Trips from your airport, {home}</DiscoverLink> : null}
            <DiscoverLink href="/timeline">Every trip on the timeline</DiscoverLink>
          </div>
        }
      />
    </>
  );
}
