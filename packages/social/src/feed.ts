import type { FeedPage, FeedTab } from "@trip/protocol";
import { METRO_AIRPORTS } from "@trip/knowledge";
import { isUuid, jsonb, type Db, type Frag } from "./db";
import { liveWhere, postRows, postSelect, toFeedItem, type PostRow } from "./posts";

const PAGE = 12;

/** Airports that count as "yours": the airport and the others serving the same city (JFK, LGA and EWR for New York). */
export function airportGroup(code: string | null | undefined): string[] {
  const c = code?.trim().toUpperCase();
  if (!c || !/^[A-Z]{3}$/.test(c)) return [];
  for (const group of Object.values(METRO_AIRPORTS)) if (group.includes(c)) return [...new Set([c, ...group])];
  return [c];
}

/** A taste profile's traits (the engine's TasteProfile.traits): each 0..1, with how unsure the engine still is. */
export type TasteVector = Record<string, { mean: number; uncertainty: number }>;

/** Below this much shared certainty, two profiles say too little about each other to move a rank. */
export const TASTE_MIN_WEIGHT = 0.5;
const unit = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null);

/**
 * How close two taste profiles are, 0 to 1. On the traits both have, the gap between them is averaged, each trait
 * weighted by how sure both sides are. Identical tastes give 1; a gap of a half or more (no better than chance)
 * gives 0. Too little shared certainty gives 0, so a profile that learned nothing never lifts or sinks a trip.
 */
export function tasteMatch(a: TasteVector | null | undefined, b: TasteVector | null | undefined): number {
  if (!a || !b) return 0;
  let w = 0;
  let gap = 0;
  for (const [trait, x] of Object.entries(a)) {
    const y = b[trait];
    const xm = unit(x?.mean), xu = unit(x?.uncertainty), ym = unit(y?.mean), yu = unit(y?.uncertainty);
    if (xm == null || xu == null || ym == null || yu == null) continue;
    const weight = (1 - xu) * (1 - yu);
    w += weight;
    gap += weight * Math.abs(xm - ym);
  }
  if (w < TASTE_MIN_WEIGHT) return 0;
  return Math.max(0, 1 - (2 * gap) / w);
}

/** One traveler's taste from several of their trips: per trait, the certainty-weighted mean, and the average uncertainty. */
export function blendTaste(profiles: readonly TasteVector[]): TasteVector | null {
  const acc = new Map<string, { m: number; c: number; u: number; n: number }>();
  for (const p of profiles) {
    for (const [trait, v] of Object.entries(p ?? {})) {
      const m = unit(v?.mean), u = unit(v?.uncertainty);
      if (m == null || u == null) continue;
      const a = acc.get(trait) ?? { m: 0, c: 0, u: 0, n: 0 };
      a.m += m * (1 - u); a.c += 1 - u; a.u += u; a.n += 1;
      acc.set(trait, a);
    }
  }
  const out: TasteVector = {};
  for (const [trait, a] of acc) if (a.c > 0) out[trait] = { mean: a.m / a.c, uncertainty: a.u / a.n };
  return Object.keys(out).length ? out : null;
}

/** The viewer's taste: their five most recent trips whose planning learned something about them. */
export async function viewerTaste(db: Db, viewer: string | null): Promise<TasteVector | null> {
  if (!isUuid(viewer)) return null;
  const rows = await db<{ traits: TasteVector }[]>`
    select tp.traits from taste_profiles tp join trips t on t.id = tp.trip_id
    where t.owner_id = ${viewer} and jsonb_array_length(tp.evidence) > 0
    order by tp.updated_at desc limit 5`;
  return blendTaste(rows.map((r) => r.traits));
}

/** tasteMatch in SQL, between the viewer's taste and the taste profile of the post's trip (0 without either). */
function tasteSql(db: Db, taste: TasteVector | null): Frag {
  if (!taste) return db`0`;
  return db`coalesce((
    select greatest(0, 1 - 2 * sum(d.w * abs(d.v - d.p)) / sum(d.w))
    from (
      select (1 - least(1, greatest(0, (e.value ->> 'uncertainty')::float8))) * (1 - least(1, greatest(0, (t.value ->> 'uncertainty')::float8))) as w,
        least(1, greatest(0, (e.value ->> 'mean')::float8)) as v,
        least(1, greatest(0, (t.value ->> 'mean')::float8)) as p
      from taste_profiles tp
      cross join lateral jsonb_each(tp.traits) t
      join jsonb_each(${jsonb(db, taste)}::jsonb) e on e.key = t.key
      where tp.trip_id = x.trip_id
        and jsonb_typeof(t.value -> 'mean') = 'number' and jsonb_typeof(t.value -> 'uncertainty') = 'number'
    ) d
    having sum(d.w) >= ${TASTE_MIN_WEIGHT}
  ), 0)`;
}

