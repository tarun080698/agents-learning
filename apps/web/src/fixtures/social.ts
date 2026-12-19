import type { ReportRow } from "@/lib/social/api";
import type { FeedItem, GroupState, GroupTally, NotificationItem, PostDetail, PostDraft, Profile, ProfileCard, Question, TripView } from "@trip/protocol";

/**
 * Sample social objects for /dev/social: the timeline, a public trip page, a profile and the composer, with no
 * database. Every number here is a sample, and the demo flag is set where a real page would show it.
 */

const card = (handle: string, name: string, extra: Partial<ProfileCard> = {}): ProfileCard => ({
  userId: `u-${handle}`, handle, name, avatar: null, tick: null, tickReason: null, homeAirport: "JFK", demo: false, ...extra,
});

export const MAYA = card("maya_lee", "Maya Lee", { tick: "trusted_guide", tickReason: "14 people booked trips copied from Maya, across 3 verified trips." });
export const OMAR = card("omar_k", "Omar Khalil", { tick: "verified_traveler", tickReason: "Took a trip with 4 bookings checked against the plan.", homeAirport: "EWR" });
export const JUNE = card("june_travels", "June Park", { homeAirport: "BOS" });
export const TEAM = card("tripstudio_team", "Trip Studio team", { demo: true });

const NOW = Date.now();
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();

const base = (over: Partial<FeedItem> & Pick<FeedItem, "id" | "author" | "summary">): FeedItem => ({
  shareToken: `fixture-${over.id}`, caption: "", moments: [], verified: "planned", media: [],
  stats: { copies: 0, bookedCopies: 0, saves: 0, views: 0, questions: 0 },
  visibleFrom: ago(5), earns: false, demo: false, viewer: { saved: false, self: false, copied: false }, reason: null, ...over,
});

export const FEED: FeedItem[] = [
  base({
    id: "p-lisbon", author: MAYA, verified: "verified", earns: true, reason: "From JFK", visibleFrom: ago(3),
    caption: "Seven slow days between Lisbon and Porto. We skipped Sintra on a Saturday (thank me later) and took the train up the coast instead of flying. The tasca in Alfama on day two is the meal I still think about.",
    stats: { copies: 38, bookedCopies: 9, saves: 112, views: 2400, questions: 4 },
    summary: {
      title: "Lisbon and Porto, slowly", destination: "Portugal", country: "Portugal", start: "2026-10-03", end: "2026-10-10", nights: 7,
      days: [{ index: 0, title: "Alfama" }], travelers: { adults: 2, children: 0 }, origin: "JFK", way: "flight",
      bases: [{ name: "Lisbon", nights: 4, lat: 38.72, lng: -9.14 }, { name: "Porto", nights: 3, lat: 41.15, lng: -8.61 }],
      path: [{ lat: 40.64, lng: -73.78 }, { lat: 38.72, lng: -9.14 }, { lat: 41.15, lng: -8.61 }, { lat: 40.64, lng: -73.78 }],
      cost: { currency: "USD", total: 2360, perPerson: 1180, spentPerPerson: 1265, spentBasis: "both", spentComplete: true, unpriced: 0 },
      cover: null, photos: [], highlights: ["Tram 28 at 8 am", "Port lodges"], pace: "relaxed",
    },
    media: [
      { id: "m1", kind: "image", src: null, alt: "Tiled facades in Alfama", width: 1600, height: 1000, durationMs: null, dayIndex: 1, url: null, provider: null, embed: null },
      { id: "m2", kind: "image", src: null, alt: "Ribeira at dusk", width: 1200, height: 1200, durationMs: null, dayIndex: 5, url: null, provider: null, embed: null },
      { id: "m3", kind: "embed", src: null, alt: "", width: null, height: null, durationMs: null, dayIndex: null, url: "https://www.instagram.com/reel/C0abcDEF123/", provider: "instagram", embed: { title: "Tram 28 before the crowds", author: "@maya.lee", thumbnail: null, frame: "https://www.instagram.com/reel/C0abcDEF123/embed" } },
    ],
  }),
  base({
    id: "p-vietnam", author: OMAR, verified: "booked", reason: "On your wishlist", visibleFrom: ago(26),
    caption: "Four nights in central Vietnam from Newark. Lantern boats on the Thu Bon, one day at My Son, and a beach morning in Da Nang before the long flight home.",
    stats: { copies: 12, bookedCopies: 3, saves: 41, views: 860, questions: 1 }, viewer: { saved: true, self: false, copied: false },
    summary: {
      title: "Central Vietnam in five days", destination: "Central Vietnam", country: "Vietnam", start: "2027-02-22", end: "2027-02-26", nights: 4,
      days: [], travelers: { adults: 2, children: 1 }, origin: "EWR", way: "flight",
      bases: [{ name: "Hoi An", nights: 3, lat: 15.88, lng: 108.33 }, { name: "Da Nang", nights: 1, lat: 16.05, lng: 108.2 }],
      path: [{ lat: 40.69, lng: -74.17 }, { lat: 15.88, lng: 108.33 }, { lat: 16.05, lng: 108.2 }, { lat: 40.69, lng: -74.17 }],
      cost: { currency: "USD", total: 4290, perPerson: 1430, spentPerPerson: null, unpriced: 1 },
      cover: null, photos: [], highlights: [], pace: "moderate",
    },
  }),
  base({
    id: "p-boston", author: TEAM, verified: "planned", demo: true, visibleFrom: ago(80),
    caption: "A sample weekend to show how the timeline works: train up from New York, two nights, a lot of walking.",
    summary: {
      title: "Boston by train", destination: "Boston", country: "United States", start: "2026-11-13", end: "2026-11-15", nights: 2,
      days: [], travelers: { adults: 1, children: 0 }, origin: "New York", way: "train",
      bases: [{ name: "Back Bay", nights: 2, lat: 42.35, lng: -71.08 }],
      path: [{ lat: 40.75, lng: -73.99 }, { lat: 42.35, lng: -71.08 }, { lat: 40.75, lng: -73.99 }],
      cost: { currency: "USD", total: 640, perPerson: 640, spentPerPerson: null, unpriced: 0 },
      cover: null, photos: [], highlights: [], pace: "packed",
    },
  }),
];

