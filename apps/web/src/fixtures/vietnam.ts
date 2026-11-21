import { CREW, TRAITS, TripView, type Trait } from "@trip/protocol";
import type { z } from "zod";

/**
 * Hand-written Studio fixtures (no engine, no auth). Central Vietnam, matching the product walkthrough.
 *   full  : one of every card type, mostly still open, for design work and interaction tests
 *   early : prompt + first reply + ask card + a working crew
 *   done  : everything answered and locked, ending in the reveal
 */
type ViewIn = z.input<typeof TripView>;
type CardIn = ViewIn["feed"][number];
type OptionIn = ViewIn["options"][string];
type SlotIn = ViewIn["slots"][number];
type MapIn = ViewIn["map"][number];
type PayloadIn = CardIn["payload"];

export type FixtureState = "full" | "early" | "done";
export const FIXTURE_TRIP_ID = "fixture";

const NOW = "2026-11-20T14:02:00.000Z";
const img = (name: string) => `/fixtures/${name}.jpg`;
const src = (title: string, url: string) => ({ title, url, retrievedAt: NOW });

const P = {
  hoiAn: { lat: 15.8794, lng: 108.335 },
  anHoi: { lat: 15.8757, lng: 108.3262 },
  oldTown: { lat: 15.8771, lng: 108.3285 },
  traQue: { lat: 15.9012, lng: 108.3392 },
  anBang: { lat: 15.9135, lng: 108.3411 },
  camThanh: { lat: 15.8731, lng: 108.3625 },
  mySon: { lat: 15.7641, lng: 108.1242 },
  marble: { lat: 16.0041, lng: 108.2632 },
  daNang: { lat: 16.0544, lng: 108.2022 },
  myKhe: { lat: 16.0612, lng: 108.2468 },
  hanRiver: { lat: 16.0702, lng: 108.2249 },
  hanMarket: { lat: 16.0681, lng: 108.2241 },
  dad: { lat: 16.0439, lng: 108.1994 },
  hanoi: { lat: 21.0285, lng: 105.8542 },
  haLong: { lat: 20.9101, lng: 107.1839 },
  saigon: { lat: 10.7769, lng: 106.7009 },
  mekong: { lat: 10.0452, lng: 105.7469 },
  jfk: { lat: 40.6413, lng: -73.7781 },
  icn: { lat: 37.4602, lng: 126.4407 },
};

const price = (amount: number, basis: "total" | "per_night" | "per_person", freshness: "live" | "recent" | "estimate") => ({ amount, currency: "USD", basis, freshness, checkedAt: NOW });

