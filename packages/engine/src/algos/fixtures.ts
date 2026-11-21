/**
 * Vietnam walkthrough fixtures shared by the algorithm tests: central route (Hoi An 3 nights + Da Nang 1 night),
 * 2027-02-22 (Monday) to 2027-02-26 (Friday). Everything is parsed through the protocol schemas so defaults apply.
 */
import { Activity, Base, Brief, FlightData, RouteData, Slot, StayData, TripOption } from "@trip/protocol";
import type { OptionData, OptionRole, Price } from "@trip/protocol";
import type { RankInput } from "../contracts";

const CHECKED = "2026-11-20T10:00:00Z";
export const SOURCE = { url: "https://example.com/vietnam", title: "Vietnam guide", retrievedAt: CHECKED };
const usd = (amount: number, basis: Price["basis"], freshness: Price["freshness"] = "recent"): Price => ({ amount, currency: "USD", basis, freshness, checkedAt: CHECKED });

export const START_DATE = "2027-02-22";
export const HOI_AN_CENTER = { lat: 15.8801, lng: 108.338 };
export const DA_NANG_CENTER = { lat: 16.0544, lng: 108.2022 };

export const brief = (patch: Record<string, unknown> = {}): Brief =>
  Brief.parse({
    rawPrompt: "4 nights in Vietnam in late February, just me, from New York",
    destination: { query: "Vietnam", country: "VN", packId: "vietnam" },
    origin: { city: "New York", airport: "JFK" },
    dates: { start: START_DATE, end: "2027-02-26", hint: null },
    nights: 4,
    travelers: { adults: 1, children: 0 },
    budget: { level: "mid", cap: null, currency: "USD" },
    pace: "moderate",
    interests: ["food", "history"],
    ...patch,
  });

/* ---- routes ---- */
export const centralRoute: RouteData = RouteData.parse({
  kind: "route", name: "Central",
  bases: [
    { id: "hoi-an", name: "Hoi An", nights: 3, lat: HOI_AN_CENTER.lat, lng: HOI_AN_CENTER.lng, why: "Lantern-lit old town, food, beach nearby" },
    { id: "da-nang", name: "Da Nang", nights: 1, lat: DA_NANG_CENTER.lat, lng: DA_NANG_CENTER.lng, why: "Beach city next to the airport" },
  ],
  entryAirport: "DAD", exitAirport: "DAD",
  seasonNote: "Warm, mostly dry in late February.",
  highlights: ["Hoi An Old Town", "My Son Sanctuary", "An Bang beach", "Marble Mountains"],
  tradeoffs: { pros: ["One airport", "No internal flights", "Great food"], cons: ["Skips Hanoi and Saigon"] },
  traitTags: { culture: 0.8, beach: 0.7, food_adventure: 0.8, walkability: 0.8, pace: 0.4, budget: 0.4, novelty: 0.4 },
});
export const hoiAnBase: Base = Base.parse(centralRoute.bases[0]);
export const northRoute: RouteData = RouteData.parse({
  kind: "route", name: "North",
  bases: [
    { id: "hanoi", name: "Hanoi", nights: 2, lat: 21.0285, lng: 105.8542, why: "Old Quarter energy" },
    { id: "ha-long", name: "Ha Long Bay", nights: 1, lat: 20.9101, lng: 107.1839, why: "Overnight cruise" },
    { id: "hanoi-2", name: "Hanoi", nights: 1, lat: 21.0285, lng: 105.8542, why: "Back for the flight" },
  ],
  entryAirport: "HAN", exitAirport: "HAN",
  seasonNote: "Cool and often misty in late February; cruises can be cold.",
  highlights: ["Old Quarter", "Ha Long Bay cruise", "Street food"],
  tradeoffs: { pros: ["Iconic bay"], cons: ["Three moves in four nights", "Weather risk on the bay"] },
  traitTags: { culture: 0.9, nature: 0.7, food_adventure: 0.9, crowds: 0.8, pace: 0.8, budget: 0.6, novelty: 0.3 },
});
export const southRoute: RouteData = RouteData.parse({
  kind: "route", name: "South",
  bases: [
    { id: "saigon", name: "Ho Chi Minh City", nights: 3, lat: 10.7769, lng: 106.7009, why: "Big-city energy" },
    { id: "mekong", name: "Mekong Delta", nights: 1, lat: 10.0452, lng: 105.7469, why: "Floating markets" },
  ],
  entryAirport: "SGN", exitAirport: "SGN",
  seasonNote: "Hot and dry.",
  highlights: ["War Remnants Museum", "Cu Chi tunnels", "Cai Rang floating market"],
  tradeoffs: { pros: ["Dry season", "Nightlife"], cons: ["Traffic", "No beach"] },
  traitTags: { culture: 0.6, nightlife: 0.8, food_adventure: 0.8, crowds: 0.9, pace: 0.7, budget: 0.5, novelty: 0.7 },
});
export const routeCandidates: RankInput<RouteData>[] = [
  { id: "route-north", title: "North", data: northRoute },
  { id: "route-central", title: "Central", data: centralRoute },
  { id: "route-south", title: "South", data: southRoute },
];

