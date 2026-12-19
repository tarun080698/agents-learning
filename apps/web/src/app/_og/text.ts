import type { FeedItem, PostSummary, Profile, TickLevel, VerifiedLevel } from "@trip/protocol";
import { airportByCode } from "../../lib/airports";
import { dateRange, plural } from "../../lib/format";
import { formatMoney } from "../../lib/money";

/*
 * What each link-preview card says, worked out from public data before anything is drawn. Pure, so it is tested
 * without the renderer; the cards in cards.tsx only lay these out.
 */

export const OG_W = 1200;
export const OG_H = 630;

/** One stop on the route line: a three-letter airport code, or a place with its nights. */
export interface RouteStop { code: boolean; label: string; nights: number | null }
export interface RouteData { stops: RouteStop[]; more: number }

/** How many characters of route fit on one line of the card (Hanken Grotesk at the route size, codes in mono). */
export const ROUTE_CHARS = 56;

const isCode = (s: string): boolean => /^[A-Za-z]{3}$/.test(s.trim());

/** "JFK → Hội An 3N → Huế 2N": the origin, then each base with its nights, cut to fit with "+N more". */
export function routeOf(s: Pick<PostSummary, "origin" | "bases" | "destination">, budget = ROUTE_CHARS): RouteData {
  const origin = s.origin?.trim() ? { code: isCode(s.origin), label: isCode(s.origin) ? s.origin.trim().toUpperCase() : s.origin.trim(), nights: null } : null;
  const places: RouteStop[] = s.bases.length > 0
    ? s.bases.map((b) => ({ code: false, label: b.name.trim(), nights: b.nights > 0 ? b.nights : null }))
    : s.destination.trim() ? [{ code: false, label: s.destination.trim(), nights: null }] : [];
  const widthOf = (st: RouteStop): number => st.label.length + (st.nights ? ` ${st.nights}N`.length : 0) + 3; // " → "
  const stops: RouteStop[] = origin ? [origin] : [];
  let used = origin ? widthOf(origin) : 0;
  let shown = 0;
  for (const p of places) {
    const tail = places.length - shown - 1 > 0 ? 9 : 0; // room for "+N more"
    if (shown > 0 && used + widthOf(p) + tail > budget) break;
    stops.push(p);
    used += widthOf(p);
    shown++;
  }
  return { stops, more: places.length - shown };
}

/** The route as plain text, for alt text and tests. */
export function routeString(r: RouteData): string {
  const parts = r.stops.map((s) => (s.nights ? `${s.label} ${s.nights}N` : s.label));
  return `${parts.join(" → ")}${r.more > 0 ? ` +${r.more} more` : ""}`;
}

/** A display size for a title that has `width` px and `lines` lines, between `min` and `max` px. */
export function titleSize(title: string, o: { width: number; lines: number; max: number; min: number; em?: number }): number {
  const chars = Math.max(1, [...title.trim()].length);
  const em = o.em ?? 0.44; // Instrument Serif's average advance, in ems
  // Each line holds width / (size * em) characters; leave a little for word breaks.
  const fit = (o.width * o.lines * 0.86) / (chars * em);
  return Math.round(Math.max(o.min, Math.min(o.max, fit)));
}

/** The name to greet with: the first word, unless the account is a couple or a family ("Dev & Priya"). */
export function firstName(name: string | null | undefined): string | null {
  const n = (name ?? "").trim().replace(/\s+/g, " ");
  if (!n) return null;
  if (/\s(&|and|\+)\s/i.test(n) || /^the\s/i.test(n)) return n.length <= 28 ? n : null;
  return n.split(" ")[0] ?? null;
}

