import type { Db } from "./engine";

/**
 * The number each roadmap phase has to reach before the next one is worth starting. Read on demand
 * by /admin/growth; nothing here is stored.
 */
export const EXIT = {
  /** Phase 0: real (not demo) published posts. */
  realPosts: 50,
  /** Phase 0: share of completed trips that were posted. */
  postRate: 0.25,
  /** Phase 0: copies per trip-page view. */
  copyRate: 0.08,
  /** Phase 2: share of New York trips where the traveler tapped Koolee. */
  kooleeRate: 0.1,
  /** Phase 2 (the Koolee cross-sell test): share of New York trips that booked a Koolee pickup. */
  kooleeBookRate: 0.03,
  /** Phase 3: trips with a live, fully confirmed booking in the last 30 days. */
  bookedTripsPerMonth: 7,
  /** Cheap test 1: "Copy this trip" taps per trip-page view. */
  copyTapRate: 0.08,
  /** Cheap test 5: story shares needed before the result means anything, and copies each share should bring. */
  storyShares: 20,
  storyCopiesPerShare: 0.25,
} as const;

/** Koolee's airports: a trip leaving from one of them is a New York trip. */
export const NY_AIRPORTS = ["JFK", "LGA", "EWR"] as const;

export interface Ratio { num: number; den: number; rate: number | null }
export const ratio = (num: number, den: number): Ratio => ({ num, den, rate: den > 0 ? num / den : null });
/** Met only with a denominator: 0 of 0 is not a pass. */
export const reached = (r: Ratio, target: number): boolean => r.rate != null && r.rate >= target;

export interface MoneyTotal { currency: string; minor: number }
export interface PartnerRate { partner: string; clicks: number; bookings: number; rate: number | null }
export interface MonthCount { month: string; trips: number }

export interface Growth {
  generatedAt: string;
  /** The roadmap's cheap tests that the app can count (tests 2 and 4 are the phase 0 post rate and the Koolee rates). */
  tests: {
    /** Test 1: "Copy this trip" taps on trip pages, per view of a real published post. */
    copyTaps: Ratio;
    /** Test 5: story card and route reel shares (one per post, kind and day), and copies made from their links. */
    storyShares: number;
    storyCopies: number;
    storyMet: boolean;
  };
  social: {
    realPosts: number;
    /** Completed trips (not demo) that have a published post. */
    postRate: Ratio;
    /** Copies that count toward stars, per view of a real published post. Views are page loads, not unique people. */
    copyRate: Ratio;
    lockedCopies: number;
    bookedCopies: number;
    met: boolean;
  };
  linking: {
    /** Confirmed commission on live bookings, by currency: the "first commission dollar". */
    live: MoneyTotal[];
    firstLiveAt: string | null;
    /** Live commission reported but not confirmed yet. */
    pending: MoneyTotal[];
    /** Mock and sandbox commission rows, for checking the plumbing. */
    testCommissions: number;
    /** Bookings per partner-link click, all modes. */
    partners: PartnerRate[];
    met: boolean;
  };
  checkout: {
    /** Trips with a sandbox order where every item was confirmed. */
    sandboxTrips: number;
    mockTrips: number;
    /** New York trips (planned or later) where the traveler opened Koolee, added it at checkout, or Koolee reported a pickup. */
    koolee: Ratio;
    /** New York trips (planned or later) with a Koolee pickup booked: scheduled by Koolee, or confirmed or handed off at checkout. */
    kooleeBooked: Ratio;
    met: boolean;
  };
  live: {
    /** Trips with a live, fully confirmed order in the last 30 days. */
    last30: number;
    /** The same, by calendar month (UTC), oldest first, the last six months. */
    months: MonthCount[];
    met: boolean;
  };
}

const n = (v: unknown): number => Number(v ?? 0);