/* ---- flights ---- */
const flight = (o: Record<string, unknown>): FlightData => FlightData.parse({ kind: "flights", ...o });
export const flightViaIcn = flight({
  summary: "1 stop via ICN",
  outbound: { from: "JFK", to: "DAD", stops: 1, via: ["ICN"], departLocal: "2027-02-21T00:50", arriveLocal: "2027-02-22T10:40", durationHours: 21.8, airline: "Korean Air" },
  inbound: { from: "DAD", to: "JFK", stops: 1, via: ["ICN"], departLocal: "2027-02-26T13:30", arriveLocal: "2027-02-26T21:10", durationHours: 19.7, airline: "Korean Air" },
  price: usd(1120, "total", "recent"), baggageNote: "1 checked bag included",
});
export const flightViaTpe = flight({
  summary: "1 stop via TPE, lands late",
  outbound: { from: "JFK", to: "DAD", stops: 1, via: ["TPE"], departLocal: "2027-02-21T01:20", arriveLocal: "2027-02-22T21:30", durationHours: 32.2, airline: "EVA Air" },
  inbound: { from: "DAD", to: "JFK", stops: 1, via: ["TPE"], departLocal: "2027-02-26T16:10", arriveLocal: "2027-02-27T06:30", durationHours: 26.3, airline: "EVA Air" },
  price: usd(980, "total", "recent"), baggageNote: "1 checked bag included",
});
export const flightTwoStops = flight({
  summary: "2 stops via DOH and BKK",
  outbound: { from: "JFK", to: "DAD", stops: 2, via: ["DOH", "BKK"], departLocal: "2027-02-20T22:40", arriveLocal: "2027-02-22T23:10", durationHours: 36.5, airline: null },
  inbound: { from: "DAD", to: "JFK", stops: 2, via: ["BKK", "DOH"], departLocal: "2027-02-26T23:30", arriveLocal: null, durationHours: null, airline: null },
  price: usd(890, "total", "estimate"), baggageNote: null,
});
export const flightPremium = flight({
  summary: "1 stop via NRT, premium economy",
  outbound: { from: "JFK", to: "DAD", stops: 1, via: ["NRT"], departLocal: "2027-02-21T11:00", arriveLocal: "2027-02-22T09:15", durationHours: 22.3, airline: "ANA" },
  inbound: { from: "DAD", to: "JFK", stops: 1, via: ["NRT"], departLocal: "2027-02-26T14:20", arriveLocal: "2027-02-26T20:40", durationHours: 20.1, airline: "ANA" },
  price: usd(1640, "total", "live"), baggageNote: "2 checked bags included",
});
export const flightCandidates: RankInput<FlightData>[] = [
  { id: "fl-tpe", title: "Via Taipei", data: flightViaTpe },
  { id: "fl-icn", title: "Via Seoul", data: flightViaIcn },
  { id: "fl-2stop", title: "Two stops", data: flightTwoStops },
  { id: "fl-nrt", title: "Via Tokyo", data: flightPremium },
];