/* ------------------------------------------------------------------ options */
const OPTIONS: OptionIn[] = [
  {
    id: "route-north", slotId: "route", role: "wildcard", title: "North", status: "proposed", because: null,
    data: {
      kind: "route", name: "North", entryAirport: "HAN", exitAirport: "HAN",
      bases: [
        { id: "hanoi", name: "Hanoi", nights: 3, ...P.hanoi, why: "Old Quarter energy and the country's best pho." },
        { id: "ha-long", name: "Ha Long Bay", nights: 1, ...P.haLong, why: "One night on a boat among the karsts." },
      ],
      seasonNote: "Cool and often misty in late February, around 17–20°C.",
      highlights: ["Old Quarter street food", "Overnight cruise among limestone karsts", "Temple of Literature"],
      tradeoffs: { pros: ["Most dramatic scenery", "Great food city"], cons: ["Grey skies likely", "A 2.5 h transfer each way"] },
      traitTags: { culture: 0.8, nature: 0.7, crowds: 0.7 },
    },
    scores: { fit: 0.58, value: 0.66, logistics: 0.55, quality: 0.8, risk: 0.4, total: 0.61 },
    sources: [src("Vietnam climate by month", "https://vietnam.travel/things-to-do/weather")],
  },
  {
    id: "route-central", slotId: "route", role: "best_fit", title: "Central", status: "proposed",
    because: "You chose old towns and slow mornings: Hoi An is walkable, warm and dry in late February, with one airport and no internal flights.",
    data: {
      kind: "route", name: "Central", entryAirport: "DAD", exitAirport: "DAD",
      bases: [
        { id: "hoi-an", name: "Hoi An", nights: 3, ...P.hoiAn, why: "Lantern-lit old town you can cross on foot." },
        { id: "da-nang", name: "Da Nang", nights: 1, ...P.daNang, why: "A beach night next to the airport." },
      ],
      seasonNote: "Warm and mostly dry in late February, around 24–27°C.",
      highlights: ["Lantern-lit Old Town", "My Son sanctuary at opening", "An Bang beach afternoons"],
      tradeoffs: { pros: ["One airport, no internal flights", "Everything within 45 minutes"], cons: ["Skips Hanoi and Saigon"] },
      traitTags: { walkability: 0.9, culture: 0.8, beach: 0.6, pace: 0.3 },
    },
    scores: { fit: 0.91, value: 0.78, logistics: 0.93, quality: 0.84, risk: 0.12, total: 0.88 },
    sources: [src("Hoi An Ancient Town", "https://whc.unesco.org/en/list/948"), src("Vietnam climate by month", "https://vietnam.travel/things-to-do/weather")],
  },
  {
    id: "route-south", slotId: "route", role: "best_value", title: "South", status: "proposed", because: null,
    data: {
      kind: "route", name: "South", entryAirport: "SGN", exitAirport: "SGN",
      bases: [
        { id: "saigon", name: "Saigon", nights: 3, ...P.saigon, why: "Big-city energy, rooftop bars, endless food." },
        { id: "mekong", name: "Mekong Delta", nights: 1, ...P.mekong, why: "Floating markets at dawn." },
      ],
      seasonNote: "Hot and dry, around 32°C. Peak season for the delta.",
      highlights: ["District 1 food crawl", "Cai Rang floating market", "War Remnants Museum"],
      tradeoffs: { pros: ["Cheapest flights from JFK", "Reliably dry"], cons: ["Hot at midday", "Less walkable"] },
      traitTags: { nightlife: 0.8, food_adventure: 0.8, crowds: 0.8 },
    },
    scores: { fit: 0.52, value: 0.82, logistics: 0.7, quality: 0.74, risk: 0.2, total: 0.63 },
    sources: [src("Vietnam climate by month", "https://vietnam.travel/things-to-do/weather")],
  },
  {
    id: "fl-icn", slotId: "flights", role: "best_fit", title: "1 stop via Seoul", status: "proposed",
    because: "Lands at 10:40, before noon, so day one isn't lost. Shortest total journey of the three.",
    data: {
      kind: "flights", summary: "1 stop via ICN", price: price(1120, "total", "estimate"), baggageNote: "1 checked bag included",
      outbound: { from: "JFK", to: "DAD", stops: 1, via: ["ICN"], departLocal: "2027-02-21T01:05", arriveLocal: "2027-02-22T10:40", durationHours: 21.6, airline: "Korean Air" },
      inbound: { from: "DAD", to: "JFK", stops: 1, via: ["ICN"], departLocal: "2027-02-26T12:10", arriveLocal: "2027-02-26T19:55", durationHours: 19.75, airline: "Korean Air" },
    },
    scores: { fit: 0.9, value: 0.7, logistics: 0.9, quality: 0.85, risk: 0.15, total: 0.86 },
    sources: [src("Google Flights JFK–DAD", "https://www.google.com/travel/flights")],
  },
  {
    id: "fl-tpe", slotId: "flights", role: "best_value", title: "1 stop via Taipei", status: "proposed", because: null,
    data: {
      kind: "flights", summary: "1 stop via TPE", price: price(940, "total", "estimate"), baggageNote: "Carry-on only at this fare",
      outbound: { from: "JFK", to: "DAD", stops: 1, via: ["TPE"], departLocal: "2027-02-21T01:25", arriveLocal: "2027-02-22T22:15", durationHours: 32.8, airline: "EVA Air" },
      inbound: { from: "DAD", to: "JFK", stops: 1, via: ["TPE"], departLocal: "2027-02-26T17:40", arriveLocal: "2027-02-27T06:30", durationHours: 24.8, airline: "EVA Air" },
    },
    scores: { fit: 0.6, value: 0.92, logistics: 0.55, quality: 0.8, risk: 0.25, total: 0.71 },
    sources: [src("Google Flights JFK–DAD", "https://www.google.com/travel/flights")],
  },
  {
    id: "fl-stopover", slotId: "flights", role: "wildcard", title: "Seoul stopover", status: "proposed", because: null,
    data: {
      kind: "flights", summary: "23 h stopover in Seoul", price: price(1180, "total", "estimate"), baggageNote: "1 checked bag included",
      outbound: { from: "JFK", to: "DAD", stops: 1, via: ["ICN"], departLocal: "2027-02-20T02:10", arriveLocal: "2027-02-22T10:40", durationHours: 44.5, airline: "Korean Air" },
      inbound: { from: "DAD", to: "JFK", stops: 1, via: ["ICN"], departLocal: "2027-02-26T12:10", arriveLocal: "2027-02-26T19:55", durationHours: 19.75, airline: "Korean Air" },
    },
    scores: { fit: 0.66, value: 0.6, logistics: 0.5, quality: 0.85, risk: 0.3, total: 0.64 },
    sources: [src("Google Flights JFK–DAD", "https://www.google.com/travel/flights")],
  },
  {
    id: "st-riverside", slotId: "stay:hoi-an", role: "best_fit", title: "Riverside boutique, An Hoi", status: "proposed",
    because: "Eight minutes on foot to the Old Town, on a quiet lane, and inside your budget band at $78.",
    data: {
      kind: "stay", baseId: "hoi-an", name: "Lantern Riverside Boutique", area: "An Hoi", ...P.anHoi, rating: 4.7, reviewCount: 1284,
      price: price(78, "per_night", "recent"), walkMinToCenter: 8, facts: ["River-view balcony", "Breakfast included", "Free bikes"],
      photos: [img("river")], traitTags: { walkability: 0.9, comfort: 0.7 }, bookingUrl: "https://example.com/stay/riverside",
    },
    scores: { fit: 0.92, value: 0.74, logistics: 0.9, quality: 0.88, risk: 0.1, total: 0.88 },
    sources: [src("Google Maps listing", "https://maps.google.com/?q=An+Hoi+Hoi+An")],
  },
  {
    id: "st-homestay", slotId: "stay:hoi-an", role: "best_value", title: "Garden homestay, Tra Que", status: "proposed", because: null,
    data: {
      kind: "stay", baseId: "hoi-an", name: "Tra Que Garden Homestay", area: "Tra Que village", ...P.traQue, rating: 4.8, reviewCount: 412,
      price: price(41, "per_night", "recent"), walkMinToCenter: 34, facts: ["Free bikes", "Family-run", "Herb garden breakfast"],
      photos: [], traitTags: { walkability: 0.3, novelty: 0.7 }, bookingUrl: null,
    },
    scores: { fit: 0.7, value: 0.95, logistics: 0.6, quality: 0.86, risk: 0.15, total: 0.76 },
    sources: [src("Google Maps listing", "https://maps.google.com/?q=Tra+Que+Hoi+An")],
  },
  {
    id: "st-villa", slotId: "stay:hoi-an", role: "wildcard", title: "Beach villa, An Bang", status: "proposed", because: null,
    data: {
      kind: "stay", baseId: "hoi-an", name: "An Bang Beach Villa", area: "An Bang beach", ...P.anBang, rating: 4.6, reviewCount: 655,
      price: price(96, "per_night", "live"), walkMinToCenter: null, facts: ["Pool on the sand", "15 min by taxi to Old Town"],
      photos: [img("beach")], traitTags: { beach: 0.95, comfort: 0.8 }, bookingUrl: null,
    },
    scores: { fit: 0.62, value: 0.6, logistics: 0.55, quality: 0.84, risk: 0.2, total: 0.65 },
    sources: [src("Google Maps listing", "https://maps.google.com/?q=An+Bang+Beach")],
  },
  {
    id: "dn-beachfront", slotId: "stay:da-nang", role: "best_fit", title: "Beachfront, My Khe", status: "chosen",
    because: "On My Khe beach, six minutes from the Dragon Bridge, $65.",
    data: {
      kind: "stay", baseId: "da-nang", name: "My Khe Beachfront Hotel", area: "My Khe", ...P.myKhe, rating: 4.5, reviewCount: 2210,
      price: price(65, "per_night", "recent"), walkMinToCenter: 6, facts: ["Sea-view room", "Rooftop pool"],
      photos: [img("mykhe")], traitTags: { beach: 0.9 }, bookingUrl: null,
    },
    scores: { fit: 0.86, value: 0.8, logistics: 0.88, quality: 0.82, risk: 0.1, total: 0.85 },
    sources: [src("Google Maps listing", "https://maps.google.com/?q=My+Khe+Beach")],
  },
  {
    id: "dn-city", slotId: "stay:da-nang", role: "best_value", title: "City hotel", status: "proposed", because: null,
    data: {
      kind: "stay", baseId: "da-nang", name: "Han River City Hotel", area: "Hai Chau", ...P.hanRiver, rating: 4.3, reviewCount: 980,
      price: price(38, "per_night", "recent"), walkMinToCenter: 4, facts: ["Near Han Market"], photos: [img("dragon")], traitTags: {}, bookingUrl: null,
    },
    scores: null,
    sources: [src("Google Maps listing", "https://maps.google.com/?q=Hai+Chau+Da+Nang")],
  },
  {
    id: "days-v1", slotId: "days", role: null, title: "Five days", status: "proposed", because: null,
    data: { kind: "days", days: [], unusedActivityIds: [] },
    sources: [src("Hoi An Ancient Town", "https://whc.unesco.org/en/list/948")],
  },
  {
    id: "dining-v1", slotId: "dining", role: null, title: "Dining", status: "proposed", because: null,
    data: { kind: "dining", picks: [] }, sources: [src("Michelin Guide Vietnam", "https://guide.michelin.com/vn/en")],
  },
  {
    id: "logistics-v1", slotId: "logistics", role: null, title: "Before you go", status: "proposed", because: null,
    data: { kind: "logistics", items: [] }, sources: [src("Vietnam e-visa portal", "https://evisa.gov.vn")],
  },
];