export const PROFILE: Profile = {
  ...MAYA, bio: "Slow mornings, long lunches, one museum a day. Mostly trains once I land.", createdAt: "2026-03-02T10:00:00.000Z",
  stats: { trips: 3, stars: 38, copies: 38, bookedCopies: 9, followers: 41, following: 7 },
  viewer: { self: false, following: true, muted: false, signedIn: true },
};

export const QUESTIONS: Question[] = [
  { id: "q1", body: "Was the riverside hotel in Porto noisy at night? We are light sleepers.", place: "Porto", answer: "Only on Friday, when the bars by the river were busy. Ask for a room on the back side and you will not hear a thing.", answeredAt: ago(2), createdAt: ago(20), asker: JUNE, mine: false },
  { id: "q2", body: "Would day three work with a five-year-old?", place: null, answer: null, answeredAt: null, createdAt: ago(1), asker: OMAR, mine: false },
];

export function postDetail(item: FeedItem = FEED[0]!): PostDetail {
  return {
    ...item, status: "published", spend: [{ label: "Food and drink", amount: 610 }, { label: "Trains and trams", amount: 140 }, { label: "Museums", amount: 85 }],
    changeNotes: "I would give Porto one more night and skip the day trip to Sintra. Book the Livraria Lello slot online; the line is the whole morning otherwise.",
    moments: [
      { title: "Tram 28 at eight in the morning", dayIndex: 1, note: "Empty, cold, perfect. By ten it was a queue around the block." },
      { title: "The tasca with no menu", dayIndex: 1, note: "They bring what they cooked. We went back on the last night." },
      { title: "Train up the coast", dayIndex: 4, note: "Sit on the left side for the sea." },
    ],
    lineage: { handle: "june_travels", title: "Portugal for first-timers", shareToken: "fixture-june" },
  };
}