/** "980", "1.2k", "14k". */
export function compact(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1000) return String(v);
  if (v < 10_000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(v / 1000)}k`;
}

/** "Home JFK · New York" when the code is a known airport; the bare code otherwise. */
export function homeLine(code: string | null | undefined): string | null {
  const c = code?.trim().toUpperCase();
  if (!c || !isCode(c)) return null;
  const city = airportByCode(c)?.city;
  return city ? `${c} · ${city}` : c;
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter((p) => /\p{L}/u.test(p));
  const a = parts[0]?.[0] ?? "";
  const b = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return (a + b).toUpperCase() || "·";
}

/* ------------------------------------------------------------------ card data */

export interface Author { handle: string; name: string; tick: TickLevel | null }
export interface Stat { label: string; value: string }

export interface TripCardData {
  kind: "trip";
  title: string;
  dates: string | null;
  route: RouteData;
  stats: Stat[];
  verified: VerifiedLevel;
  author: Author;
  demo: boolean;
  /** The cover as a data URL, already fetched; null draws the paper layout. */
  photo: string | null;
}

export interface PlainCardData { kind: "plain"; eyebrow: string; title: string; line: string }

export interface ProfileCardData {
  kind: "profile";
  name: string;
  handle: string;
  tick: TickLevel | null;
  home: string | null;
  stats: Stat[];
  listLabel: string;
  trips: { title: string; note: string }[];
  demo: boolean;
}

export interface InviteCardData { kind: "invite"; title: string; organizer: string | null; route: RouteData | null; dates: string | null }

export interface PlaceCardData {
  kind: "place";
  /** "Trips to" or "Trips from". */
  lead: string;
  place: string;
  /** The country of a destination, or the city of an airport, when it adds something. */
  where: string | null;
  trips: { title: string; note: string; verified: VerifiedLevel }[];
  count: string;
  demo: boolean;
}

export type CardData = TripCardData | PlainCardData | ProfileCardData | InviteCardData | PlaceCardData;

function partyStat(s: Pick<PostSummary, "travelers">): Stat {
  const { adults, children } = s.travelers;
  const n = Math.max(1, adults + children);
  if (n === 1) return { label: "Traveler", value: "Solo" };
  return { label: children > 0 ? `${plural(adults, "adult")}, ${plural(children, "child", "children")}` : "Travelers", value: String(n) };
}

/** The trip card for a published post. Public fields only: nothing a signed-out visitor cannot already read. */
export function tripCard(post: Pick<FeedItem, "summary" | "verified" | "author" | "demo">, photo: string | null): TripCardData {
  const s = post.summary;
  const stats: Stat[] = [];
  if (s.nights > 0) stats.push({ label: s.nights === 1 ? "Night" : "Nights", value: String(s.nights) });
  stats.push(partyStat(s));
  if (s.cost.perPerson > 0) stats.push({ label: "Per person", value: formatMoney(s.cost.perPerson, s.cost.currency) });
  return {
    kind: "trip",
    title: s.title.trim() || s.destination,
    dates: dateRange(s.start, s.end) || null,
    route: routeOf(s),
    stats,
    verified: post.verified,
    author: { handle: post.author.handle, name: post.author.name, tick: post.author.tick },
    demo: post.demo || post.author.demo,
    photo,
  };
}

/** A share link without a published post: the trip's title and the brand, nothing else. */
export function plainShareCard(title: string | null): PlainCardData {
  return title
    ? { kind: "plain", eyebrow: "A trip plan, shared", title, line: "Planned in Trip Studio. Open it to see the plan, or copy it and make it yours." }
    : { kind: "plain", eyebrow: "Trip Studio", title: "From one sentence to a trip you would actually book", line: "Plan it, book it, share it." };
}

/** The profile card: the person, their counts and their three most-copied trips (or latest, before any copies). */
export function profileCard(p: Pick<Profile, "name" | "handle" | "tick" | "homeAirport" | "demo" | "stats">, posts: readonly Pick<FeedItem, "summary" | "stats" | "demo">[]): ProfileCardData {
  const copied = posts.filter((x) => x.stats.copies > 0).sort((a, b) => b.stats.copies - a.stats.copies || b.stats.bookedCopies - a.stats.bookedCopies);
  const list = copied.length > 0 ? copied : posts;
  const trips = list.slice(0, 3).map((x) => ({
    title: x.summary.title.trim() || x.summary.destination,
    note: copied.length > 0 ? plural(x.stats.copies, "copy", "copies") : plural(x.summary.nights, "night"),
  }));
  const stats: Stat[] = [
    { label: p.stats.trips === 1 ? "Trip" : "Trips", value: compact(p.stats.trips) },
    { label: p.stats.stars === 1 ? "Star" : "Stars", value: compact(p.stats.stars) },
    { label: p.stats.copies === 1 ? "Copy" : "Copies", value: compact(p.stats.copies) },
  ];
  return {
    kind: "profile",
    name: p.name.trim() || `@${p.handle}`,
    handle: p.handle,
    tick: p.tick,
    home: homeLine(p.homeAirport),
    stats,
    listLabel: trips.length === 0 ? "" : copied.length > 0 ? "Most copied" : "Latest trips",
    trips,
    demo: p.demo,
  };
}

/** Nothing to show (an unknown profile, place or airport code): the brand. */
export const plainBrandCard = (): PlainCardData => ({ kind: "plain", eyebrow: "Trip Studio", title: "Trips worth copying, from people who took them", line: "Plan it, book it, share it." });

/** The invite card. Only the organizer is named: never the other travelers. */
export function inviteCard(title: string, organizerName: string | null, s: Pick<PostSummary, "origin" | "bases" | "destination" | "start" | "end"> | null): InviteCardData {
  const route = s ? routeOf(s) : null;
  return {
    kind: "invite",
    title: title.trim() || "a trip",
    organizer: firstName(organizerName),
    route: route && route.stops.length > 0 ? route : null,
    dates: s ? dateRange(s.start, s.end) || null : null,
  };
}

/** Expired, revoked or unknown invites: no trip, no names. */
export const plainInviteCard = (): PlainCardData => ({ kind: "plain", eyebrow: "A trip invite", title: "Plan the trip together", line: "Ask the organizer for a new link to join." });

/** "Trips to Hội An": three titles and how many there are ("24+" when the list was cut off). */
export function placeCard(lead: "Trips to" | "Trips from", place: string, items: readonly Pick<FeedItem, "summary" | "verified" | "author" | "demo">[], o: { cap: number; more?: boolean; where?: string | null }): PlaceCardData {
  const n = items.length;
  const where = o.where?.trim() && o.where.trim().toLowerCase() !== place.trim().toLowerCase() ? o.where.trim() : null;
  return {
    kind: "place",
    lead,
    place: place.trim(),
    where,
    trips: items.slice(0, 3).map((x) => ({
      title: x.summary.title.trim() || x.summary.destination,
      note: [plural(x.summary.nights, "night"), `@${x.author.handle}`].join(" · "),
      verified: x.verified,
    })),
    count: n === 0 ? "No trips yet" : o.more || n >= o.cap ? `${n}+ trips` : plural(n, "trip"),
    demo: n > 0 && items.slice(0, 3).every((x) => x.demo || x.author.demo),
  };
}