/* ------------------------------------------------------------------ day plans */
const item = (id: string, type: "arrival" | "departure" | "transfer" | "activity" | "meal" | "free" | "anchor", start: string, end: string, title: string, at: { lat: number; lng: number } | null, extra: { travel?: number; note?: string; cost?: number } = {}) => ({
  id, type, start, end, title, lat: at?.lat ?? null, lng: at?.lng ?? null,
  travelMinFromPrev: extra.travel ?? null, note: extra.note ?? null, cost: extra.cost ?? null,
});

const DAYS = [
  {
    index: 0, date: "2027-02-22", baseId: "hoi-an", title: "Lanterns and a soft landing",
    summary: "Land before noon, nap, then ease into the Old Town as the lanterns come on.",
    items: [
      item("d1-1", "arrival", "10:40", "11:30", "Land at Da Nang (DAD)", P.dad),
      item("d1-2", "transfer", "11:30", "12:20", "Private transfer to Hoi An", P.anHoi, { travel: 45, cost: 18 }),
      item("d1-3", "free", "12:30", "16:00", "Check in, lunch on the lane, rest", P.anHoi, { note: "Jet-lag buffer: nothing booked." }),
      item("d1-4", "activity", "16:30", "18:00", "Old Town wander and the Japanese Covered Bridge", P.oldTown, { travel: 8 }),
      item("d1-5", "anchor", "18:15", "19:00", "Lantern boat on the Thu Bon river", P.oldTown, { travel: 4, note: "Your discovery. Boats leave from the An Hoi footbridge.", cost: 6 }),
      item("d1-6", "meal", "19:15", "20:30", "Dinner: cao lầu at Thanh Cao Lầu", P.oldTown, { travel: 6, cost: 5 }),
    ],
  },
  {
    index: 1, date: "2027-02-23", baseId: "hoi-an", title: "Temples at opening, then cook",
    summary: "My Son before the tour buses, back for a long lunch and an afternoon cooking class.",
    items: [
      item("d2-1", "activity", "06:30", "09:30", "My Son Sanctuary at opening", P.mySon, { travel: 55, cost: 26 }),
      item("d2-2", "meal", "12:00", "13:15", "Lunch: bánh mì Phượng", P.oldTown, { travel: 60, cost: 3 }),
      item("d2-3", "free", "13:15", "15:00", "Slow hours at the hotel", null),
      item("d2-4", "activity", "15:00", "18:30", "Cooking class with a market visit", P.traQue, { travel: 15, cost: 35 }),
    ],
  },
  {
    index: 2, date: "2027-02-24", baseId: "hoi-an", title: "Water coconut palms and the beach",
    summary: "Basket boats in the morning, a long lunch, the beach from three.",
    items: [
      item("d3-1", "activity", "09:00", "10:30", "Cam Thanh basket boats", P.camThanh, { travel: 15, cost: 8 }),
      item("d3-2", "meal", "12:00", "13:30", "Lunch at a riverside garden restaurant", P.camThanh, { travel: 5, cost: 12 }),
      item("d3-3", "activity", "15:00", "18:00", "An Bang beach", P.anBang, { travel: 18 }),
      item("d3-4", "meal", "18:30", "20:00", "Seafood on the sand", P.anBang, { cost: 18 }),
    ],
  },
  {
    index: 3, date: "2027-02-25", baseId: "da-nang", title: "Marble caves to the sea",
    summary: "Check out late, climb the Marble Mountains on the way to Da Nang, evening on the river.",
    items: [
      item("d4-1", "transfer", "10:30", "11:00", "Car to the Marble Mountains", P.marble, { travel: 30, cost: 14 }),
      item("d4-2", "activity", "11:00", "13:00", "Marble Mountains caves and pagodas", P.marble, { cost: 2 }),
      item("d4-3", "transfer", "13:00", "13:25", "On to My Khe", P.myKhe, { travel: 20 }),
      item("d4-4", "free", "14:00", "17:30", "My Khe beach and the rooftop pool", P.myKhe),
      item("d4-5", "activity", "19:30", "20:30", "Han River night cruise", P.hanRiver, { travel: 12, cost: 9, note: "Swapped in for the Dragon Bridge fire show (weekends only)." }),
    ],
  },
  {
    index: 4, date: "2027-02-26", baseId: "da-nang", title: "Market morning, fly out",
    summary: "Coffee and souvenirs at Han Market, then ten minutes to the airport.",
    items: [
      item("d5-1", "activity", "08:00", "09:30", "Han Market", P.hanMarket, { travel: 12 }),
      item("d5-2", "transfer", "09:45", "10:00", "Taxi to DAD", P.dad, { travel: 12, cost: 4 }),
      item("d5-3", "departure", "12:10", "12:10", "Fly out of Da Nang", P.dad),
    ],
  },
];

const DINING = [
  { id: "f1", dayIndex: 0, meal: "dinner" as const, name: "Thanh Cao Lầu", dish: "Cao lầu", why: "The town's signature noodles, two streets from your lantern boat.", priceLevel: "$" as const, estCost: 5, needsBooking: false, rating: 4.5, ...P.oldTown },
  { id: "f2", dayIndex: 1, meal: "lunch" as const, name: "Bánh Mì Phượng", dish: "Bánh mì thập cẩm", why: "On your way back from My Son. Go before 12:30 to skip the queue.", priceLevel: "$" as const, estCost: 3, needsBooking: false, rating: 4.4, ...P.oldTown },
  { id: "f3", dayIndex: 1, meal: "dinner" as const, name: "Morning Glory Original", dish: "White rose dumplings", why: "A classic that still earns it. Books out by 7 pm.", priceLevel: "$$" as const, estCost: 16, needsBooking: true, rating: 4.5, ...P.oldTown },
  { id: "f4", dayIndex: 2, meal: "lunch" as const, name: "Baby Mustard", dish: "Herb-garden set lunch", why: "Open-air garden kitchen right by the basket boats.", priceLevel: "$" as const, estCost: 12, needsBooking: false, rating: 4.7, ...P.traQue },
  { id: "f5", dayIndex: 2, meal: "dinner" as const, name: "The Deck House, An Bang", dish: "Grilled squid", why: "Feet in the sand at sunset, already where you are.", priceLevel: "$$" as const, estCost: 18, needsBooking: false, rating: 4.3, ...P.anBang },
  { id: "f6", dayIndex: 3, meal: "dinner" as const, name: "Bếp Cuốn Đà Nẵng", dish: "Bánh xèo and rolls", why: "Five minutes from the river cruise pier. Book for 18:00.", priceLevel: "$$" as const, estCost: 14, needsBooking: true, rating: 4.6, ...P.hanRiver },
];

const CHECKLIST = [
  { id: "evisa", category: "entry" as const, title: "e-visa", detail: "US passports need an e-visa. Processing takes about 3 working days.", deadline: "2027-02-15", cost: 25, choices: ["remind" as const, "done" as const], sources: [src("Vietnam e-visa portal", "https://evisa.gov.vn")] },
  { id: "esim", category: "connectivity" as const, title: "eSIM · 10 GB", detail: "Covers both bases. Activates on landing.", cost: 21, choices: ["add" as const, "skip" as const] },
  { id: "cash", category: "money" as const, title: "Cash for markets, cards elsewhere", detail: "ATMs at DAD arrivals. Around 2,000,000 VND covers five days of street food and taxis.", choices: [] },
  { id: "insurance", category: "insurance" as const, title: "Travel insurance", detail: "Medical and cancellation cover for the five days.", cost: 34, choices: ["add" as const, "skip" as const] },
];