export function draftFixture(): PostDraft {
  const d = postDetail();
  return {
    id: "draft-1", tripId: "fixture", status: "draft", caption: d.caption, moments: d.moments, changeNotes: d.changeNotes, spend: [],
    media: [], summary: d.summary, verified: d.verified, publishWhen: "home", visibleFrom: null, earns: true, shareToken: d.shareToken, author: MAYA,
  };
}

export const NOTIFICATIONS: NotificationItem[] = [
  { id: "n1", kind: "copied", actor: JUNE, text: "June Park copied Lisbon and Porto, slowly.", href: "/share/fixture-p-lisbon", createdAt: ago(0.5), read: false },
  { id: "n2", kind: "question", actor: OMAR, text: "Omar Khalil asked about Lisbon and Porto, slowly: “Would day three work with a five-year-old?”", href: "/share/fixture-p-lisbon#ask", createdAt: ago(1), read: false },
  { id: "n3", kind: "booked_copy", actor: null, text: "Someone booked a trip copied from Lisbon and Porto, slowly. That counts as three stars.", href: null, createdAt: ago(30), read: true },
  { id: "n4", kind: "tick", actor: null, text: "You are now a Trusted guide: 14 people booked trips copied from yours.", href: "/u/maya_lee", createdAt: ago(80), read: true },
];

/**
 * A group around a fixture trip: Maya organizes, June and Omar joined. Votes sit on the first open choice and the
 * first open this-or-that, so tallies show on both. `you` picks whose eyes the page is seen through.
 */
export function groupFixture(view: TripView, you: "organizer" | "member" = "organizer"): GroupState {
  const opts = view.feed.find((c) => c.payload.type === "options" && c.payload.chosenId == null);
  const duel = view.feed.find((c) => c.payload.type === "duel" && c.payload.picked == null);
  const tallies: GroupTally[] = [];
  if (opts && opts.payload.type === "options") {
    const [a, b] = opts.payload.optionIds;
    tallies.push({ target: `slot:${opts.payload.slotId}`, counts: { ...(a ? { [a]: 2 } : {}), ...(b ? { [b]: 1 } : {}) }, voters: { ...(a ? { [a]: [JUNE, OMAR] } : {}), ...(b ? { [b]: [MAYA] } : {}) }, mine: you === "organizer" ? (b ?? null) : (a ?? null) });
  }
  if (duel) tallies.push({ target: `duel:${duel.id}`, counts: { a: 1, b: 2 }, voters: { a: [OMAR], b: [JUNE, MAYA] }, mine: you === "organizer" ? "b" : "b" });
  const me = you === "organizer" ? MAYA : JUNE;
  return {
    tripId: view.trip.id, title: view.trip.title, status: view.trip.status, you: { userId: me.userId, role: you }, maxMembers: 12, tallies,
    members: [
      { profile: MAYA, role: "organizer", shareWeight: 1, joinedAt: ago(200) },
      { profile: JUNE, role: "member", shareWeight: 1, joinedAt: ago(60) },
      { profile: OMAR, role: "member", shareWeight: 0, joinedAt: ago(20) },
    ],
    invite: you === "organizer" ? { token: "fixture-invite", url: "http://localhost:4100/join/fixture-invite", expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(), usesLeft: 9 } : null,
  };
}

/** Two reported posts for the moderator queue: one reported twice for two reasons, one held automatically. */
export const REPORTS: ReportRow[] = [
  { id: "r1", postId: "p-lisbon", shareToken: "fixture-p-lisbon", title: "Lisbon and Porto, slowly", author: { handle: "maya_lee", name: "Maya Lee" }, reason: "spam", detail: "Every photo links to the same hotel.", count: 2, createdAt: ago(7), status: "published", reasons: { spam: 1, fake: 1 } },
  { id: "r2", postId: "p-vietnam", shareToken: "fixture-p-vietnam", title: "Central Vietnam in five days", author: { handle: "omar_k", name: "Omar Khalil" }, reason: "unsafe", detail: null, count: 3, createdAt: ago(30), status: "hidden", reasons: { unsafe: 3 } },
];
