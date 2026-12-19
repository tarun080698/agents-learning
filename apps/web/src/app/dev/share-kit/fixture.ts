import type { PostDetail, PostSummary, ProfileCard } from "@trip/protocol";

/*
 * Fixture posts for /dev/share-kit and the share-kit unit tests. Photos are the repo's CC0 fixture images
 * (public/fixtures), served from the same origin so the canvas stays clean.
 */

const MAYA: ProfileCard = {
  userId: "u_maya", handle: "maya.wanders", name: "Maya Chen", avatar: null,
  tick: "verified_traveler", tickReason: "Took 3 trips she booked here", homeAirport: "JFK", demo: false,
};

const PORTUGAL_SUMMARY: PostSummary = {
  title: "Portugal, slowly: Lisbon to Porto",
  destination: "Portugal",
  country: "Portugal",
  start: "2027-04-12",
  end: "2027-04-21",
  nights: 9,
  days: [
    { index: 0, title: "Land in Lisbon, Alfama at golden hour" },
    { index: 1, title: "Belém, pastéis de nata and the river" },
    { index: 2, title: "Sintra's palaces in the hills" },
    { index: 3, title: "LX Factory, then a fado night" },
    { index: 4, title: "Cascais by the coast train" },
    { index: 5, title: "Train north, Ribeira at dusk" },
    { index: 6, title: "Port lodges of Vila Nova de Gaia" },
    { index: 7, title: "A day in the Douro Valley" },
    { index: 8, title: "Tiles, bookshops and a Foz sunset" },
    { index: 9, title: "Fly home from Porto" },
  ],
  travelers: { adults: 2, children: 0 },
  origin: "JFK",
  home: { lat: 40.6413, lng: -73.7781 },
  way: "flight",
  bases: [
    { name: "Lisbon", nights: 5, lat: 38.7223, lng: -9.1393 },
    { name: "Porto", nights: 4, lat: 41.1579, lng: -8.6291 },
  ],
  // The way in (Lisbon airport), each base, the way home (Porto airport): the shape buildSummary writes.
  path: [
    { lat: 38.7742, lng: -9.1342 },
    { lat: 38.7223, lng: -9.1393 },
    { lat: 41.1579, lng: -8.6291 },
    { lat: 41.2481, lng: -8.6814 },
  ],
  cost: { currency: "USD", total: 6380, perPerson: 3190, spentPerPerson: 2945, unpriced: 0 },
  cover: "/fixtures/oldtown.jpg",
  photos: ["/fixtures/oldtown.jpg", "/fixtures/river.jpg", "/fixtures/basket.jpg", "/fixtures/beach.jpg"],
  highlights: ["Tram 28 before the crowds", "Fado in Alfama", "Quinta lunch above the Douro", "Sunset at Foz"],
  pace: "relaxed",
};

const base = (summary: PostSummary, over: Partial<PostDetail> = {}): PostDetail => ({
  id: "post_pt_01",
  shareToken: "pt9n-lis-opo",
  author: MAYA,
  caption: "Nine slow nights. Trams, tiles, a lot of custard tarts.",
  moments: [
    { title: "Tram 28 at 7am, before the crowds", dayIndex: 1, note: "We rode it end to end twice." },
    { title: "Fado in a room of twelve people", dayIndex: 3, note: "Book the 9pm set; it is quieter." },
    { title: "Lunch at a quinta above the Douro", dayIndex: 7, note: "" },
  ],
  verified: "verified",
  summary,
  media: [
    { id: "m1", kind: "image", src: "/fixtures/river.jpg", alt: "Boats on the river at night", width: 960, height: 640, durationMs: null, dayIndex: 3, url: null, provider: null, embed: null },
    { id: "m2", kind: "image", src: "/fixtures/basket.jpg", alt: "A basket at the market", width: 960, height: 641, durationMs: null, dayIndex: 6, url: null, provider: null, embed: null },
  ],
  stats: { copies: 38, bookedCopies: 9, saves: 212, views: 4810, questions: 6 },
  visibleFrom: "2027-04-22T00:00:00.000Z",
  earns: false,
  demo: false,
  viewer: { saved: false, self: true, copied: false },
  reason: null,
  status: "published",
  changeNotes: "",
  spend: [{ label: "Food and drink", amount: 980 }, { label: "Trains and trams", amount: 210 }],
  lineage: null,
  ...over,
});