const FINDING_DRAGON = {
  id: "fd-dragon", severity: "warning" as const, slotId: "days", title: "Dragon Bridge fire show is weekends only",
  detail: "Your Da Nang night is a Thursday. I swapped the show for a Han River night cruise.",
  fix: { label: "Keep the swap", instruction: "Keep the Han River night cruise on day 4 instead of the Dragon Bridge fire show." },
  sources: [src("Da Nang tourism: Dragon Bridge", "https://danangfantasticity.com")],
};

const BUDGET_FULL = {
  currency: "USD", cap: 2000, total: 1860,
  lines: [
    { slotId: "flights", label: "Flights", amount: 1120, freshness: "estimate" as const },
    { slotId: "stay:hoi-an", label: "Stay · Hoi An · 3 nights", amount: 234, freshness: "recent" as const },
    { slotId: "stay:da-nang", label: "Stay · Da Nang · 1 night", amount: 65, freshness: "recent" as const },
    { slotId: "days", label: "Activities and transfers", amount: 260, freshness: "estimate" as const },
    { slotId: "dining", label: "Food", amount: 135, freshness: "estimate" as const },
    { slotId: "logistics", label: "e-visa and eSIM", amount: 46, freshness: "recent" as const },
  ],
};

/* ------------------------------------------------------------------ pieces */
function taste(bumps: Partial<Record<Trait, [number, number]>> = {}) {
  const traits = {} as Record<Trait, { mean: number; uncertainty: number }>;
  for (const t of TRAITS) traits[t] = { mean: bumps[t]?.[0] ?? 0.5, uncertainty: bumps[t]?.[1] ?? 0.8 };
  return { traits, evidence: [] };
}

function crew(states: Record<string, ["working" | "done" | "failed", string | null]>) {
  return CREW.map((c) => {
    const s = states[c.id];
    return { id: c.id as string, state: s ? s[0] : ("idle" as const), note: s ? s[1] : null };
  });
}

function slots(status: Record<string, SlotIn["status"]>, withStays: boolean, decisions: Record<string, string> = {}): SlotIn[] {
  const base: [string, SlotIn["kind"], string, boolean, string[]][] = [
    ["brief", "brief", "Brief", true, []],
    ["route", "route", "Route", true, ["brief"]],
    ["flights", "flights", "Flights", true, ["route"]],
    ...(withStays ? ([["stay:hoi-an", "stay", "Stay · Hoi An", true, ["route"]], ["stay:da-nang", "stay", "Stay · Da Nang", true, ["route"]]] as [string, SlotIn["kind"], string, boolean, string[]][]) : []),
    ["days", "days", "Days", true, ["route"]],
    ["dining", "dining", "Dining", false, ["days"]],
    ["logistics", "logistics", "Logistics", true, ["route"]],
    ["review", "review", "Review", true, ["days"]],
  ];
  return base.map(([slotId, kind, label, required, dependsOn]) => {
    const st = status[slotId] ?? "empty";
    const decided = st === "decided" || st === "locked";
    return {
      slotId, kind, label, required, dependsOn, status: st, inputsHash: null, speculative: false,
      decision: decided ? { optionId: decisions[slotId] ?? null, by: slotId === "stay:da-nang" ? "delegated" : "user", reason: null, external: null, at: NOW } : null,
    };
  });
}

const BRIEF = {
  rawPrompt: "Plan a trip for me to Vietnam, 4 nights and 5 days",
  destination: { query: "Vietnam", country: "VN", packId: "vn" },
  origin: { city: "New York", airport: "JFK" },
  nights: 4,
  travelers: { adults: 1, children: 0 },
  budget: { level: "mid" as const, cap: 2000, currency: "USD" },
  passportCountry: "US",
  assumptions: [
    { field: "travelers", label: "Solo", confidence: 0.9, source: "inferred" as const },
    { field: "origin", label: "From JFK", confidence: 0.8, source: "memory" as const },
    { field: "budget", label: "Mid budget", confidence: 0.6, source: "default" as const },
  ],
};

let n = 0;
function card(id: string, payload: PayloadIn, state: "shown" | "answered" = "shown", slotId: string | null = null): CardIn {
  n += 1;
  const at = new Date(Date.parse("2026-11-20T14:00:00.000Z") + n * 9000).toISOString();
  return { id, tripId: FIXTURE_TRIP_ID, slotId, state, payload, score: {}, shownAt: at, createdAt: at };
}

const ASK_ASSUMPTIONS = BRIEF.assumptions;
const DATE_CHIPS = [
  { value: "2026-12", label: "Dec" },
  { value: "2027-01", label: "Jan" },
  { value: "2027-02", label: "Feb" },
  { value: "2027-03", label: "Mar" },
];

const MAP_COUNTRY: MapIn[] = [
  { kind: "pin", id: "c-hanoi", role: "candidate", label: "Hanoi", ...P.hanoi, optionId: "route-north" },
  { kind: "pin", id: "c-hoian", role: "candidate", label: "Hoi An · Da Nang", ...P.hoiAn, optionId: "route-central" },
  { kind: "pin", id: "c-saigon", role: "candidate", label: "Saigon", ...P.saigon, optionId: "route-south" },
];

function planMap(withStays: boolean): MapIn[] {
  const features: MapIn[] = [
    { kind: "pin", id: "base-hoi-an", role: "base", label: "Hoi An", ...P.hoiAn },
    { kind: "pin", id: "base-da-nang", role: "base", label: "Da Nang", ...P.daNang },
    { kind: "pin", id: "ap-dad", role: "airport", label: "DAD", ...P.dad },
    { kind: "path", id: "flight-in", role: "flight", points: [P.jfk, P.icn, P.dad] },
    { kind: "path", id: "transfer", role: "transfer", points: [P.dad, P.marble, P.hoiAn] },
    { kind: "pin", id: "cand-riverside", role: "candidate", label: "Riverside boutique", ...P.anHoi, optionId: "st-riverside" },
    { kind: "pin", id: "cand-homestay", role: "candidate", label: "Garden homestay", ...P.traQue, optionId: "st-homestay" },
    { kind: "pin", id: "cand-villa", role: "candidate", label: "Beach villa", ...P.anBang, optionId: "st-villa" },
  ];
  if (withStays) features.push({ kind: "pin", id: "stay-da-nang", role: "stay", label: "My Khe Beachfront", ...P.myKhe, optionId: "dn-beachfront" });
  for (const day of DAYS) {
    const pts = day.items.filter((i) => i.lat != null && i.lng != null).map((i) => ({ lat: i.lat as number, lng: i.lng as number }));
    features.push({ kind: "path", id: `day-${day.index}`, role: "day", dayIndex: day.index, points: pts });
    for (const i of day.items) {
      if (i.type !== "activity" && i.type !== "anchor") continue;
      if (i.lat == null || i.lng == null) continue;
      features.push({ kind: "pin", id: `act-${i.id}`, role: "activity", label: i.title, lat: i.lat, lng: i.lng, dayIndex: day.index });
    }
  }
  return features;
}

