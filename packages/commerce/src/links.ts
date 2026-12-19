import type { LinkPartner, LinkProduct, OfferLink, TripLinks } from "@trip/protocol";
import { airportOf } from "@trip/knowledge";
import { partnerIds, type Env, type PartnerIds } from "./config";
import { CommerceError, isUuid, shortId, type Db, type Sql } from "./db";
import { departure, destinationName, planActivities, readRoute, readStays, stayWindow, type PlanDossier } from "./plan";

/*
 * Phase 1: links to partners. Each is built from our partner id when it is set (affiliate: true) and from the plain
 * partner search page when it is not (affiliate: false). The page never links to a partner directly: every link is
 * our /go/<id>, which records the click, puts the click id in the partner's sub-id parameter (so a commission report
 * names the click) and redirects.
 */

export interface BuiltLink {
  partner: LinkPartner;
  product: LinkProduct;
  /** Where /go sends the traveler (before the click id is added). */
  dest: string;
  /** The partner's sub-id query parameter that carries our click id; null when the partner has none we know. */
  subParam: string | null;
  affiliate: boolean;
}

const enc = encodeURIComponent;

/** Activity tickets: GetYourGuide with our id, else Viator with our id, else GetYourGuide's plain search. */
export function activityLink(query: string, ids: PartnerIds): BuiltLink {
  if (ids.gygPartnerId) {
    return { partner: "getyourguide", product: "activity", dest: `https://www.getyourguide.com/s/?q=${enc(query)}&partner_id=${enc(ids.gygPartnerId)}`, subParam: "cmp", affiliate: true };
  }
  if (ids.viatorPid) {
    return { partner: "viator", product: "activity", dest: `https://www.viator.com/searchResults/all?text=${enc(query)}&pid=${enc(ids.viatorPid)}&mcid=42383&medium=link`, subParam: "campaign", affiliate: true };
  }
  return { partner: "getyourguide", product: "activity", dest: `https://www.getyourguide.com/s/?q=${enc(query)}`, subParam: null, affiliate: false };
}

export interface HotelQuery { name: string; place: string | null; checkIn: string | null; checkOut: string | null; adults: number; children: number; rooms: number }

/** Booking.com's search for this hotel and these dates. */
export function bookingSearchUrl(q: HotelQuery): string {
  const p = new URLSearchParams({ ss: [q.name, q.place].filter(Boolean).join(", ") });
  if (q.checkIn) p.set("checkin", q.checkIn);
  if (q.checkOut) p.set("checkout", q.checkOut);
  p.set("group_adults", String(Math.max(1, q.adults)));
  p.set("group_children", String(Math.max(0, q.children)));
  p.set("no_rooms", String(Math.max(1, q.rooms)));
  return `https://www.booking.com/searchresults.html?${p.toString()}`;
}

/** Hotels: Booking.com through Awin (our publisher id plus Booking.com's advertiser id), else the plain search. */
export function hotelLink(q: HotelQuery, ids: PartnerIds): BuiltLink {
  const target = bookingSearchUrl(q);
  if (ids.awinId && ids.awinBookingMid) {
    return { partner: "booking", product: "hotel", dest: `https://www.awin1.com/cread.php?awinmid=${enc(ids.awinBookingMid)}&awinaffid=${enc(ids.awinId)}&ued=${enc(target)}`, subParam: "clickref", affiliate: true };
  }
  return { partner: "booking", product: "hotel", dest: target, subParam: null, affiliate: false };
}

const countryName = (iso2: string | null): string | null => {
  if (!iso2 || !/^[A-Z]{2}$/.test(iso2)) return null;
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(iso2) ?? null; } catch { return null; }
};
const slug = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** eSIM: Airalo's page for the country, through our Impact tracking link when it is set. */
export function esimLink(countryIso2: string | null, ids: PartnerIds): BuiltLink {
  const name = countryName(countryIso2);
  const target = name ? `https://www.airalo.com/${slug(name)}-esim` : "https://www.airalo.com/";
  if (ids.airaloRef) {
    const u = new URL(ids.airaloRef);
    u.searchParams.set("u", target);
    return { partner: "airalo", product: "esim", dest: u.toString(), subParam: "subId1", affiliate: true };
  }
  return { partner: "airalo", product: "esim", dest: target, subParam: null, affiliate: false };
}