export const PORTUGAL_POST: PostDetail = base(PORTUGAL_SUMMARY);

/** Four bases, two weeks: for checking that the cards hold a longer trip. */
const LONG_SUMMARY: PostSummary = {
  ...PORTUGAL_SUMMARY,
  title: "Two weeks across Portugal and Spain, from the Algarve to Madrid",
  destination: "Portugal & Spain",
  country: null,
  start: "2027-09-03",
  end: "2027-09-17",
  nights: 14,
  days: [
    "Land in Lisbon, sleep it off", "Alfama and the castle", "Sintra and the Moorish walls", "Belém and the riverside",
    "South to the Algarve", "Benagil caves by kayak", "Lagos old town and Ponta da Piedade", "A lazy beach day at Praia da Marinha",
    "Over the border to Seville", "The Alcázar, early", "Triana, tapas and flamenco", "Fast train to Madrid",
    "The Prado, then Retiro park", "Day trip to Toledo", "Fly home from Madrid",
  ].map((title, index) => ({ index, title })),
  bases: [
    { name: "Lisbon", nights: 4, lat: 38.7223, lng: -9.1393 },
    { name: "Lagos", nights: 4, lat: 37.1028, lng: -8.6730 },
    { name: "Seville", nights: 3, lat: 37.3891, lng: -5.9845 },
    { name: "Madrid", nights: 3, lat: 40.4168, lng: -3.7038 },
  ],
  path: [
    { lat: 38.7742, lng: -9.1342 }, { lat: 38.7223, lng: -9.1393 }, { lat: 37.1028, lng: -8.6730 },
    { lat: 37.3891, lng: -5.9845 }, { lat: 40.4168, lng: -3.7038 }, { lat: 40.4983, lng: -3.5676 },
  ],
  cost: { currency: "USD", total: 9120, perPerson: 4560, spentPerPerson: 4710, unpriced: 2 },
  pace: "moderate",
};
export const LONG_POST: PostDetail = base(LONG_SUMMARY, { id: "post_long", shareToken: "ibr14-lis-mad", verified: "booked", moments: [] });

/** One base, no home airport, no photos, a demo author: the plainest card set. */
const SOLO_SUMMARY: PostSummary = {
  ...PORTUGAL_SUMMARY,
  title: "Kyoto in the maple season",
  destination: "Kyoto",
  country: "Japan",
  start: "2027-11-18",
  end: "2027-11-22",
  nights: 4,
  days: ["Arrive, Gion at dusk", "Fushimi Inari at dawn", "Arashiyama bamboo and the river", "Philosopher's Path", "Home"].map((title, index) => ({ index, title })),
  travelers: { adults: 1, children: 0 },
  origin: null,
  home: null,
  way: "train",
  bases: [{ name: "Kyoto", nights: 4, lat: 35.0116, lng: 135.7681 }],
  path: [{ lat: 35.0116, lng: 135.7681 }],
  cost: { currency: "USD", total: 1840, perPerson: 1840, spentPerPerson: null, unpriced: 1 },
  cover: null,
  photos: [],
  highlights: ["Fushimi Inari before sunrise", "Tofu lunch in Arashiyama", "Maple leaves at Eikando"],
};
export const SOLO_POST: PostDetail = base(SOLO_SUMMARY, {
  id: "post_solo", shareToken: "kyo4-demo", verified: "planned", moments: [], media: [], demo: true,
  author: { ...MAYA, userId: "u_demo", handle: "demo.traveler", name: "Demo Traveler", tick: null, demo: true },
});

export const SHARE_KIT_FIXTURES = { portugal: PORTUGAL_POST, long: LONG_POST, solo: SOLO_POST } as const;
export type ShareKitFixture = keyof typeof SHARE_KIT_FIXTURES;