/* ------------------------------------------------------------------ fixtures */
function early(): ViewIn {
  n = 0;
  return {
    trip: { id: FIXTURE_TRIP_ID, title: "Vietnam · 4 nights", status: "draft", version: 0, amending: false, brief: BRIEF, shareToken: null, lastSeq: 6, createdAt: new Date(Date.now() - 9000).toISOString() },
    slots: slots({ brief: "options_ready", route: "researching" }, false),
    feed: [
      card("c-user", { type: "user_message", text: BRIEF.rawPrompt }),
      card("c-hello", { type: "message", text: "Vietnam in four nights, great call. I'm sketching three ways to do it. One quick tap while I work." }),
      card("c-ask", { type: "ask", title: "A couple of things I assumed", assumptions: ASK_ASSUMPTIONS, questions: [{ id: "dates", prompt: "When are you going?", input: "date_range", chips: DATE_CHIPS }] }, "shown", "brief"),
    ],
    options: {},
    crew: crew({
      concierge: ["done", "Said hello"], intake: ["done", "Parsed your sentence into a brief"],
      director: ["working", "Lining up the first card"], strategist: ["working", "Ranking three route shapes from the Vietnam pack"],
      discovery_scout: ["working", "Looking for something special near late February"],
    }),
    budget: { currency: "USD", cap: 2000, total: 0, lines: [] },
    taste: taste(),
    map: MAP_COUNTRY,
    progress: { required: 6, decided: 0, estSecondsLeft: 270 },
    mock: true,
  };
}

function full(): ViewIn {
  n = 0;
  const feed: CardIn[] = [
    card("c-user", { type: "user_message", text: BRIEF.rawPrompt }),
    card("c-hello", { type: "message", text: "Vietnam in four nights, great call. I'm sketching three ways to do it. Two quick taps while I work." }),
    card("c-ask", {
      type: "ask", title: "A couple of things I assumed", assumptions: ASK_ASSUMPTIONS,
      questions: [
        { id: "dates", prompt: "When are you going?", input: "date_range", chips: DATE_CHIPS },
        { id: "pace", prompt: "How full should the days be?", input: "chips", chips: [{ value: "relaxed", label: "Unhurried" }, { value: "moderate", label: "Balanced" }, { value: "packed", label: "See everything" }] },
      ],
    }, "shown", "brief"),
    card("c-notice", {
      type: "notice", severity: "warning", title: "About a day of travel each way",
      detail: "From JFK, Vietnam is roughly 21 hours door to door, so 4 nights there means about 7 days away.",
      choices: [{ value: "keep", label: "Keep 4 nights" }, { value: "extend", label: "Make it 6" }],
      sources: [src("Great-circle distance JFK–DAD", "https://www.greatcirclemap.com/?routes=JFK-DAD")],
    }),
    card("c-msg-duels", { type: "message", text: "While I line up routes, a couple of quick ones." }),
    card("c-duel-done", { type: "duel", trait: "food_adventure", infoGain: 0.27, a: { label: "Street-food crawl", image: img("streetfood"), delta: 0.2 }, b: { label: "Chef's tasting menu", image: null, delta: -0.2 }, picked: "a" }, "answered"),
    card("c-duel", { type: "duel", trait: "walkability", infoGain: 0.31, a: { label: "Lantern-lit old town", image: img("lanterns"), delta: 0.2 }, b: { label: "Beach bungalow", image: img("beach"), delta: -0.15 } }),
    card("c-msg-route", { type: "message", text: "Three ways to spend four nights. I'd go central, because you chose old towns and slow mornings." }),
    card("c-route", { type: "options", title: "Route shape", slotId: "route", optionIds: ["route-central", "route-south", "route-north"], pickId: "route-central", because: "You chose old towns and slow mornings: Hoi An is walkable, warm and dry in late February, with one airport and no internal flights.", refineChips: ["More cities", "More beach", "Cooler weather"] }, "shown", "route"),
    card("c-discovery", {
      type: "discovery", discoveryId: "lantern-boat", title: "Lantern boats on the river",
      detail: "Hoi An's Old Town glows with lanterns every evening, and small boats on the river sell paper lanterns to float. Add a lantern boat to your first night?",
      image: img("lanterns2"), addLabel: "Add to Day 1", sources: [src("Hoi An Ancient Town", "https://whc.unesco.org/en/list/948")],
    }),
    card("c-msg-flights", { type: "message", text: "Flights are in. My pick lands before noon, so day one isn't lost." }),
    card("c-flights", { type: "options", title: "Flights · JFK ⇄ DAD", slotId: "flights", optionIds: ["fl-icn", "fl-tpe", "fl-stopover"], pickId: "fl-icn", because: "Lands at 10:40, before noon, so day one isn't lost. Shortest total journey of the three.", refineChips: ["Cheaper", "Fewer hours", "Leave later"] }, "shown", "flights"),
    card("c-stay", { type: "options", title: "Stays · Hoi An · 3 nights", slotId: "stay:hoi-an", optionIds: ["st-riverside", "st-homestay", "st-villa"], pickId: "st-riverside", because: "Eight minutes on foot to the Old Town, on a quiet lane, and inside your budget band at $78.", refineChips: ["Cheaper", "Closer to beach", "More local"] }, "shown", "stay:hoi-an"),
    card("c-memory", { type: "memory_prompt", key: "stay.walkable", label: "Remember that you like staying walkable to the center?", value: true }),
    card("c-stay-dn", { type: "options", title: "Stays · Da Nang · 1 night", slotId: "stay:da-nang", optionIds: ["dn-beachfront", "dn-city"], pickId: "dn-beachfront", because: "On My Khe beach, six minutes from the Dragon Bridge, $65.", chosenId: "dn-beachfront", delegated: true }, "answered", "stay:da-nang"),
    card("c-msg-days", { type: "message", text: "Your five days, built around the lantern boat and slow mornings." }),
    card("c-days", { type: "day_plan", title: "Five days, composed", slotId: "days", optionId: "days-v1", days: DAYS, findings: [FINDING_DRAGON] }, "shown", "days"),
    card("c-dining", { type: "dining", slotId: "dining", optionId: "dining-v1", picks: DINING, summary: "Six places woven into your days, all on your route. Two need booking ahead." }, "shown", "dining"),
    card("c-checklist", { type: "checklist", slotId: "logistics", optionId: "logistics-v1", items: CHECKLIST }, "shown", "logistics"),
    card("c-gate", {
      type: "gate", gate: "change_brief", title: "Move the trip to Mar 1–5?",
      detail: "Fares and room rates change with the dates, so a few decisions need another look.",
      impact: { reopens: ["Flights", "Stay · Hoi An", "Stay · Da Nang"], rechecks: ["Days"], keeps: ["Route", "Dining", "Logistics"] },
      pendingAction: { type: "edit_brief", patch: { dates: { start: "2027-03-01", end: "2027-03-05" } }, confirmed: true },
      confirmLabel: "Move dates", cancelLabel: "Keep Feb 22–26",
    }),
    card("c-review", {
      type: "review", canLock: true, budget: BUDGET_FULL,
      findings: [
        { id: "rv-evisa", severity: "warning", slotId: "logistics", title: "e-visa by Feb 15", detail: "Apply at least a week before you fly.", fix: null, sources: [src("Vietnam e-visa portal", "https://evisa.gov.vn")] },
        { id: "rv-ins", severity: "info", slotId: "logistics", title: "Insurance skipped", detail: "You can still add it from the dossier.", fix: null },
      ],
    }, "shown", "review"),
    card("c-reveal", { type: "reveal", title: "Central Vietnam", subtitle: "Feb 22–26 · 2 bases · 5 days", version: 1, total: 1860, currency: "USD", shareToken: "fixture-share-token" }),
  ];
  const options: Record<string, OptionIn> = {};
  for (const o of OPTIONS) options[o.id] = o;
  return {
    trip: { id: FIXTURE_TRIP_ID, title: "Central Vietnam", status: "planning", version: 0, amending: false, brief: { ...BRIEF, dates: { start: "2027-02-22", end: "2027-02-26", hint: "late Feb" } }, shareToken: "fixture-share-token", lastSeq: 88, createdAt: new Date(Date.now() - 138_000).toISOString() },
    slots: slots({ brief: "decided", route: "options_ready", flights: "options_ready", "stay:hoi-an": "options_ready", "stay:da-nang": "decided", days: "options_ready", dining: "options_ready", logistics: "researching", review: "empty" }, true, { "stay:da-nang": "dn-beachfront" }),
    feed, options,
    crew: crew({
      concierge: ["done", "Introduced the day plans"], director: ["working", "Pacing the next card"], intake: ["done", "Brief v3"],
      strategist: ["done", "Ranked three shapes: central wins on walkability"], flight_scout: ["done", "Compared one-stop routes via ICN, TPE, HKG"],
      stay_scout: ["done", "Shortlisted 3 of 41 stays in Hoi An"], experience_curator: ["done", "Picked 11 activities across both bases"],
      food_scout: ["working", "Checking which places need booking"], logistics_officer: ["working", "Reading the official e-visa rules for a US passport"],
      discovery_scout: ["done", "Found the lantern boats"], composer: ["done", "Composed five days"], budget: ["done", "$1,354 of $2,000"],
      critic: ["done", "Caught the Thursday Dragon Bridge show"], memory_keeper: ["done", "Noticed you like walkable stays"],
    }),
    budget: { currency: "USD", cap: 2000, total: 1354, lines: BUDGET_FULL.lines.slice(0, 3).map((l, i) => (i === 1 ? { ...l, amount: 169 } : l)) },
    taste: taste({ walkability: [0.86, 0.25], food_adventure: [0.9, 0.3], pace: [0.28, 0.35], culture: [0.74, 0.5], beach: [0.42, 0.55] }),
    map: planMap(true),
    progress: { required: 8, decided: 2, estSecondsLeft: 140 },
    mock: true,
  };
}