export async function loadGrowth(db: Db, now: Date = new Date()): Promise<Growth> {
  const [posts] = await db<{ real: number; views: number }[]>`
    select count(*)::int as real, coalesce(sum(views), 0)::bigint as views
    from posts where status = 'published' and not demo`;

  const [completed] = await db<{ den: number; num: number }[]>`
    select count(*)::int as den, count(p.id)::int as num
    from trips t
    left join profiles pr on pr.user_id = t.owner_id
    left join posts p on p.trip_id = t.id and p.status = 'published'
    where t.status = 'completed' and not coalesce(pr.demo, false)`;

  const [forks] = await db<{ copies: number; locked: number; booked: number }[]>`
    select count(*)::int as copies,
      count(*) filter (where f.locked_at is not null)::int as locked,
      count(*) filter (where f.booked_at is not null)::int as booked
    from trip_forks f
    join posts p on p.trip_id = f.source_trip_id and p.status = 'published' and not p.demo
    where f.counts`;

  const commissions = await db<{ mode: string; status: string; currency: string; minor: string; first_at: Date | null; rows: number }[]>`
    select mode, status, currency, coalesce(sum(commission_minor), 0)::bigint as minor,
      min(coalesce(confirmed_at, occurred_at, created_at)) as first_at, count(*)::int as rows
    from commissions group by mode, status, currency`;

  const partners = await db<{ partner: string; clicks: number; bookings: number }[]>`
    with clicks as (
      select l.partner, count(*)::int as n from commerce_clicks k join commerce_links l on l.id = k.link_id group by l.partner
    ), booked as (
      select partner, count(*)::int as n from commissions where status <> 'reversed' group by partner
    )
    select coalesce(c.partner, b.partner) as partner, coalesce(c.n, 0)::int as clicks, coalesce(b.n, 0)::int as bookings
    from clicks c full join booked b on b.partner = c.partner
    order by clicks desc, partner`;

  const [booked] = await db<{ sandbox: number; mock: number }[]>`
    select count(distinct trip_id) filter (where mode = 'sandbox')::int as sandbox,
      count(distinct trip_id) filter (where mode = 'mock')::int as mock
    from orders where status = 'confirmed'`;

  const [koolee] = await db<{ den: number; num: number; booked: number }[]>`
    select count(*)::int as den,
      count(*) filter (where
        exists (select 1 from koolee_events e where e.trip_id = t.id and e.type in ('pickup_scheduled', 'picked_up', 'at_airport', 'checked_in'))
        or exists (select 1 from orders o join order_items i on i.order_id = o.id where o.trip_id = t.id and i.kind = 'koolee' and i.status in ('confirmed', 'handoff'))
      )::int as booked,
      count(*) filter (where
        exists (select 1 from commerce_links l join commerce_clicks k on k.link_id = l.id where l.trip_id = t.id and l.partner = 'koolee')
        or exists (select 1 from orders o join order_items i on i.order_id = o.id where o.trip_id = t.id and i.kind = 'koolee')
        or exists (select 1 from koolee_events e where e.trip_id = t.id)
      )::int as num
    from trips t
    left join profiles pr on pr.user_id = t.owner_id
    where upper(t.brief -> 'origin' ->> 'airport') = any(${[...NY_AIRPORTS]}::text[])
      and t.status in ('ready', 'booked', 'traveling', 'completed')
      and not coalesce(pr.demo, false)`;

  const [events] = await db<{ taps: number; shares: number }[]>`
    select count(*) filter (where e.kind = 'copy_tap')::int as taps,
      count(distinct (e.post_id, e.channel, date_trunc('day', e.created_at))) filter (where e.kind in ('share', 'download'))::int as shares
    from social_events e join posts p on p.id = e.post_id and not p.demo`;
  const [storyCopies] = await db<{ n: number }[]>`
    select count(*)::int as n from trip_forks f
    join posts p on p.trip_id = f.source_trip_id and not p.demo
    where f.via is not null and f.forker_id <> f.author_id`;

  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
  const liveRows = await db<{ month: string; trips: number }[]>`
    select to_char(date_trunc('month', updated_at at time zone 'UTC'), 'YYYY-MM') as month, count(distinct trip_id)::int as trips
    from orders where mode = 'live' and status = 'confirmed' and updated_at >= ${since}
    group by 1 order by 1`;
  const [last30] = await db<{ n: number }[]>`
    select count(distinct trip_id)::int as n from orders
    where mode = 'live' and status = 'confirmed' and updated_at >= ${new Date(now.getTime() - 30 * 86_400_000)}`;

  type CommissionRow = (typeof commissions)[number];
  const sum = (rows: readonly CommissionRow[]): MoneyTotal[] => {
    const by = new Map<string, number>();
    for (const r of rows) by.set(r.currency, (by.get(r.currency) ?? 0) + n(r.minor));
    return [...by].map(([currency, minor]) => ({ currency, minor })).filter((m) => m.minor > 0);
  };
  const liveConfirmed = commissions.filter((r) => r.mode === "live" && r.status === "confirmed");
  const firstLive = liveConfirmed.map((r) => r.first_at).filter((d): d is Date => d != null).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  const live = sum(liveConfirmed);

  const postRate = ratio(n(completed?.num), n(completed?.den));
  const copyRate = ratio(n(forks?.copies), n(posts?.views));
  const kooleeRate = ratio(n(koolee?.num), n(koolee?.den));
  const kooleeBooked = ratio(n(koolee?.booked), n(koolee?.den));
  const realPosts = n(posts?.real);
  const months = monthsBack(now, 6).map((month) => ({ month, trips: n(liveRows.find((r) => r.month === month)?.trips) }));

  const shares = n(events?.shares);
  const copiesFromStories = n(storyCopies?.n);
  return {
    generatedAt: now.toISOString(),
    tests: {
      copyTaps: ratio(n(events?.taps), n(posts?.views)),
      storyShares: shares, storyCopies: copiesFromStories,
      storyMet: shares >= EXIT.storyShares && copiesFromStories >= shares * EXIT.storyCopiesPerShare,
    },
    social: {
      realPosts, postRate, copyRate,
      lockedCopies: n(forks?.locked), bookedCopies: n(forks?.booked),
      met: realPosts >= EXIT.realPosts && reached(postRate, EXIT.postRate) && reached(copyRate, EXIT.copyRate),
    },
    linking: {
      live, firstLiveAt: firstLive?.toISOString() ?? null,
      pending: sum(commissions.filter((r) => r.mode === "live" && r.status === "pending")),
      testCommissions: commissions.filter((r) => r.mode !== "live").reduce((a, r) => a + n(r.rows), 0),
      partners: partners.map((p) => ({ partner: p.partner, clicks: n(p.clicks), bookings: n(p.bookings), rate: n(p.clicks) > 0 ? n(p.bookings) / n(p.clicks) : null })),
      met: live.some((m) => m.minor >= 100),
    },
    checkout: {
      sandboxTrips: n(booked?.sandbox), mockTrips: n(booked?.mock), koolee: kooleeRate, kooleeBooked,
      met: n(booked?.sandbox) > 0 && reached(kooleeRate, EXIT.kooleeRate),
    },
    live: { last30: n(last30?.n), months, met: n(last30?.n) >= EXIT.bookedTripsPerMonth },
  };
}

/** The last `count` calendar months (UTC) as YYYY-MM, oldest first, ending with the month of `now`. */
export function monthsBack(now: Date, count: number): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}