/** Travel insurance: the partner's affiliate URL as its program gives it, else a plain insurer page. */
export function insuranceLink(ids: PartnerIds): BuiltLink {
  if (ids.insuranceUrl) return { partner: "insurance", product: "insurance", dest: ids.insuranceUrl, subParam: null, affiliate: true };
  return { partner: "insurance", product: "insurance", dest: "https://www.worldnomads.com/travel-insurance", subParam: null, affiliate: false };
}

/** The final partner URL for one click: the click id goes in the partner's sub-id parameter. */
export function withSub(dest: string, subParam: string | null, clickId: string): string {
  if (!subParam) return dest;
  const u = new URL(dest);
  u.searchParams.set(subParam, clickId);
  return u.toString();
}

const PARTNER_NAME: Record<LinkPartner, string> = { getyourguide: "GetYourGuide", viator: "Viator", booking: "Booking.com", airalo: "Airalo", insurance: "our insurance partner", koolee: "Koolee" };
export const partnerName = (p: LinkPartner): string => PARTNER_NAME[p];

/** The FTC line shown next to links that can earn (16 CFR 255; "Earns from bookings" on posts). */
export const DISCLOSURE_US = "We may earn a commission when you book through these links. It never changes your price.";
export const DISCLOSURE_AUTHOR = "We may earn a commission when you book through these links, and the traveler who made this trip gets a share. It never changes your price.";

/* ------------------------------------------------------------------ */
/* Attribution: who a booking from this page credits                    */
/* ------------------------------------------------------------------ */

export interface Credit {
  /** The author a booking would credit (never the viewer themself). */
  userId: string | null;
  /** The trip whose author is credited. */
  sourceTripId: string | null;
  /** The viewer's own copy, when they are on one. */
  forkTripId: string | null;
  /** Whether that author earns right now: their trip's post is published, is not demo content, and is not opted out. */
  earns: boolean;
}

/**
 * Whether a trip's author earns the creator share: only through a real, published post of that trip that has not opted
 * out (`posts.earns`). No post, a draft (never shown, or taken down by its author), a post hidden by reports or removed
 * by a moderator, an opted-out post or a demo post: no creator share (our commission is still recorded). Checked again
 * when each commission arrives, so a post taken down later stops earning from then on.
 */
export async function authorEarns(db: Sql, sourceTripId: string | null, authorId: string | null): Promise<boolean> {
  if (!isUuid(sourceTripId) || !isUuid(authorId)) return false;
  const [p] = await db`select 1 from posts where trip_id = ${sourceTripId} and author_id = ${authorId} and status = 'published' and earns and not demo`;
  return !!p;
}

/**
 * Who earns from a booking made from this trip page. On someone else's trip (a post or share page): its owner. On your
 * own copy of someone's trip: the author of the trip it was copied from. On your own trip: nobody. The author is kept
 * on the link either way; whether they earn is checked again when a commission arrives.
 */
export async function creditFor(db: Sql, a: { tripId: string; ownerId: string; viewerId: string | null }): Promise<Credit> {
  if (a.viewerId !== a.ownerId) return { userId: a.ownerId, sourceTripId: a.tripId, forkTripId: null, earns: await authorEarns(db, a.tripId, a.ownerId) };
  const [f] = await db<{ source_trip_id: string | null; author_id: string }[]>`select source_trip_id, author_id from trip_forks where fork_trip_id = ${a.tripId}`;
  if (!f || f.author_id === a.viewerId) return { userId: null, sourceTripId: f?.source_trip_id ?? null, forkTripId: f ? a.tripId : null, earns: false };
  return { userId: f.author_id, sourceTripId: f.source_trip_id, forkTripId: a.tripId, earns: await authorEarns(db, f.source_trip_id, f.author_id) };
}