/* ---- stays ---- */
const stay = (o: Record<string, unknown>): StayData => StayData.parse({ kind: "stay", ...o });
export const riversideBoutique = stay({
  baseId: "hoi-an", placeId: "place-riverside", name: "Riverside Boutique", area: "Old Town riverside", lat: 15.877, lng: 108.329,
  rating: 4.7, reviewCount: 812, price: usd(78, "per_night"), walkMinToCenter: 8, facts: ["Pool", "Breakfast included"], photos: ["/api/photo?ref=a&w=800"],
  traitTags: { walkability: 0.9, comfort: 0.7, culture: 0.8, novelty: 0.3 }, bookingUrl: "https://example.com/riverside",
});
export const gardenHomestay = stay({
  baseId: "hoi-an", placeId: "place-garden", name: "Garden Homestay", area: "Cam Chau", lat: 15.89, lng: 108.32,
  rating: 4.8, reviewCount: 240, price: usd(41, "per_night"), walkMinToCenter: 22, facts: ["Free bikes"], photos: ["/api/photo?ref=b&w=800"],
  traitTags: { walkability: 0.5, comfort: 0.5, nature: 0.6, novelty: 0.4 },
});
export const beachVilla = stay({
  baseId: "hoi-an", placeId: "place-villa", name: "An Bang Beach Villa", area: "An Bang", lat: 15.913, lng: 108.341,
  rating: 4.5, reviewCount: 150, price: usd(96, "per_night"), walkMinToCenter: null, facts: ["Private pool"], photos: ["/api/photo?ref=c&w=800"],
  traitTags: { walkability: 0.2, comfort: 0.8, beach: 0.95, novelty: 0.8 },
});
export const partyHostel = stay({
  baseId: "hoi-an", name: "Old Town Party Hostel", area: "Old Town", lat: 15.879, lng: 108.331,
  rating: 3.6, reviewCount: 420, price: usd(14, "per_night", "estimate"), walkMinToCenter: 5,
  traitTags: { walkability: 0.9, comfort: 0.1, nightlife: 0.9, novelty: 0.2 },
});
export const myKheBeachfront = stay({
  baseId: "da-nang", placeId: "place-mykhe", name: "My Khe Beachfront Hotel", area: "My Khe", lat: 16.06, lng: 108.246,
  rating: 4.4, reviewCount: 1310, price: usd(65, "per_night"), walkMinToCenter: 25, photos: ["/api/photo?ref=d&w=800"],
  traitTags: { beach: 0.9, comfort: 0.6, walkability: 0.5 },
});
export const hoiAnStayCandidates: RankInput<StayData>[] = [
  { id: "stay-villa", title: "An Bang Beach Villa", data: beachVilla },
  { id: "stay-hostel", title: "Old Town Party Hostel", data: partyHostel },
  { id: "stay-riverside", title: "Riverside Boutique", data: riversideBoutique },
  { id: "stay-garden", title: "Garden Homestay", data: gardenHomestay },
];

