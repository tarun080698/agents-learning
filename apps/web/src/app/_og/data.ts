import type { FeedItem } from "@trip/protocol";
import { buildSummary, cleanTitle, feed, invitePreview, postForShareToken, postsByAuthor, profileByHandle, tripsTo } from "@trip/social";
import { airportByCode } from "@/lib/airports";
import { getEngine } from "@/lib/server/engine";
import { airportCode, coverOf, placeSlug } from "@/lib/social/format";
import { softly } from "@/lib/social/server";
import { photoDataUrl } from "./photo";
import { inviteCard, placeCard, plainInviteCard, plainBrandCard, plainShareCard, profileCard, tripCard, type CardData } from "./text";

/*
 * What each card may know, read through the same server functions the pages use, always as a signed-out visitor
 * (viewer null): a link preview is fetched by a chat app's bot, never by the person who shared it.
 */

/** A route parameter as text (Next hands some over still encoded; a malformed one stays as it came). */
export function decoded(param: string): string {
  try {
    return decodeURIComponent(param);
  } catch {
    return param;
  }
}

/** /share/[token]: the published post, else the shared plan's title, else the brand. */
export async function shareCardData(token: string): Promise<CardData> {
  if (!token || token.length > 200) return plainShareCard(null);
  const post = await softly("og post", (db) => postForShareToken(db, token, null));
  if (post) return tripCard(post, await photoDataUrl(coverOf(post)));
  let title: string | null = null;
  try {
    const { engine, db } = getEngine();
    const d = await engine.getSharedDossier(db, { shareToken: token });
    title = d ? cleanTitle(d.title) : null;
  } catch {
    title = null;
  }
  return plainShareCard(title);
}

/** /u/[handle]: the profile and its three most-copied trips. */
export async function profileCardData(handle: string): Promise<CardData> {
  const h = decoded(handle).trim().replace(/^@/, "");
  if (!h || h === "me" || h.length > 40) return plainBrandCard();
  const profile = await softly("og profile", (db) => profileByHandle(db, h, null));
  if (!profile) return plainBrandCard();
  const posts = (await softly("og profile posts", (db) => postsByAuthor(db, profile.userId, null, { limit: 60 }))) ?? [];
  return profileCard(profile, posts);
}

/**
 * /join/[token]: the trip and its organizer, while the invite is open. The route is read from the organizer's own
 * trip (they own it, so this is the plan their invite leads to); no other member is looked up.
 */
export async function inviteCardData(token: string): Promise<CardData> {
  const p = await softly("og invite", (db) => invitePreview(db, token));
  if (!p || !p.open) return plainInviteCard();
  let summary: ReturnType<typeof buildSummary> | null = null;
  if (p.organizer) {
    try {
      const { engine, db } = getEngine();
      const d = await engine.getDossier(db, { tripId: p.tripId, userId: p.organizer.userId });
      summary = d ? buildSummary(d, { showSpent: false }) : null;
    } catch {
      summary = null;
    }
  }
  return inviteCard(cleanTitle(p.title), p.organizer?.name ?? null, summary);
}

export const PLACE_CAP = 24;

/** The place as people wrote it ("Hội An"), from a trip whose key matches; else the slug in title case (as /to does). */
function nameOf(slug: string, items: readonly FeedItem[]): string {
  const exact = items.find((i) => placeSlug(i.summary.destination) === slug);
  if (exact) return exact.summary.destination;
  return slug.split("-").filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
}

/**
 * /to/[destination]: published trips there, booked and verified first. Read the way the page reads them (the slug
 * of the parameter). An image route gets no query string, so /to/x?from=JFK shares the card of /to/x.
 */
export async function destinationCardData(destination: string): Promise<CardData> {
  const slug = placeSlug(decoded(destination));
  if (!slug) return plainBrandCard();
  const items = (await softly("og trips to", (db) => tripsTo(db, { destination: slug, limit: PLACE_CAP }))) ?? [];
  const name = nameOf(slug, items);
  const country = items.find((i) => i.summary.country && i.summary.country !== name)?.summary.country ?? null;
  return placeCard("Trips to", name, items, { cap: PLACE_CAP, where: country });
}

/** /from/[airport]: published trips that left from that airport's city (the page's own feed, read signed out). An unknown code gets the brand. */
export async function airportCardData(airport: string): Promise<CardData> {
  const code = airportCode(decoded(airport));
  if (!code) return plainBrandCard();
  const page = await softly("og trips from", (db) => feed(db, { viewer: null, tab: "airport", airport: code, limit: PLACE_CAP }));
  const city = airportByCode(code)?.city ?? null;
  return placeCard("Trips from", code, page?.items ?? [], { cap: PLACE_CAP, more: Boolean(page?.next), where: city });
}