/**
 * The one score behind "For you" and "From your airport", in SQL (no machine learning): copies and saves count
 * most, a booked copy three times; a verified trip gets a boost; it decays with age; the traveler's own airport,
 * their wishlist, authors they starred and a trip planned with a taste like theirs lift it. A brand-new trip
 * starts at 1, not 0.
 */
export function scoreSql(db: Db, airports: readonly string[], taste: TasteVector | null = null): Frag {
  return db`(
    (1 + 3 * x.booked_copies + 2 * x.copies + x.saves_n + 0.02 * x.views)
    / power(greatest(extract(epoch from (now() - x.visible_from)), 0) / 3600 + 2, 1.3)
    * (case x.verified when 'verified' then 1.5 when 'booked' then 1.2 else 1 end)
    * (1 + 0.5 * (case when x.origin_airport = any(${[...airports]}::text[]) then 1 else 0 end) + 0.5 * x.on_wishlist::int + 0.3 * x.viewer_follows::int + ${tasteSql(db, taste)})
  )`;
}

/** Same formula in code, for tests and for explaining a rank. `taste` is tasteMatch for the viewer and this trip. */
export function scoreOf(r: Pick<PostRow, "booked_copies" | "copies" | "saves_n" | "views" | "verified" | "origin_airport" | "on_wishlist" | "viewer_follows">, ageHours: number, airports: readonly string[], taste = 0): number {
  const base = (1 + 3 * r.booked_copies + 2 * r.copies + r.saves_n + 0.02 * r.views) / Math.pow(Math.max(0, ageHours) + 2, 1.3);
  const verified = r.verified === "verified" ? 1.5 : r.verified === "booked" ? 1.2 : 1;
  return base * verified * (1 + 0.5 * (r.origin_airport && airports.includes(r.origin_airport) ? 1 : 0) + 0.5 * (r.on_wishlist ? 1 : 0) + 0.3 * (r.viewer_follows ? 1 : 0) + taste);
}

/** Cursor: an offset for the ranked tabs, "<iso>|<id>" for Following. */
const enc = (s: string): string => Buffer.from(s, "utf8").toString("base64url");
const dec = (s: string | null | undefined): string | null => { if (!s) return null; try { return Buffer.from(s, "base64url").toString("utf8"); } catch { return null; } };

export async function feed(db: Db, args: { viewer: string | null; tab: FeedTab; airport?: string | null; cursor?: string | null; limit?: number }): Promise<FeedPage> {
  const viewer = isUuid(args.viewer) ? args.viewer : null;
  const limit = Math.max(1, Math.min(args.limit ?? PAGE, 30));
  const airports = airportGroup(args.airport);

  if (args.tab === "following") {
    if (!viewer) return { items: [], next: null };
    const raw = dec(args.cursor);
    const [at, id] = raw ? raw.split("|") : [null, null];
    const after = at && id && isUuid(id) && !Number.isNaN(Date.parse(at)) ? db`and (p.visible_from, p.id) < (${new Date(at)}, ${id}::uuid)` : db``;
    const rows = await postRows(db, viewer, db`${liveWhere(db, viewer)} and p.author_id in (select followee_id from follows where follower_id = ${viewer}) ${after}`, db`p.visible_from desc, p.id desc`, limit + 1);
    const items = rows.slice(0, limit).map((r) => toFeedItem(r, viewer, airports));
    const last = rows.length > limit ? rows[limit - 1] : null;
    return { items, next: last?.visible_from ? enc(`${new Date(last.visible_from).toISOString()}|${last.id}`) : null };
  }

  if (args.tab === "airport" && airports.length === 0) return { items: [], next: null };
  const offset = Math.max(0, Math.min(2000, Number.parseInt(dec(args.cursor) ?? "0", 10) || 0));
  const where = args.tab === "airport" ? db`${liveWhere(db, viewer)} and p.origin_airport in ${db(airports)}` : liveWhere(db, viewer);
  const taste = await viewerTaste(db, viewer);
  const rows = (await db`
    select * from (${postSelect(db, viewer, where)}) x
    order by ${scoreSql(db, airports, taste)} desc, x.visible_from desc, x.id desc
    limit ${limit + 1} offset ${offset}`) as unknown as PostRow[];
  return {
    items: rows.slice(0, limit).map((r) => toFeedItem(r, viewer, airports)),
    next: rows.length > limit ? enc(String(offset + limit)) : null,
  };
}