/* ---- activities ---- */
const act = (o: Record<string, unknown>): Activity => Activity.parse({ blurb: "", sources: [SOURCE], ...o });
export const LANTERN_BOAT_ID = "lantern-boat";
export const DRAGON_BRIDGE_ID = "dragon-bridge";
export const activities: Activity[] = [
  act({ id: "my-son", baseId: "hoi-an", name: "My Son Sanctuary", waypoints: [{ name: "Tower groups B, C and D", note: "The best-preserved towers." }, { name: "Tower group G", note: "Restored brickwork on a rise." }], lat: 15.764, lng: 108.124, durationMin: 180, bestTime: "morning", openHours: { open: "06:00", close: "17:00" }, price: usd(6, "per_person"), priority: 0.9, energy: 0.7, traitTags: { culture: 0.9 } }),
  act({ id: "old-town-walk", baseId: "hoi-an", name: "Old Town walk and Japanese Bridge", lat: 15.8772, lng: 108.326, durationMin: 120, bestTime: "any", price: usd(5, "per_person"), priority: 0.85, energy: 0.4 }),
  act({ id: "cooking-class", baseId: "hoi-an", name: "Tra Que cooking class", lat: 15.902, lng: 108.34, durationMin: 180, bestTime: "morning", openHours: { open: "08:00", close: "14:00" }, price: usd(35, "per_person"), needsBooking: true, priority: 0.7, energy: 0.5, indoor: true }),
  act({ id: "basket-boats", baseId: "hoi-an", name: "Cam Thanh basket boats", lat: 15.873, lng: 108.364, durationMin: 90, bestTime: "afternoon", openHours: { open: "07:00", close: "17:30" }, price: usd(8, "per_person"), priority: 0.65, energy: 0.4 }),
  act({ id: "an-bang", baseId: "hoi-an", name: "An Bang beach", lat: 15.9135, lng: 108.3408, durationMin: 120, bestTime: "afternoon", priority: 0.6, energy: 0.3 }),
  act({ id: "tailor", baseId: "hoi-an", name: "Tailor fitting", lat: 15.8785, lng: 108.3275, durationMin: 60, bestTime: "any", openHours: { open: "09:00", close: "20:00" }, priority: 0.4, energy: 0.2, indoor: true }),
  act({ id: "night-market", baseId: "hoi-an", name: "Nguyen Hoang night market", lat: 15.8755, lng: 108.3262, durationMin: 60, bestTime: "evening", openHours: { open: "17:00", close: "22:00" }, priority: 0.5, energy: 0.2 }),
  act({ id: LANTERN_BOAT_ID, baseId: "hoi-an", name: "Lantern boat on the Hoai River", lat: 15.8765, lng: 108.328, durationMin: 45, bestTime: "sunset", price: usd(6, "total"), priority: 0.6, energy: 0.2 }),
  act({ id: "herb-village", baseId: "hoi-an", name: "Tra Que herb village by bike", lat: 15.9015, lng: 108.3395, durationMin: 90, bestTime: "morning", priority: 0.45, energy: 0.4 }),
  act({ id: "pottery-village", baseId: "hoi-an", name: "Thanh Ha pottery village", lat: 15.8775, lng: 108.2995, durationMin: 75, bestTime: "any", openHours: { open: "08:00", close: "17:00" }, price: usd(2, "per_person"), priority: 0.35, energy: 0.3 }),
  act({ id: "heritage-museum", baseId: "hoi-an", name: "Precious Heritage museum", lat: 15.8768, lng: 108.3325, durationMin: 60, bestTime: "any", openHours: { open: "08:00", close: "20:00" }, priority: 0.3, energy: 0.2, indoor: true }),
  act({ id: "marble-mountains", baseId: "da-nang", name: "Marble Mountains", lat: 16.004, lng: 108.263, durationMin: 150, bestTime: "morning", openHours: { open: "07:00", close: "17:30" }, price: usd(2, "per_person"), priority: 0.8, energy: 0.7 }),
  act({ id: DRAGON_BRIDGE_ID, baseId: "da-nang", name: "Dragon Bridge fire show", lat: 16.061, lng: 108.227, durationMin: 30, bestTime: "evening", openDays: [6, 0], openHours: { open: "21:00", close: "21:30" }, priority: 0.7, energy: 0.2 }),
  act({ id: "han-market", baseId: "da-nang", name: "Han Market", lat: 16.068, lng: 108.224, durationMin: 60, bestTime: "any", openHours: { open: "06:00", close: "19:00" }, priority: 0.5, energy: 0.3, indoor: true }),
  act({ id: "my-khe", baseId: "da-nang", name: "My Khe beach", lat: 16.064, lng: 108.247, durationMin: 90, bestTime: "any", priority: 0.55, energy: 0.2 }),
  act({ id: "cham-museum", baseId: "da-nang", name: "Museum of Cham Sculpture", lat: 16.0605, lng: 108.2235, durationMin: 75, bestTime: "any", openHours: { open: "07:30", close: "17:00" }, price: usd(3, "per_person"), priority: 0.5, energy: 0.3, indoor: true }),
  act({ id: "lady-buddha", baseId: "da-nang", name: "Lady Buddha at Linh Ung Pagoda", lat: 16.1, lng: 108.278, durationMin: 90, bestTime: "afternoon", priority: 0.6, energy: 0.4 }),
];

export const solveArgs = (patch: Record<string, unknown> = {}) => ({
  startDate: START_DATE,
  route: centralRoute,
  flights: flightViaIcn as FlightData | null,
  stays: [riversideBoutique, myKheBeachfront],
  activities,
  anchors: [{ activityId: LANTERN_BOAT_ID, dayIndex: 0 }],
  pace: "moderate" as "relaxed" | "moderate" | "packed",
  ...patch,
});