function done(): ViewIn {
  const v = full();
  const answered = v.feed.map((c): CardIn => {
    const p = c.payload;
    const next = (payload: PayloadIn): CardIn => ({ ...c, state: "answered", payload });
    switch (p.type) {
      case "ask": return next({ ...p, questions: p.questions.map((q) => ({ ...q, answer: q.id === "dates" ? "2027-02-22..2027-02-26" : "relaxed" })) });
      case "notice": return next({ ...p, choice: "keep" });
      case "duel": return next({ ...p, picked: p.picked ?? "a" });
      case "options": return next({ ...p, chosenId: p.chosenId ?? p.pickId });
      case "discovery": return next({ ...p, accepted: true });
      case "memory_prompt": return next({ ...p, choice: "remember" });
      case "day_plan": case "dining": return next({ ...p, accepted: true });
      case "checklist": return next({ ...p, accepted: true, items: p.items.map((i) => ({ ...i, choice: i.id === "evisa" ? "remind" : i.id === "esim" ? "add" : i.id === "insurance" ? "skip" : null })) });
      case "gate": return next({ ...p, accepted: false });
      case "review": return next({ ...p, locked: true });
      default: return c;
    }
  });
  const chosen = new Set(["route-central", "fl-icn", "st-riverside", "dn-beachfront"]);
  const options: Record<string, OptionIn> = {};
  for (const [id, o] of Object.entries(v.options)) options[id] = { ...o, status: chosen.has(id) ? "chosen" : o.status === "chosen" ? "proposed" : o.status };
  const all = ["brief", "route", "flights", "stay:hoi-an", "stay:da-nang", "days", "dining", "logistics", "review"];
  return {
    ...v,
    trip: { ...v.trip, status: "ready", version: 1, createdAt: new Date(Date.now() - 232_000).toISOString() },
    feed: answered, options,
    slots: slots(Object.fromEntries(all.map((s) => [s, "locked" as const])), true, { route: "route-central", flights: "fl-icn", "stay:hoi-an": "st-riverside", "stay:da-nang": "dn-beachfront", days: "days-v1", dining: "dining-v1", logistics: "logistics-v1" }),
    crew: CREW.map((c) => ({ id: c.id as string, state: "done" as const, note: null })),
    budget: BUDGET_FULL,
    map: planMap(true).filter((f) => !(f.kind === "pin" && f.role === "candidate" && f.optionId !== "st-riverside")).map((f) => (f.kind === "pin" && f.role === "candidate" ? { ...f, role: "stay" as const, label: "Lantern Riverside Boutique" } : f)),
    progress: { required: 8, decided: 8, estSecondsLeft: 0 },
    // a locked plan has things to book and nothing booked yet
    bookings: [], bookables: fixtureBookables([]), bookingProgress: { booked: 0, total: 3 }, bookingPending: false,
    updates: [], monitor: { enabled: true, lastCheckedAt: null }, debrief: { available: true, done: false },
  };
}

export function buildFixture(state: FixtureState): TripView {
  const input = state === "early" ? early() : state === "done" ? done() : full();
  return TripView.parse(input);
}

export const FIXTURE_DAYS = DAYS;
export const FIXTURE_DINING = DINING;
export const FIXTURE_CHECKLIST = CHECKLIST;
export const FIXTURE_BUDGET = BUDGET_FULL;

/* ------------------------------------------------------------------ variants for the fixture Studio */

/** Sample rates for the fixture's "?currency=" switch (units per 1 USD). Real trips get theirs from the engine. */
export const FIXTURE_RATES: Record<string, number> = { AUD: 1.5, INR: 84.2, EUR: 0.92, GBP: 0.79, JPY: 150, CAD: 1.37 };

/** The same view, shown in a home currency: the brief asks for it and the budget carries the rate. */
export function withDisplayCurrency(view: TripView, currency: string | null): TripView {
  const code = currency?.toUpperCase() ?? "";
  const rate = FIXTURE_RATES[code];
  if (!rate) return view;
  const display = { currency: code, rate, asOf: "2026-11-21T09:00:00.000Z" };
  return {
    ...view,
    trip: { ...view.trip, brief: { ...view.trip.brief, budget: { ...view.trip.brief.budget, displayCurrency: code } } },
    budget: { ...view.budget, display },
    feed: view.feed.map((c) => (c.payload.type === "review" ? { ...c, payload: { ...c.payload, budget: { ...c.payload.budget, display } } } : c)),
  };
}

