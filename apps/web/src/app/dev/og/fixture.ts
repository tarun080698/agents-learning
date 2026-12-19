import type { FeedItem, PostSummary, Profile, ProfileCard } from "@trip/protocol";
import { inviteCard, placeCard, plainInviteCard, plainBrandCard, plainShareCard, profileCard, tripCard, type CardData } from "../../_og/text";

/*
 * Made-up trips and people for the link-preview fixture (/dev/og/<case>) and the card tests. The demo seed has no
 * ticks, copies, booked trips or open invites, so these cover the states it cannot.
 */

type Item = Pick<FeedItem, "summary" | "verified" | "author" | "demo" | "stats">;

const person = (handle: string, name: string, tick: ProfileCard["tick"] = null, demo = false): ProfileCard => ({ userId: `user-${handle}`, handle, name, avatar: null, tick, tickReason: null, homeAirport: "JFK", demo });

export function summary(o: Partial<PostSummary> & Pick<PostSummary, "title">): PostSummary {
  return {
    destination: o.title, country: null, start: "2026-05-02", end: "2026-05-09", nights: 7, days: [],
    travelers: { adults: 2, children: 0 }, origin: "JFK", way: "flight", bases: [], path: [], home: null,
    cost: { currency: "USD", total: 4280, perPerson: 2140, spentPerPerson: null, unpriced: 0 },
    cover: null, photos: [], highlights: [], pace: "moderate",
    ...o,
  };
}

const stats = (copies: number, bookedCopies = 0): FeedItem["stats"] => ({ copies, bookedCopies, saves: 0, views: 0, questions: 0 });

export const LISBON: Item = {
  summary: summary({ title: "Lisbon and Porto", destination: "Portugal", bases: [{ name: "Lisbon", nights: 4, lat: 38.72, lng: -9.14 }, { name: "Porto", nights: 3, lat: 41.15, lng: -8.61 }] }),
  verified: "verified", author: person("ana_on_trains", "Ana Ribeiro", "verified_traveler"), demo: false, stats: stats(27, 6),
};

export const HOI_AN: Item = {
  summary: summary({
    title: "Hội An and Huế", destination: "Vietnam", start: "2026-12-10", end: "2026-12-15", nights: 5, travelers: { adults: 2, children: 1 },
    bases: [{ name: "Hội An", nights: 3, lat: 15.88, lng: 108.33 }, { name: "Huế", nights: 2, lat: 16.46, lng: 107.59 }],
    cost: { currency: "USD", total: 3900, perPerson: 1300, spentPerPerson: null, unpriced: 0 },
  }),
  verified: "booked", author: person("maya_eats", "Maya Okafor", "trusted_guide"), demo: false, stats: stats(14, 3),
};

export const JAPAN: Item = {
  summary: summary({
    title: "Three weeks across Japan: Tokyo, Kyoto, Osaka, Hiroshima and the islands of the Seto Inland Sea", destination: "Japan", nights: 20,
    travelers: { adults: 1, children: 0 }, origin: "SFO",
    bases: [["Tokyo", 5], ["Hakone", 1], ["Kyoto", 4], ["Nara", 1], ["Osaka", 3], ["Hiroshima", 2], ["Naoshima", 2], ["Takamatsu", 2]].map(([name, nights]) => ({ name: String(name), nights: Number(nights), lat: null, lng: null })),
    cost: { currency: "USD", total: 0, perPerson: 0, spentPerPerson: null, unpriced: 4 },
  }),
  verified: "planned", author: person("sam_goes_solo", "Sam Lee", null, true), demo: true, stats: stats(3),
};

export const MEXICO: Item = {
  summary: summary({ title: "Oaxaca for the food", destination: "Mexico", nights: 6, bases: [{ name: "Oaxaca", nights: 6, lat: null, lng: null }], cost: { currency: "MXN", total: 52000, perPerson: 26000, spentPerPerson: null, unpriced: 0 } }),
  verified: "planned", author: person("dev_and_priya", "Dev & Priya"), demo: false, stats: stats(9, 1),
};

const PROFILE: Pick<Profile, "name" | "handle" | "tick" | "homeAirport" | "demo" | "stats"> = {
  name: "Ana Ribeiro", handle: "ana_on_trains", tick: "verified_traveler", homeAirport: "JFK", demo: false,
  stats: { trips: 7, stars: 48, copies: 1240, bookedCopies: 61, followers: 300, following: 12 },
};

export const OG_CASES = {
  "trip-paper": () => tripCard(LISBON, null),
  "trip-photo": (photo: string | null) => tripCard(HOI_AN, photo),
  "trip-long": () => tripCard(JAPAN, null),
  "trip-long-photo": (photo: string | null) => tripCard(JAPAN, photo),
  "plain-share": () => plainShareCard("Lisbon and Porto"),
  "plain-brand": () => plainShareCard(null),
  "profile": () => profileCard(PROFILE, [MEXICO, LISBON, HOI_AN, JAPAN]),
  "profile-new": () => profileCard({ ...PROFILE, name: "Dev & Priya", handle: "dev_and_priya", tick: null, homeAirport: null, stats: { trips: 0, stars: 0, copies: 0, bookedCopies: 0, followers: 0, following: 0 } }, []),
  "profile-plain": () => plainBrandCard(),
  "invite": () => inviteCard("Hội An and Huế", "Maya Okafor", HOI_AN.summary),
  "invite-long": () => inviteCard("Three weeks across Japan with the whole family", null, null),
  "invite-plain": () => plainInviteCard(),
  "place": () => placeCard("Trips to", "Hội An", [HOI_AN, LISBON, JAPAN, MEXICO, LISBON, HOI_AN, JAPAN, MEXICO, LISBON, HOI_AN, JAPAN, MEXICO], { cap: 24, where: "Vietnam" }),
  "place-from": () => placeCard("Trips from", "JFK", [LISBON, HOI_AN, MEXICO, JAPAN], { cap: 24, more: true, where: "New York" }),
  "place-empty": () => placeCard("Trips to", "Ulaanbaatar", [], { cap: 24 }),
} satisfies Record<string, (photo: string | null) => CardData>;

export type OgCase = keyof typeof OG_CASES;
export const isOgCase = (s: string): s is OgCase => Object.hasOwn(OG_CASES, s);