/* ---- slots and options ---- */
export const slot = (slotId: string, kind: Slot["kind"], label: string, dependsOn: string[], status: Slot["status"], optionId: string | null = null): Slot =>
  Slot.parse({
    slotId, kind, label, required: kind !== "dining", dependsOn, status, inputsHash: null, speculative: false,
    decision: status === "decided" || status === "locked" ? { optionId, by: "user", at: CHECKED } : null,
  });

export const option = (id: string, slotId: string, data: OptionData, status: TripOption["status"] = "chosen", role: OptionRole | null = "best_fit"): TripOption =>
  TripOption.parse({ id, slotId, role, title: id, data, sources: [SOURCE], status });

/** Decision graph of the walkthrough with everything decided. */
export const decidedSlots = (): Slot[] => [
  slot("brief", "brief", "Brief", [], "decided"),
  slot("route", "route", "Route", ["brief"], "decided", "opt-route"),
  slot("flights", "flights", "Flights", ["route"], "decided", "opt-flights"),
  slot("stay:hoi-an", "stay", "Stay · Hoi An", ["route"], "decided", "opt-stay-hoi-an"),
  slot("stay:da-nang", "stay", "Stay · Da Nang", ["route"], "decided", "opt-stay-da-nang"),
  slot("logistics", "logistics", "Checklist", ["route"], "decided", "opt-logistics"),
  slot("days", "days", "Day plan", ["route", "stay:hoi-an", "stay:da-nang"], "decided", "opt-days"),
  slot("dining", "dining", "Dining", ["days"], "decided", "opt-dining"),
  slot("review", "review", "Review", ["flights", "stay:hoi-an", "stay:da-nang", "days", "logistics"], "empty"),
];

/* ---- dining and logistics ---- */
export const diningData: OptionData = {
  kind: "dining",
  picks: [
    { id: "din-1", dayIndex: 0, meal: "dinner", name: "Morning Glory", placeId: null, lat: 15.8768, lng: 108.3265, dish: "Cao lau", why: "Hoi An's signature noodle", priceLevel: "$$", estCost: 14, needsBooking: true, rating: 4.5, photos: [], sources: [SOURCE] },
    { id: "din-2", dayIndex: 1, meal: "lunch", name: "Banh Mi Phuong", placeId: null, lat: 15.8785, lng: 108.3318, dish: "Banh mi thap cam", why: "The famous one", priceLevel: "$", estCost: 3, needsBooking: false, rating: 4.4, photos: [], sources: [SOURCE] },
    { id: "din-3", dayIndex: 3, meal: "dinner", name: "Be Man Seafood", placeId: null, lat: 16.07, lng: 108.246, dish: "Grilled clams", why: "Beachfront seafood", priceLevel: "$$", estCost: 22, needsBooking: false, rating: 4.3, photos: [], sources: [SOURCE] },
  ],
};
export const logisticsData: OptionData = {
  kind: "logistics",
  items: [
    { id: "evisa", category: "entry", title: "Apply for the Vietnam e-visa", detail: "Takes about 3 working days.", deadline: "2027-02-08", cost: 25, choices: ["remind", "add", "done"], choice: "add", sources: [SOURCE] },
    { id: "esim", category: "connectivity", title: "Buy an eSIM", detail: "5 GB covers the trip.", deadline: null, cost: 12, choices: ["add", "skip"], choice: "add", sources: [SOURCE] },
    { id: "insurance", category: "insurance", title: "Travel insurance", detail: "Covers motorbike taxis only with a licence.", deadline: null, cost: 40, choices: ["add", "skip"], choice: "skip", sources: [SOURCE] },
    { id: "sandals", category: "packing", title: "Sandals that slip off easily", detail: "Shoes come off at temples and homestays.", deadline: null, cost: null, choices: [], choice: null, sources: [] },
  ],
};

/** Chosen options for `decidedSlots()`; `days` comes from the solver so tests exercise the real pipeline. */
export const walkthroughOptions = (days: OptionData): TripOption[] => [
  option("opt-route", "route", centralRoute),
  option("opt-flights", "flights", flightViaIcn),
  option("opt-stay-hoi-an", "stay:hoi-an", riversideBoutique),
  option("opt-stay-da-nang", "stay:da-nang", myKheBeachfront),
  option("opt-logistics", "logistics", logisticsData),
  option("opt-days", "days", days),
  option("opt-dining", "dining", diningData),
];