/**
 * What the engine does when plans meet reality: an honest caution on a stretched request, a day plan handed
 * back after an upstream change, a dining search that failed (try again or go without), and a stay whose rate
 * is an estimate with a range.
 */
export function withChanges(view: TripView): TripView {
  const at = (id: string) => view.feed.findIndex((c) => c.id === id);
  const feed = [...view.feed];
  const like = feed[at("c-notice")];
  if (!like) return view;
  const notice = (id: string, slotId: string | null, payload: Extract<TripView["feed"][number]["payload"], { type: "notice" }>): TripView["feed"][number] => ({ ...like, id, slotId, state: "shown", payload });
  // a tight fit, said plainly, just before the route options
  feed.splice(at("c-msg-route"), 0, notice("c-caution", "route", {
    type: "notice", severity: "warning", title: "A tight fit, honestly",
    detail: "Four nights for Hanoi and Saigon means two half-days in the air. I'd keep to one region; the central shape below does that, and the north-and-south one is there if you still want both.",
    choices: [], choice: null, sources: [],
  }));
  // the day plan comes back after the Da Nang stay was chosen
  const msg = feed.findIndex((c) => c.id === "c-msg-days");
  const m = feed[msg];
  if (m && m.payload.type === "message") feed[msg] = { ...m, payload: { ...m.payload, text: "Day 4 and day 5 changed with what you just updated. Have a look before it goes back into the plan." } };
  // ...and the card says so itself, the way the engine sends it: which days (1-based) and a reason code
  const plan = feed.findIndex((c) => c.id === "c-days");
  const p = feed[plan];
  if (p && p.payload.type === "day_plan") feed[plan] = { ...p, payload: { ...p.payload, reopened: { days: [4, 5], reason: "changed_upstream" } } };
  // dining could not be found: the traveler decides, and the review waits for that
  const dining = feed.findIndex((c) => c.id === "c-dining");
  if (dining >= 0) feed[dining] = notice("c-dining-failed", "dining", {
    type: "notice", severity: "warning", title: "I couldn't line up places to eat",
    detail: "The search for restaurants near your days did not come back. I can try again, or you can go without picks and I will leave the meals open in your days.",
    choices: [{ value: "retry", label: "Try again" }, { value: "skip", label: "Skip for now" }], choice: null, sources: [],
  });
  const options = { ...view.options };
  const stay = options["st-riverside"];
  if (stay && stay.data.kind === "stay") options["st-riverside"] = { ...stay, data: { ...stay.data, facts: [...stay.data.facts, "Estimated $70-$95 a night, typical for this kind of place in Hoi An on these dates; check the live rate before booking"] } };
  return { ...view, feed, options };
}

/* ------------------------------------------------------------------ after the plan */

type Bookings = NonNullable<TripView["bookings"]>;
type Booking = Bookings[number]["booking"];
type Notice = Extract<TripView["feed"][number]["payload"], { type: "notice" }>;

const NO_BOOKING: Booking = {
  kind: "other", provider: null, confirmationCode: null, travelerNames: [], startDate: null, endDate: null, startTime: null, endTime: null, flightNumbers: [],
  fromAirport: null, toAirport: null, propertyName: null, address: null, pricePaid: null, currency: null, cancellation: null,
};

const FLIGHT_BOOKING: Bookings[number] = {
  id: "bk-flights", slotId: "flights", itemId: null, label: "Flights", source: "confirmation", status: "attached", mismatches: [], fileId: "file-flights", fileName: "korean-air-e-ticket.pdf", attachedAt: "2026-11-21T09:12:00.000Z",
  booking: {
    ...NO_BOOKING, kind: "flight", provider: "Korean Air", confirmationCode: "ZX8K2P", travelerNames: ["Alex Morgan"], startDate: "2027-02-21", endDate: "2027-02-26", startTime: "01:05",
    flightNumbers: ["KE82", "KE461"], fromAirport: "JFK", toAirport: "DAD", pricePaid: 1120, currency: "USD", cancellation: "Changes permitted for a fee; non-refundable after departure.",
  },
};
const STAY_REVIEW: Bookings[number] = {
  id: "bk-hoi-an", slotId: "stay:hoi-an", itemId: null, label: "Stay · Hoi An", source: "confirmation", status: "needs_review", fileId: null, fileName: null, attachedAt: "2026-11-21T09:20:00.000Z",
  mismatches: ["Confirmation is for Feb 23–26, the plan has Feb 22–25."],
  booking: {
    ...NO_BOOKING, kind: "stay", provider: "Booking.com", confirmationCode: "HX-20417", travelerNames: ["Alex Morgan"], startDate: "2027-02-23", endDate: "2027-02-26",
    propertyName: "Lantern Riverside Boutique", address: "58 Nguyen Phuc Chu, An Hoi, Hoi An", pricePaid: 234, currency: "USD", cancellation: "Free cancellation until Feb 20, 2027.",
  },
};
const STAY_DN_BOOKING: Bookings[number] = {
  id: "bk-da-nang", slotId: "stay:da-nang", itemId: null, label: "Stay · Da Nang", source: "manual", status: "attached", mismatches: [], fileId: null, fileName: null, attachedAt: "2026-11-21T09:30:00.000Z",
  booking: { ...NO_BOOKING, kind: "stay", provider: "Hotel website", confirmationCode: "MK-77102" },
};

/** What the Vietnam plan can carry a booking on: the flights, both stays, and the one activity that needs booking ahead. */
function fixtureBookables(booked: string[]): NonNullable<TripView["bookables"]> {
  return [
    { slotId: "flights", itemId: null, kind: "flight", label: "Flights", detail: "JFK ⇄ DAD · Feb 21 – Feb 26", required: true, booked: booked.includes("flights") },
    { slotId: "stay:hoi-an", itemId: null, kind: "stay", label: "Stay · Hoi An", detail: "Lantern Riverside Boutique · Feb 22–25", required: true, booked: booked.includes("stay:hoi-an") },
    { slotId: "stay:da-nang", itemId: null, kind: "stay", label: "Stay · Da Nang", detail: "My Khe Beachfront Hotel · Feb 25–26", required: true, booked: booked.includes("stay:da-nang") },
    { slotId: "days", itemId: "cooking-class", kind: "activity", label: "Cooking class with a market visit", detail: "Day 2 · Feb 23 · 15:00", required: false, booked: booked.includes("days") },
  ];
}

const FIXTURE_UPDATES: NonNullable<TripView["updates"]> = [
  { id: "up-clear", at: "2026-11-21T08:40:00.000Z", kind: "all_clear", severity: "info", title: "All clear", detail: "Nothing new needs your attention.", slotId: null },
  { id: "up-checkin", at: "2026-11-21T06:05:00.000Z", kind: "checkin", severity: "info", title: "Check in for your flight to DAD", detail: "Korean Air JFK → DAD leaves Feb 21 at 01:05. Online check-in is usually open by now; your confirmation is ZX8K2P.", slotId: "flights" },
  { id: "up-deadline", at: "2026-11-20T18:00:00.000Z", kind: "deadline", severity: "critical", title: "Deadline passed: e-visa", detail: "It was due Feb 15. US passports need an e-visa. Processing takes about 3 working days.", slotId: "logistics" },
  { id: "up-weather", at: "2026-11-20T12:00:00.000Z", kind: "weather", severity: "warning", title: "Heavy rain likely on Day 3 in Hoi An", detail: "Feb 24: 85% chance of rain, about 18 mm. Outdoors that day: Basket boats in the water-coconut forest, An Bang beach afternoon.", slotId: "days" },
];

