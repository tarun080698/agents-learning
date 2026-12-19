import type { Dossier, FeedItem, PostSummary } from "@trip/protocol";
import { isUuid, type Db } from "./db";
import { liveWhere, postRows, toFeedItem } from "./posts";
import { buildSummary } from "./summary";
import { destinationKey } from "./text";

/** A traveler's year in trips: what "Trip Wrapped" shows every December. Every number comes from real trips. */
export interface Wrapped {
  year: number;
  trips: number;
  nights: number;
  km: number;
  countries: string[];
  places: string[];
  longest: { title: string; nights: number } | null;
  furthest: { title: string; km: number } | null;
  copies: number;
  bookedCopies: number;
  stars: number;
  mostCopied: { title: string; copies: number; shareToken: string | null } | null;
  firstTrip: string | null;
}

const R = 6371;
const rad = (d: number): number => (d * Math.PI) / 180;
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const pathKm = (path: readonly { lat: number; lng: number }[]): number =>
  Math.round(path.slice(1).reduce((km, p, i) => km + haversineKm(path[i]!, p), 0));

/** The trips that count for a year: taken (or booked and under way) and starting in that year. */
export function inYear(d: Pick<Dossier, "status" | "brief">, year: number): boolean {
  const start = d.brief.dates.start;
  return Boolean(start && start.startsWith(`${year}-`) && d.status && ["completed", "traveling", "booked"].includes(d.status));
}

/** Pure: the recap from the year's trips and the social counts. */
export function wrappedFrom(year: number, dossiers: readonly Dossier[], social: { copies: number; bookedCopies: number; stars: number; mostCopied: Wrapped["mostCopied"] }): Wrapped {
  const trips = dossiers.filter((d) => inYear(d, year)).sort((a, b) => String(a.brief.dates.start).localeCompare(String(b.brief.dates.start)));
  const cards: { d: Dossier; s: PostSummary; km: number }[] = trips.map((d) => {
    const s = buildSummary(d);
    return { d, s, km: pathKm(s.home ? [s.home, ...s.path, s.home] : s.path) };
  });
  const countries = [...new Set(cards.flatMap((c) => (c.s.country ? [c.s.country] : [])))];
  const places = [...new Set(cards.flatMap((c) => c.s.bases.map((b) => b.name)))];
  const longest = cards.reduce<(typeof cards)[number] | null>((m, c) => (!m || c.s.nights > m.s.nights ? c : m), null);
  const furthest = cards.reduce<(typeof cards)[number] | null>((m, c) => (!m || c.km > m.km ? c : m), null);
  return {
    year,
    trips: cards.length,
    nights: cards.reduce((n, c) => n + c.s.nights, 0),
    km: cards.reduce((n, c) => n + c.km, 0),
    countries,
    places,
    longest: longest ? { title: longest.s.title, nights: longest.s.nights } : null,
    furthest: furthest && furthest.km > 0 ? { title: furthest.s.title, km: furthest.km } : null,
    copies: social.copies,
    bookedCopies: social.bookedCopies,
    stars: social.stars,
    mostCopied: social.mostCopied,
    firstTrip: cards[0]?.s.title ?? null,
  };
}

/** The social half of Wrapped: copies, booked copies and stars the traveler earned that year. */
export async function wrappedSocial(db: Db, userId: string, year: number): Promise<{ copies: number; bookedCopies: number; stars: number; mostCopied: Wrapped["mostCopied"] }> {
  if (!isUuid(userId)) return { copies: 0, bookedCopies: 0, stars: 0, mostCopied: null };
  const from = new Date(Date.UTC(year, 0, 1));
  const to = new Date(Date.UTC(year + 1, 0, 1));
  const [c] = await db<{ copies: number; booked: number; stars: number }[]>`
    select
      (select count(*)::int from trip_forks where author_id = ${userId} and counts and locked_at >= ${from} and locked_at < ${to}) as copies,
      (select count(*)::int from trip_forks where author_id = ${userId} and counts and booked_at >= ${from} and booked_at < ${to}) as booked,
      (select count(*)::int from stars where receiver_id = ${userId} and created_at >= ${from} and created_at < ${to}) as stars`;
  const [top] = await db<{ title: string; share_token: string | null; n: number }[]>`
    select t.title, t.share_token, count(*)::int as n from trip_forks f join trips t on t.id = f.source_trip_id
    where f.author_id = ${userId} and f.counts and f.locked_at >= ${from} and f.locked_at < ${to}
    group by t.id order by n desc limit 1`;
  return { copies: c?.copies ?? 0, bookedCopies: c?.booked ?? 0, stars: c?.stars ?? 0, mostCopied: top ? { title: top.title, copies: top.n, shareToken: top.share_token } : null };
}

/**
 * "Koolee sends travelers back": published trips to a destination, booked or verified first, optionally from one
 * city's airports. Public data only (what the trip page already shows).
 */
export async function tripsTo(db: Db, args: { destination: string; airports?: readonly string[]; limit?: number; viewer?: string | null }): Promise<FeedItem[]> {
  return (await tripsToPage(db, args)).items;
}

const RANK = (db: Db) => db`(case p.verified when 'verified' then 0 when 'booked' then 1 else 2 end)`;
const encCursor = (rank: number, at: Date, id: string): string => Buffer.from(`${rank}|${at.toISOString()}|${id}`, "utf8").toString("base64url");
function decCursor(raw: string | null | undefined): { rank: number; at: Date; id: string } | null {
  if (!raw) return null;
  try {
    const [r, at, id] = Buffer.from(raw, "base64url").toString("utf8").split("|");
    const rank = Number(r);
    if (![0, 1, 2].includes(rank) || !at || Number.isNaN(Date.parse(at)) || !id || !isUuid(id)) return null;
    return { rank, at: new Date(at), id };
  } catch {
    return null;
  }
}

/**
 * Trips to a place, verified ones first, then the newest: the "Trips to …" page and the partner API. Seen as `viewer`
 * (their saves, copies and mutes apply) and paged with a cursor that holds the last trip's place in that order.
 */
export async function tripsToPage(db: Db, args: { destination: string; airports?: readonly string[]; limit?: number; viewer?: string | null; cursor?: string | null }): Promise<{ items: FeedItem[]; next: string | null }> {
  const key = destinationKey(args.destination);
  if (!key) return { items: [], next: null };
  const viewer = isUuid(args.viewer) ? args.viewer : null;
  const limit = Math.max(1, Math.min(args.limit ?? 6, 24));
  const airports = (args.airports ?? []).filter((a) => /^[A-Z]{3}$/.test(a));
  const c = decCursor(args.cursor);
  const after = c ? db`and (${RANK(db)} > ${c.rank} or (${RANK(db)} = ${c.rank} and (p.visible_from, p.id) < (${c.at}, ${c.id}::uuid)))` : db``;
  const where = db`${liveWhere(db, viewer)} and (p.destination_key = ${key} or p.destination_key like ${`${key}%`}) ${airports.length ? db`and p.origin_airport in ${db(airports)}` : db``} ${after}`;
  const rows = await postRows(db, viewer, where, db`${RANK(db)}, p.visible_from desc, p.id desc`, limit + 1);
  const page = rows.slice(0, limit);
  const last = rows.length > limit ? page[page.length - 1] : null;
  const rankOf = (v: string): number => (v === "verified" ? 0 : v === "booked" ? 1 : 2);
  return {
    items: page.map((r) => toFeedItem(r, viewer)),
    next: last?.visible_from ? encCursor(rankOf(last.verified), new Date(last.visible_from), last.id) : null,
  };
}