/* ------------------------------------------------------------------ */
/* Minting links (one row per trip, viewer, partner, product and item)  */
/* ------------------------------------------------------------------ */

export interface LinkSpec extends BuiltLink { itemRef: string; label: string; title: string; dayIndex: number | null; slotId: string | null; private?: boolean }

export interface LinkContext { tripId: string; postId: string | null; viewerId: string | null; credit: Credit }

/** Stores the links (or refreshes them) and returns them as the page shows them. */
export async function mintLinks(db: Db, ctx: LinkContext, specs: readonly LinkSpec[]): Promise<OfferLink[]> {
  if (specs.length === 0) return [];
  const viewerKey = ctx.viewerId ?? "anon";
  const out: OfferLink[] = [];
  for (const s of specs) {
    const [row] = await db<{ id: string }[]>`
      insert into commerce_links (id, trip_id, post_id, viewer_key, viewer_id, credit_user_id, source_trip_id, fork_trip_id, partner, product, item_ref, label, dest, sub_param, affiliate, private)
      values (${shortId(9)}, ${ctx.tripId}, ${ctx.postId}, ${viewerKey}, ${ctx.viewerId}, ${ctx.credit.userId}, ${ctx.credit.sourceTripId}, ${ctx.credit.forkTripId},
              ${s.partner}, ${s.product}, ${s.itemRef}, ${s.title.slice(0, 200)}, ${s.dest}, ${s.subParam}, ${s.affiliate}, ${s.private ?? false})
      on conflict (trip_id, viewer_key, partner, product, item_ref) do update set
        dest = excluded.dest, sub_param = excluded.sub_param, affiliate = excluded.affiliate, label = excluded.label, post_id = coalesce(excluded.post_id, commerce_links.post_id),
        credit_user_id = excluded.credit_user_id, source_trip_id = excluded.source_trip_id, fork_trip_id = excluded.fork_trip_id, private = excluded.private, updated_at = now()
      returning id`;
    if (!row) continue;
    out.push({
      id: row.id, href: `/go/${row.id}`, partner: s.partner, product: s.product, itemRef: s.itemRef, label: s.label, title: s.title,
      dayIndex: s.dayIndex, slotId: s.slotId, affiliate: s.affiliate, credits: s.affiliate && ctx.credit.userId != null && ctx.credit.earns,
    });
  }
  return out;
}

/** The links a trip page shows: tickets for each activity, each hotel, and an eSIM and insurance for a trip abroad. */
export function linkSpecs(d: PlanDossier, ids: PartnerIds): LinkSpec[] {
  const place = destinationName(d);
  const out: LinkSpec[] = [];
  for (const a of planActivities(d).slice(0, 15)) {
    const l = activityLink(`${a.name} ${a.baseName ?? place}`.trim(), ids);
    out.push({ ...l, itemRef: `activity:${a.activityId}`, label: `Tickets on ${partnerName(l.partner)}`, title: a.name, dayIndex: a.dayIndex, slotId: "days" });
  }
  const { adults, children } = d.brief.travelers;
  for (const s of readStays(d)) {
    const w = stayWindow(d, s.baseId);
    const l = hotelLink({ name: s.name, place: w?.baseName ?? place, checkIn: w?.checkIn ?? null, checkOut: w?.checkOut ?? null, adults, children, rooms: Math.max(1, Math.ceil(adults / 2)) }, ids);
    out.push({ ...l, itemRef: `stay:${s.baseId}`, label: `Hotel on ${partnerName(l.partner)}`, title: s.name, dayIndex: null, slotId: `stay:${s.baseId}` });
  }
  const route = readRoute(d);
  const home = airportOf(departure(d).airport)?.country ?? null;
  const there = airportOf(route?.entryAirport)?.country ?? null;
  if (!home || !there || home !== there) {
    const e = esimLink(there, ids);
    out.push({ ...e, itemRef: "esim", label: `eSIM on ${partnerName(e.partner)}`, title: `eSIM for ${countryName(there) ?? place}`, dayIndex: null, slotId: "logistics" });
    const i = insuranceLink(ids);
    out.push({ ...i, itemRef: "insurance", label: "Travel insurance", title: `Travel insurance for ${place}`, dayIndex: null, slotId: "logistics" });
  }
  return out;
}