/** The dossier fixture's life after the lock: one flight booked in full, one stay waiting for an answer, one stay and one activity unbooked. */
export function fixtureAfterPlan(): Pick<TripView, "bookings" | "bookables" | "bookingProgress" | "updates" | "monitor" | "debrief"> {
  return {
    bookings: [FLIGHT_BOOKING, STAY_REVIEW], bookables: fixtureBookables(["flights"]), bookingProgress: { booked: 1, total: 3 },
    updates: FIXTURE_UPDATES, monitor: { enabled: true, lastCheckedAt: "2026-11-21T08:40:00.000Z" }, debrief: { available: true, done: false },
  };
}

export type FixtureScenario = "changes" | "after" | "vibe" | "mismatch" | "archived" | "intake" | "reply";

function feedCard(like: TripView["feed"][number], id: string, payload: TripView["feed"][number]["payload"], slotId: string | null = null): TripView["feed"][number] {
  return { ...like, id, slotId, state: "shown", payload, score: {} };
}

/**
 * Fixture states for everything that happens around the plan:
 *   after    : a finished trip. 2 of 3 booked, one monitor notice, the debrief card and a memory prompt
 *   mismatch : a locked trip with a confirmation that does not match (the notice with its three choices)
 *   archived : a locked trip that was archived: read-only, with a way back
 *   vibe     : the vibe board in place of the duels
 *   intake   : the first second of a trip: the traveler's sentence and the intake at work
 *   reply    : the same, a moment later: the early reply is in, the intake is still working
 */
export function withScenario(view: TripView, scenario: FixtureScenario | null): TripView {
  const like = view.feed[0];
  if (!scenario || !like) return view;
  if (scenario === "changes") return withChanges(view);
  if (scenario === "archived") return { ...view, trip: { ...view.trip, status: "archived" }, monitor: { enabled: false, lastCheckedAt: null }, debrief: { available: false, done: false } };

  if (scenario === "intake" || scenario === "reply") {
    const first = view.feed.find((c) => c.payload.type === "user_message") ?? like;
    const feed = scenario === "reply" ? [first, feedCard(like, "c-early", { type: "message", text: "Vietnam in four nights, great call. Give me a moment to read the rest." })] : [first];
    return {
      ...view, feed, options: {}, slots: view.slots.filter((s) => s.slotId === "brief").map((s) => ({ ...s, status: "researching" as const, decision: null })),
      trip: { ...view.trip, title: "New trip", status: "draft", version: 0, shareToken: null, createdAt: new Date(Date.now() - 2000).toISOString() },
      crew: CREW.map((c) => ({ id: c.id as string, state: c.id === "intake" || c.id === "director" ? ("working" as const) : c.id === "concierge" && scenario === "reply" ? ("done" as const) : ("idle" as const), note: c.id === "director" ? "Pacing the journey" : null })),
      budget: { currency: "USD", cap: null, total: 0, lines: [] }, map: [], progress: { required: 1, decided: 0, estSecondsLeft: null },
    };
  }

  if (scenario === "vibe") {
    const tiles = [
      { id: "v-lanterns", label: "Lantern-lit old town", image: img("lanterns"), trait: "walkability" as const, delta: 0.2 },
      { id: "v-beach", label: "Beach bungalow", image: img("beach"), trait: "beach" as const, delta: 0.2 },
      { id: "v-street", label: "Street-food crawl", image: img("streetfood"), trait: "food_adventure" as const, delta: 0.2 },
      { id: "v-tasting", label: "Chef's tasting menu", image: null, trait: "food_adventure" as const, delta: -0.2 },
      { id: "v-hike", label: "Sunrise hike", image: null, trait: "nature" as const, delta: 0.2 },
      { id: "v-night", label: "Rooftop bars at night", image: null, trait: "nightlife" as const, delta: 0.2 },
      { id: "v-temples", label: "Temples and ruins", image: null, trait: "culture" as const, delta: 0.2 },
      { id: "v-slow", label: "Slow mornings by the pool", image: null, trait: "pace" as const, delta: -0.2 },
    ];
    const feed = view.feed.filter((c) => c.id !== "c-duel-done").map((c) => (c.id === "c-duel" ? feedCard(c, "c-vibe", { type: "vibe_board", tiles, picked: null }) : c));
    return { ...view, feed };
  }

  // after / mismatch: both sit on a locked plan
  const monitorNotice: Notice = {
    type: "notice", severity: "warning", title: "Heavy rain likely on Day 3 in Hoi An",
    detail: "Feb 24: 85% chance of rain, about 18 mm. Outdoors that day: basket boats and the An Bang beach afternoon. Say the word and I will swap it with Day 2.",
    choices: [], choice: null, sources: [],
  };
  if (scenario === "mismatch") {
    const notice: Notice = {
      type: "notice", severity: "warning", title: "This confirmation does not match Stay · Hoi An", detail: STAY_REVIEW.mismatches.join(" "),
      choices: [{ value: "attach", label: "Attach anyway" }, { value: "update_plan", label: "Update the plan to match" }, { value: "discard", label: "Discard" }], choice: null, sources: [],
    };
    return {
      ...view,
      feed: [...view.feed, feedCard(like, "c-booked-flight", { type: "message", text: "Korean Air, confirmation ZX8K2P: attached to Flights. It matches the plan." }), feedCard(like, "c-mismatch", notice)],
      ...fixtureAfterPlan(),
    };
  }
  const activities = DAYS.flatMap((d) => d.items).filter((i) => i.type === "activity" || i.type === "anchor").map((i) => ({ id: i.id, title: i.title })).slice(0, 8);
  return {
    ...view,
    trip: { ...view.trip, status: "completed" },
    feed: [
      ...view.feed,
      feedCard(like, "c-monitor", monitorNotice),
      feedCard(like, "c-debrief", {
        type: "debrief", title: "Welcome back. How was it?", activities, bestId: null, issues: [], note: null, pace: null, answered: false,
        issueChips: [{ value: "rushed", label: "Too rushed" }, { value: "early", label: "Too many early starts" }, { value: "far", label: "Stay was too far out" }, { value: "crowds", label: "Too crowded" }, { value: "cost", label: "Cost more than planned" }],
      }),
      feedCard(like, "c-memory-pace", { type: "memory_prompt", key: "pace.relaxed", label: "Remember that you prefer a slower pace, with fewer stops a day?", value: true, choice: null }),
    ],
    bookings: [FLIGHT_BOOKING, STAY_DN_BOOKING], bookables: fixtureBookables(["flights", "stay:da-nang"]), bookingProgress: { booked: 2, total: 3 },
    updates: FIXTURE_UPDATES, monitor: { enabled: false, lastCheckedAt: "2026-11-21T08:40:00.000Z" }, debrief: { available: true, done: false },
  };
}