/**
 * Every partner link for a trip page, minted for this viewer. `trip.ownerId` decides who is credited (see creditFor);
 * pass `postId` on a post or share page so the click is tied to it.
 */
export async function tripLinks(db: Db, a: { trip: { id: string; ownerId: string }; dossier: PlanDossier; viewerId: string | null; postId?: string | null; env?: Env }): Promise<TripLinks> {
  if (!isUuid(a.trip.id)) throw new CommerceError("not_found", "Trip not found.", 404);
  const credit = await creditFor(db, { tripId: a.trip.id, ownerId: a.trip.ownerId, viewerId: a.viewerId });
  const links = await mintLinks(db, { tripId: a.trip.id, postId: a.postId ?? null, viewerId: a.viewerId, credit }, linkSpecs(a.dossier, partnerIds(a.env)));
  const earning = links.some((l) => l.affiliate);
  const disclosure = !earning ? null : links.some((l) => l.credits) ? DISCLOSURE_AUTHOR : DISCLOSURE_US;
  return { links, disclosure, creditsUserId: credit.earns ? credit.userId : null };
}

/* ------------------------------------------------------------------ */
/* /go/<id>: the click                                                  */
/* ------------------------------------------------------------------ */

export interface ClickResult { clickId: string; url: string; partner: LinkPartner; tripId: string }

/**
 * Records one click and returns where to send the traveler. Null for an unknown link, or a private link (Koolee)
 * opened by anyone but the traveler it was made for.
 */
export async function recordClick(db: Db, a: { linkId: string; viewerId: string | null }): Promise<ClickResult | null> {
  if (!/^[A-Za-z0-9_-]{8,32}$/.test(a.linkId)) return null;
  const [link] = await db<{ id: string; trip_id: string; partner: LinkPartner; dest: string; sub_param: string | null; private: boolean; viewer_id: string | null }[]>`
    select id, trip_id, partner, dest, sub_param, private, viewer_id from commerce_links where id = ${a.linkId}`;
  if (!link) return null;
  if (link.private && (!a.viewerId || a.viewerId !== link.viewer_id)) return null;
  const clickId = shortId(12);
  await db`insert into commerce_clicks (id, link_id, viewer_id) values (${clickId}, ${link.id}, ${isUuid(a.viewerId) ? a.viewerId : null})`;
  return { clickId, url: withSub(link.dest, link.sub_param, clickId), partner: link.partner, tripId: link.trip_id };
}

/** Who a click credits, for a commission report that names it. */
export async function clickAttribution(db: Sql, clickId: string): Promise<{ tripId: string; creditUserId: string | null; sourceTripId: string | null; viewerId: string | null; product: LinkProduct; partner: LinkPartner; postId: string | null } | null> {
  const [r] = await db<{ trip_id: string; credit_user_id: string | null; source_trip_id: string | null; viewer_id: string | null; link_viewer: string | null; product: LinkProduct; partner: LinkPartner; post_id: string | null }[]>`
    select l.trip_id, l.credit_user_id, l.source_trip_id, c.viewer_id, l.viewer_id as link_viewer, l.product, l.partner, l.post_id
    from commerce_clicks c join commerce_links l on l.id = c.link_id where c.id = ${clickId}`;
  if (!r) return null;
  const viewer = r.viewer_id ?? r.link_viewer;
  // Nobody earns a creator share on their own booking.
  return { tripId: r.trip_id, creditUserId: r.credit_user_id && r.credit_user_id !== viewer ? r.credit_user_id : null, sourceTripId: r.source_trip_id, viewerId: viewer, product: r.product, partner: r.partner, postId: r.post_id };
}
