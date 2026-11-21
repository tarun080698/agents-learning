import { CREW, Dossier, TRAITS, TripView, type Trait } from "@trip/protocol";
import type { z } from "zod";

/**
 * Hand-written fixtures for trips that are not made by air (no engine, no auth).
 *   Boston : New York to Boston for a weekend, a family of four. Getting there by train, coach or car; a day plan
 *            with what you do at each stop, the places inside the long ones and how you get between them; dishes
 *            to try; a "getting around" block. Stages: ask (dates + the optional budget), budget (the budget on a
 *            card of its own), plan (every card open), refined (a change request the engine could only partly
 *            do), done (locked).
 *   Goa    : Mumbai to Goa for two. One card that mixes an overnight train, a sleeper coach and a flight.
 */
type ViewIn = z.input<typeof TripView>;
type CardIn = ViewIn["feed"][number];
type OptionIn = ViewIn["options"][string];
type SlotIn = ViewIn["slots"][number];
type MapIn = ViewIn["map"][number];
type PayloadIn = CardIn["payload"];

export type GroundStage = "ask" | "budget" | "plan" | "refined" | "done";
export const GROUND_STAGES: readonly GroundStage[] = ["ask", "budget", "plan", "refined", "done"];
export const BOSTON_TRIP_ID = "fixture-boston";
export const GOA_TRIP_ID = "fixture-goa";

const NOW = "2026-11-21T15:02:00.000Z";
const src = (title: string, url: string) => ({ title, url, retrievedAt: NOW });
const price = (amount: number, basis: "total" | "per_night" | "per_person", freshness: "live" | "recent" | "estimate" = "estimate") => ({ amount, currency: "USD", basis, freshness, checkedAt: NOW });

const P = {
  jfk: { lat: 40.6413, lng: -73.7781 },
  bos: { lat: 42.3656, lng: -71.0096 },
  boston: { lat: 42.3601, lng: -71.0589 },
  southStation: { lat: 42.3519, lng: -71.0552 },
  backBay: { lat: 42.3493, lng: -71.078 },
  tatte: { lat: 42.3505, lng: -71.0763 },
  common: { lat: 42.355, lng: -71.0656 },
  northEnd: { lat: 42.3647, lng: -71.0542 },
  neptune: { lat: 42.3632, lng: -71.0561 },
  mikes: { lat: 42.3642, lng: -71.0543 },
  mfa: { lat: 42.3394, lng: -71.094 },
  fenway: { lat: 42.3467, lng: -71.0972 },
  saloniki: { lat: 42.3445, lng: -71.0999 },
  publicGarden: { lat: 42.3541, lng: -71.0704 },
  toscano: { lat: 42.3585, lng: -71.0707 },
  harvard: { lat: 42.3744, lng: -71.1169 },
  bartleys: { lat: 42.3725, lng: -71.1163 },
  seaport: { lat: 42.3528, lng: -71.043 },
  bom: { lat: 19.0896, lng: 72.8656 },
  goi: { lat: 15.3808, lng: 73.8314 },
  panjim: { lat: 15.4909, lng: 73.8278 },
};

/* ------------------------------------------------------------------ getting there: New York ⇄ Boston */
const GETTING_SOURCES = [src("Amtrak: Northeast Corridor timetable", "https://www.amtrak.com/northeast-corridor-train-schedules"), src("Wikivoyage: Boston, get in", "https://en.wikivoyage.org/wiki/Boston#Get_in")];

const BOSTON_OPTIONS: OptionIn[] = [
  {
    id: "route-boston", slotId: "route", role: "best_fit", title: "Boston, one base", status: "proposed", because: "Two nights is one city: stay central and walk.",
    data: {
      kind: "route", name: "Boston, one base", entryAirport: "BOS", exitAirport: "BOS",
      bases: [{ id: "boston", name: "Boston", nights: 2, ...P.boston, why: "The old city on foot, one museum morning and Cambridge across the river." }],
      seasonNote: "Mid-March is still cold, 2 to 8°C, and the days are bright more often than not.",
      highlights: ["The Freedom Trail end to end", "Museum of Fine Arts", "Harvard Yard"],
      tradeoffs: { pros: ["No changing hotels", "Almost everything is a walk or a short T ride"], cons: ["Too early for the Swan Boats"] }, traitTags: { walkability: 0.9, culture: 0.8 },
    },
    scores: { fit: 0.9, value: 0.8, logistics: 0.95, quality: 0.85, risk: 0.1, total: 0.88 }, sources: [src("Wikivoyage: Boston", "https://en.wikivoyage.org/wiki/Boston")],
  },
  {
    id: "go-train", slotId: "flights", role: "best_fit", title: "Train · Northeast Regional", status: "proposed",
    because: "City centre to city centre in a little over four hours, with room for the children to move about; no airport at either end.",
    data: {
      kind: "flights", summary: "Train · Northeast Regional", price: price(496, "total"), baggageNote: "Two bags each, no fee", doorToDoorHours: 5.5,
      partyNote: "4 seats come to $496; driving is $150 for everyone. With children: about 5.5 h door to door each way, with room to move about.",
      outbound: { from: "JFK", to: "BOS", stops: 0, via: [], departLocal: "2027-03-13T08:00", arriveLocal: "2027-03-13T12:10", durationHours: 4.2, airline: "Amtrak Northeast Regional", mode: "train", operator: "Amtrak Northeast Regional", fromStation: "New York Penn Station (Moynihan Train Hall)", toStation: "Boston South Station", frequencyNote: "About hourly from 06:00 to 19:00; the Acela is 30 minutes quicker for roughly twice the fare.", overnight: false },
      inbound: { from: "BOS", to: "JFK", stops: 0, via: [], departLocal: "2027-03-15T17:15", arriveLocal: "2027-03-15T21:25", durationHours: 4.2, airline: "Amtrak Northeast Regional", mode: "train", operator: "Amtrak Northeast Regional", fromStation: "Boston South Station", toStation: "New York Penn Station (Moynihan Train Hall)", frequencyNote: "About hourly until 19:15.", overnight: false },
    },
    scores: { fit: 0.9, value: 0.55, logistics: 0.9, quality: 0.85, risk: 0.1, total: 0.84 }, sources: GETTING_SOURCES,
  },
  {
    id: "go-drive", slotId: "flights", role: "best_value", title: "Drive · I-95 and the Mass Pike", status: "proposed", because: null,
    data: {
      kind: "flights", summary: "Drive · I-95 and the Mass Pike", price: price(150, "total"), baggageNote: null, doorToDoorHours: 4.5,
      partyNote: "One car for all 4: $150 against $176 for 4 seats. With children: about 4.5 h door to door each way, with stops when you choose.",
      outbound: { from: "JFK", to: "BOS", stops: 0, via: [], departLocal: null, arriveLocal: null, durationHours: 4.25, airline: null, mode: "drive", operator: null, fromStation: null, toStation: null, frequencyNote: null, overnight: false },
      inbound: { from: "BOS", to: "JFK", stops: 0, via: [], departLocal: null, arriveLocal: null, durationHours: 4.25, airline: null, mode: "drive", operator: null, fromStation: null, toStation: null, frequencyNote: null, overnight: false },
    },
    scores: { fit: 0.7, value: 0.9, logistics: 0.7, quality: 0.7, risk: 0.2, total: 0.76 }, sources: [src("Wikivoyage: Boston, get in by car", "https://en.wikivoyage.org/wiki/Boston#By_car")],
  },
  {
    id: "go-coach", slotId: "flights", role: "wildcard", title: "Coach · FlixBus", status: "proposed", because: null,
    data: {
      kind: "flights", summary: "Coach · FlixBus", price: price(176, "total"), baggageNote: "One hold bag each", doorToDoorHours: 5.5,
      partyNote: "4 seats come to $176; driving is $150 for everyone. With children: about 5.5 h door to door each way, with room to move about.",
      outbound: { from: "JFK", to: "BOS", stops: 0, via: [], departLocal: "2027-03-13T07:30", arriveLocal: "2027-03-13T12:00", durationHours: 4.5, airline: "FlixBus", mode: "coach", operator: "FlixBus", fromStation: "Midtown, 31st St and 8th Ave", toStation: "South Station Bus Terminal", frequencyNote: "Every 60 to 90 minutes from 06:30 to 20:00.", overnight: false },
      inbound: { from: "BOS", to: "JFK", stops: 0, via: [], departLocal: "2027-03-15T16:30", arriveLocal: "2027-03-15T21:00", durationHours: 4.5, airline: "FlixBus", mode: "coach", operator: "FlixBus", fromStation: "South Station Bus Terminal", toStation: "Midtown, 31st St and 8th Ave", frequencyNote: "Every 60 to 90 minutes until 19:30.", overnight: false },
    },
    scores: { fit: 0.6, value: 0.85, logistics: 0.65, quality: 0.6, risk: 0.25, total: 0.68 }, sources: [src("FlixBus: New York to Boston", "https://www.flixbus.com/bus/new-york-ny/boston-ma")],
  },
  {
    id: "st-backbay", slotId: "stay:boston", role: "best_fit", title: "Back Bay brownstone inn", status: "proposed", because: "Two connecting rooms on a quiet Back Bay street, a ten-minute walk from the Common.",
    data: {
      kind: "stay", baseId: "boston", name: "Back Bay Brownstone Inn", area: "Back Bay", ...P.backBay, rating: 4.5, reviewCount: 1840, price: price(289, "per_night", "recent"), walkMinToCenter: 10,
      facts: ["Two connecting rooms", "Breakfast included", "Green Line at Copley, 4 min"], photos: [], traitTags: { walkability: 0.9, comfort: 0.7 }, bookingUrl: "https://example.com/stay/back-bay",
    },
    scores: { fit: 0.9, value: 0.7, logistics: 0.9, quality: 0.85, risk: 0.1, total: 0.86 }, sources: [src("Google Maps listing", "https://maps.google.com/?q=Back+Bay+Boston")],
  },
  { id: "days-boston", slotId: "days", role: null, title: "Three days in Boston", status: "proposed", because: null, data: { kind: "days", days: [] }, sources: [src("Freedom Trail Foundation", "https://www.thefreedomtrail.org")] },
  { id: "dining-boston", slotId: "dining", role: null, title: "6 places to eat", status: "proposed", because: null, data: { kind: "dining", picks: [] }, sources: [src("Google Maps: North End", "https://maps.google.com/?q=North+End+Boston")] },
  { id: "logistics-boston", slotId: "logistics", role: null, title: "Before you go", status: "proposed", because: null, data: { kind: "logistics", items: [] }, sources: [src("MBTA: fares", "https://www.mbta.com/fares")] },
];

/* ------------------------------------------------------------------ day plans: what you do, where inside, how you get there */
type ItemExtra = { travel?: number; mode?: "walk" | "transit" | "ride" | "bike"; note?: string; cost?: number; what?: string; waypoints?: { name: string; note: string }[]; placeId?: string };
const item = (id: string, type: "arrival" | "departure" | "transfer" | "activity" | "meal" | "free" | "anchor", start: string, end: string, title: string, at: { lat: number; lng: number } | null, x: ItemExtra = {}) => ({
  id, type, start, end, title, lat: at?.lat ?? null, lng: at?.lng ?? null, placeId: x.placeId ?? null,
  travelMinFromPrev: x.travel ?? null, note: x.note ?? null, cost: x.cost ?? null,
  ...(x.what ? { description: x.what } : {}), ...(x.waypoints ? { waypoints: x.waypoints } : {}), ...(x.mode ? { travelMode: x.mode } : {}),
});

export const BOSTON_DAYS = [
  {
    index: 0, date: "2027-03-13", baseId: "boston", title: "The old city on foot",
    summary: "Off the train at noon, bags to the inn, then the Freedom Trail from the Common to the North End and dinner where it ends.",
    items: [
      item("b1-1", "arrival", "12:10", "12:25", "Arrive at Boston South Station", P.southStation),
      item("b1-2", "transfer", "12:25", "12:50", "Transfer to Back Bay Brownstone Inn", P.backBay, { note: "About 20 min on the Red and Green lines to Copley, or a 10 min cab for the four of you." }),
      item("b1-3", "meal", "13:05", "14:00", "Lunch: Tatte Bakery & Cafe", P.tatte, { travel: 5, mode: "walk", cost: 62, placeId: "p-tatte", what: "Shakshuka or the lamb hash, and a pastry box for later. Order at the counter; tables upstairs turn over fast." }),
      item("b1-4", "activity", "14:20", "17:50", "Freedom Trail: Boston Common to the North End", P.common, {
        travel: 12, mode: "walk",
        what: "Follow the red-brick line set into the pavement through the oldest part of the city: about 4 km end to end, flat, and you can stop anywhere. Allow three and a half hours with the children; the burying grounds and the market are the easy breaks.",
        waypoints: [
          { name: "Boston Common", note: "start at the visitor kiosk on Tremont Street; trail maps are $3" },
          { name: "Massachusetts State House", note: "the gold dome; the best photo is from the steps" },
          { name: "Granary Burying Ground", note: "Paul Revere and Sam Adams; ten minutes is enough" },
          { name: "Old State House", note: "the balcony the Declaration was read from; going in is $15" },
          { name: "Faneuil Hall and Quincy Market", note: "snack stop and street performers" },
          { name: "Paul Revere House", note: "$6, twenty minutes, the oldest house downtown" },
          { name: "Old North Church", note: "\"one if by land\": the trail's last stop for today" },
        ],
      }),
      item("b1-5", "meal", "18:10", "19:30", "Dinner: Neptune Oyster", P.neptune, { travel: 4, mode: "walk", cost: 190, placeId: "p-neptune", what: "The hot lobster roll with butter is the reason to come. No reservations: put your name down and walk the neighbourhood while you wait." }),
      item("b1-6", "activity", "19:40", "20:10", "Cannoli at Mike's Pastry", P.mikes, { travel: 3, mode: "walk", cost: 24, placeId: "p-mikes", what: "Florentine or plain ricotta, boxed and tied with string. Cash only; the queue moves quickly." }),
      item("b1-7", "transfer", "20:15", "20:40", "Back to the inn", P.backBay, { travel: 22, mode: "transit", note: "Orange Line from Haymarket to Back Bay." }),
    ],
  },
  {
    index: 1, date: "2027-03-14", baseId: "boston", title: "A museum morning, a ballpark, Beacon Hill at dusk",
    summary: "The Museum of Fine Arts while it is quiet, Fenway after lunch, then the Public Garden and the gaslit lanes of Beacon Hill.",
    items: [
      item("b2-1", "activity", "10:00", "13:00", "Museum of Fine Arts", P.mfa, {
        travel: 18, mode: "transit", cost: 54,
        what: "Three hours covers the highlights if you pick a wing and stay in it. Under-17s are free at weekends; the Huntington Avenue entrance has the shorter line.",
        waypoints: [
          { name: "Art of the Americas wing", note: "Sargent's Daughters of Edward Darley Boit, level 2" },
          { name: "Egyptian galleries", note: "the mummies are what the children will remember" },
          { name: "Impressionist gallery", note: "a wall of Monets, one of the largest groups outside France" },
          { name: "Shapiro Courtyard", note: "coffee under the glass roof before you leave" },
        ],
      }),
      item("b2-2", "meal", "13:15", "14:15", "Lunch: Saloniki Greek", P.saloniki, { travel: 9, mode: "walk", cost: 58, placeId: "p-saloniki" }),
      item("b2-3", "activity", "14:45", "15:45", "Fenway Park tour", P.fenway, { travel: 8, mode: "walk", note: "Ticket not included: price not confirmed. Book ahead.", what: "An hour inside the oldest ballpark in the majors: up to the Green Monster seats and through the press box. Tours leave on the hour." }),
      item("b2-4", "anchor", "16:30", "18:00", "Public Garden and Beacon Hill at dusk", P.publicGarden, {
        travel: 15, mode: "transit", cost: 0,
        what: "Loop the lagoon, find the bronze ducklings, then climb into Beacon Hill as the gas lamps come on. Easy walking, mostly flat until the hill.",
        waypoints: [
          { name: "Make Way for Ducklings", note: "the bronze family by the Charles Street gate" },
          { name: "Acorn Street", note: "the cobbled lane everyone photographs; keep to the pavement, people live here" },
          { name: "Charles Street", note: "antique shops and a hot chocolate before dinner" },
        ],
      }),
      item("b2-5", "meal", "18:20", "19:45", "Dinner: Toscano", P.toscano, { travel: 6, mode: "walk", cost: 152, placeId: "p-toscano" }),
    ],
  },
  {
    index: 2, date: "2027-03-15", baseId: "boston", title: "Harvard Yard, then the train home",
    summary: "Across the river for the morning, back for the bags, and the 17:15 from South Station.",
    items: [
      item("b3-1", "activity", "09:30", "12:00", "Harvard Yard and Harvard Square", P.harvard, {
        travel: 24, mode: "transit", cost: 0,
        what: "Walk the Yard gate to gate, then the bookshops on the square. The student-led tour is free and leaves from the Smith Center at 10:00.",
        waypoints: [
          { name: "Johnston Gate", note: "the way in from the square" },
          { name: "John Harvard statue", note: "the \"statue of three lies\"; the tour explains why" },
          { name: "Widener Library steps", note: "the widest view of the Yard" },
          { name: "Harvard Book Store", note: "the basement is second-hand and remainders" },
        ],
      }),
      item("b3-2", "meal", "12:10", "13:10", "Lunch: Mr. Bartley's Burger Cottage", P.bartleys, { travel: 4, mode: "walk", cost: 64, placeId: "p-bartleys" }),
      item("b3-3", "transfer", "14:40", "15:10", "Check out and collect your bags", P.backBay, { travel: 30, mode: "transit" }),
      item("b3-4", "transfer", "16:20", "16:45", "Go to Boston South Station", P.southStation, { note: "About 20 min by T; leave by 16:20 to be on the platform with time to spare." }),
      item("b3-5", "departure", "17:15", "17:15", "Depart from Boston South Station", P.southStation, { note: "Northeast Regional leaves at 17:15." }),
    ],
  },
];

/** The same Sunday after "less walking and more time at the museum, and add the Tea Party ship": one part could not be done. */
const DAY2_REFINED = {
  ...BOSTON_DAYS[1]!,
  title: "A longer museum morning, Beacon Hill at dusk",
  summary: "Four hours at the Museum of Fine Arts, a taxi to lunch, then the Public Garden and Beacon Hill.",
  items: [
    { ...BOSTON_DAYS[1]!.items[0]!, end: "14:00" },
    { ...BOSTON_DAYS[1]!.items[1]!, start: "14:15", end: "15:15", travelMinFromPrev: 6, travelMode: "ride" as const },
    { ...BOSTON_DAYS[1]!.items[3]!, start: "16:00", end: "17:30", travelMinFromPrev: 12, travelMode: "ride" as const },
    { ...BOSTON_DAYS[1]!.items[4]!, start: "17:50", end: "19:15" },
  ],
};

export const BOSTON_DINING = [
  { id: "bf1", dayIndex: 0, meal: "lunch" as const, name: "Tatte Bakery & Cafe", placeId: "p-tatte", dish: "Shakshuka", why: "Five minutes from the inn, quick at the counter, and it has something for everyone.", priceLevel: "$$" as const, estCost: 62, needsBooking: false, rating: 4.5, ...P.tatte },
  { id: "bf2", dayIndex: 0, meal: "dinner" as const, name: "Neptune Oyster", placeId: "p-neptune", dish: "Hot lobster roll", why: "Where the Freedom Trail ends. No reservations: name down, then walk.", priceLevel: "$$$" as const, estCost: 190, needsBooking: false, rating: 4.6, ...P.neptune },
  { id: "bf3", dayIndex: 0, meal: "snack" as const, name: "Mike's Pastry", placeId: "p-mikes", dish: "Cannoli", why: "Three minutes from dinner. Cash only.", priceLevel: "$" as const, estCost: 24, needsBooking: false, rating: 4.4, ...P.mikes },
  // Matched in code from the pool: no dish, a line of facts.
  { id: "bf4", dayIndex: 1, meal: "lunch" as const, name: "Saloniki Greek", placeId: "p-saloniki", dish: null, why: "Greek · rated 4.5 by 1,200, 9 min from where you are. ≈ $15 each", priceLevel: "$" as const, estCost: 58, needsBooking: false, rating: 4.5, ...P.saloniki },
  { id: "bf5", dayIndex: 1, meal: "dinner" as const, name: "Toscano", placeId: "p-toscano", dish: null, why: "Italian · rated 4.5 by 1,900, 6 min from where you are. ≈ $38 each", priceLevel: "$$" as const, estCost: 152, needsBooking: true, rating: 4.5, ...P.toscano },
  { id: "bf6", dayIndex: 2, meal: "lunch" as const, name: "Mr. Bartley's Burger Cottage", placeId: "p-bartleys", dish: null, why: "Burgers · rated 4.4 by 5,200, 4 min from where you are. ≈ $16 each", priceLevel: "$" as const, estCost: 64, needsBooking: false, rating: 4.4, ...P.bartleys },
];

export const BOSTON_DISHES = [
  { dish: "Lobster roll", placeId: "p-neptune", note: "Hot with butter is the Boston way; cold with mayonnaise is the Maine way." },
  { dish: "Cannoli", placeId: "p-mikes", note: "The North End's argument is Mike's or Modern. You are at Mike's." },
  { dish: "New England clam chowder", placeId: null, note: "Thick, white, with oyster crackers. Union Oyster House, on the trail, serves it by the cup." },
  { dish: "Boston cream pie", placeId: null, note: "Invented at the Parker House hotel, which still serves it, a block from the Common." },
];

export const BOSTON_CHECKLIST = [
  { id: "tickets", category: "transport" as const, title: "Book the train seats", detail: "Northeast Regional fares rise as the train fills. Saver fares for mid-March are usually gone two weeks out.", deadline: "2027-02-27", cost: null, choices: ["remind" as const, "done" as const], sources: [src("Amtrak: fares", "https://www.amtrak.com/fares")] },
  { id: "layers", category: "packing" as const, title: "Pack for 2 to 8°C", detail: "A warm coat, a hat and shoes for four kilometres of brick pavement on day one.", choices: [], sources: [] },
  {
    id: "getting-around-boston", category: "transport" as const, title: "Getting around Boston",
    detail: "With 4 of you, children included, one car is simpler than seats each: pre-book a car or van with a driver for the longer hops and the station run (ask your stay; fix the price first), and use Uber or Lyft for short rides. The metro is fine for one or two central hops outside rush hour. The centre itself is best on foot.",
    deadline: null, cost: null, choices: [], sources: [src("Boston: getting around (Wikivoyage)", "https://en.wikivoyage.org/wiki/Boston#Get_around")],
  },
];

const BOSTON_BUDGET = {
  currency: "USD", cap: 1900, total: 1774, unpricedCount: 1,
  lines: [
    { slotId: "flights", label: "Getting there", amount: 496, freshness: "estimate" as const },
    { slotId: "stay:boston", label: "Stay · Boston · 2 nights", amount: 578, freshness: "recent" as const },
    { slotId: "days", label: "Activities and transfers", amount: 150, freshness: "estimate" as const },
    { slotId: "dining", label: "Food", amount: 550, freshness: "estimate" as const },
  ],
};

/* ------------------------------------------------------------------ pieces */
function taste(bumps: Partial<Record<Trait, [number, number]>> = {}) {
  const traits = {} as Record<Trait, { mean: number; uncertainty: number }>;
  for (const t of TRAITS) traits[t] = { mean: bumps[t]?.[0] ?? 0.5, uncertainty: bumps[t]?.[1] ?? 0.8 };
  return { traits, evidence: [] };
}
function crew(states: Record<string, ["working" | "done" | "failed", string | null]>) {
  return CREW.map((c) => { const s = states[c.id]; return { id: c.id as string, state: s ? s[0] : ("idle" as const), note: s ? s[1] : null }; });
}
function slots(tripStay: string, getting: string, status: Record<string, SlotIn["status"]>, decisions: Record<string, string> = {}, withStay = true): SlotIn[] {
  const base: [string, SlotIn["kind"], string, boolean, string[]][] = [
    ["brief", "brief", "Brief", true, []], ["route", "route", "Route", true, ["brief"]], ["flights", "flights", getting, true, ["route"]],
    ...(withStay ? ([[`stay:${tripStay.toLowerCase()}`, "stay", `Stay · ${tripStay}`, true, ["route"]]] as [string, SlotIn["kind"], string, boolean, string[]][]) : []),
    ["days", "days", "Days", true, ["route"]], ["dining", "dining", "Dining", false, ["days"]], ["logistics", "logistics", "Logistics", true, ["route"]], ["review", "review", "Review", true, ["days"]],
  ];
  return base.map(([slotId, kind, label, required, dependsOn]) => {
    const st = status[slotId] ?? "empty";
    const decided = st === "decided" || st === "locked";
    return { slotId, kind, label, required, dependsOn, status: st, inputsHash: null, speculative: false, decision: decided ? { optionId: decisions[slotId] ?? null, by: "user" as const, reason: null, external: null, at: NOW } : null };
  });
}

let n = 0;
function card(tripId: string, id: string, payload: PayloadIn, state: "shown" | "answered" = "shown", slotId: string | null = null): CardIn {
  n += 1;
  const at = new Date(Date.parse("2026-11-21T15:00:00.000Z") + n * 9000).toISOString();
  return { id, tripId, slotId, state, payload, score: {}, shownAt: at, createdAt: at };
}

const BOSTON_PROMPT = "New York to Boston for a weekend by train, two adults and two kids";
const BOSTON_BRIEF = {
  rawPrompt: BOSTON_PROMPT,
  destination: { query: "Boston", country: "US", packId: null },
  origin: { city: "New York", airport: "JFK" },
  nights: 2,
  travelers: { adults: 2, children: 2 },
  budget: { level: "mid" as const, cap: null as number | null, currency: "USD" },
  passportCountry: "US",
  assumptions: [
    { field: "travelers", label: "2 adults, 2 children", confidence: 1, source: "stated" as const },
    { field: "origin", label: "From New York", confidence: 1, source: "stated" as const },
    { field: "budget", label: "Mid budget (assumed)", confidence: 0.5, source: "default" as const },
  ],
};
const BOSTON_DATES = { start: "2027-03-13", end: "2027-03-15", hint: "a weekend in March" };

const BUDGET_QUESTION = {
  id: "budget", prompt: "Roughly what should the whole trip cost, all 4 travelers? (optional, in USD)", input: "chips" as const,
  chips: [{ value: "under:1100", label: "Under $1,100" }, { value: "range:1100-1900", label: "$1,100–1,900" }, { value: "range:1900-3200", label: "$1,900–3,200" }, { value: "skip", label: "No limit / not sure" }],
};
const WEEKEND_CHIPS = [{ value: "2027-03-06..2027-03-08", label: "Mar 6–8" }, { value: "2027-03-13..2027-03-15", label: "Mar 13–15" }, { value: "2027-03-20..2027-03-22", label: "Mar 20–22" }];

function bostonMap(withDays: boolean): MapIn[] {
  const out: MapIn[] = [
    { kind: "pin", id: "base:boston", role: "base", label: "Boston", ...P.boston },
    // As the engine sends it whatever the mode: the entry airport's own point, and a line from the origin's airport.
    { kind: "pin", id: "airport:BOS", role: "airport", label: "BOS", ...P.bos },
    { kind: "path", id: "flight:outbound", role: "flight", points: [P.jfk, P.bos] },
    { kind: "pin", id: "stay:st-backbay", role: withDays ? "stay" : "candidate", label: "Back Bay Brownstone Inn", ...P.backBay, optionId: "st-backbay" },
  ];
  if (!withDays) return out;
  for (const day of BOSTON_DAYS) {
    const pts = day.items.filter((i) => i.lat != null && i.lng != null && i.type !== "arrival" && i.type !== "departure").map((i) => ({ lat: i.lat as number, lng: i.lng as number }));
    out.push({ kind: "path", id: `day:${day.index}`, role: "day", dayIndex: day.index, points: pts });
    for (const i of day.items) if ((i.type === "activity" || i.type === "anchor") && i.lat != null && i.lng != null) out.push({ kind: "pin", id: `activity:${day.index}:${i.id}`, role: "activity", label: i.title, lat: i.lat, lng: i.lng, dayIndex: day.index });
  }
  return out;
}

function bostonOptions(): Record<string, OptionIn> {
  const options: Record<string, OptionIn> = {};
  for (const o of BOSTON_OPTIONS) {
    if (o.id === "days-boston") options[o.id] = { ...o, data: { kind: "days", days: BOSTON_DAYS } };
    else if (o.id === "dining-boston") options[o.id] = { ...o, data: { kind: "dining", picks: BOSTON_DINING, signatureDishes: BOSTON_DISHES } };
    else if (o.id === "logistics-boston") options[o.id] = { ...o, data: { kind: "logistics", items: BOSTON_CHECKLIST } };
    else options[o.id] = o;
  }
  return options;
}

const GETTING_CARD: Extract<PayloadIn, { type: "options" }> = {
  type: "options", title: "Getting there · New York ⇄ Boston", slotId: "flights", optionIds: ["go-train", "go-drive", "go-coach"], pickId: "go-train",
  because: "City centre to city centre in a little over four hours, with room for the children to move about; no airport at either end.",
  refineChips: ["Cheaper", "Faster door to door", "Earlier arrival"],
};

function bostonEarly(stage: "ask" | "budget"): ViewIn {
  n = 0;
  const id = BOSTON_TRIP_ID;
  const feed: CardIn[] = [
    card(id, "b-user", { type: "user_message", text: BOSTON_PROMPT }),
    card(id, "b-hello", { type: "message", text: "Boston for a weekend, the four of you. The train is the natural way from New York; I'm checking the car and the coach against it." }),
  ];
  if (stage === "ask") {
    feed.push(card(id, "b-ask", { type: "ask", title: "Assumed · tap to change", assumptions: BOSTON_BRIEF.assumptions, questions: [{ id: "dates", prompt: "Which weekend?", input: "date_range", chips: WEEKEND_CHIPS }, BUDGET_QUESTION] }, "shown", "brief"));
  } else {
    feed.push(
      card(id, "b-ask-dates", { type: "ask", title: "Assumed · tap to change", assumptions: BOSTON_BRIEF.assumptions, questions: [{ id: "dates", prompt: "Which weekend?", input: "date_range", chips: WEEKEND_CHIPS, answer: "2027-03-13..2027-03-15" }] }, "answered", "brief"),
      card(id, "b-budget-msg", { type: "message", text: "One optional question while I sketch the routes: a rough budget lets me pitch the stays right. Skip it if you'd rather not say." }),
      card(id, "b-ask-budget", { type: "ask", title: "One optional question", assumptions: BOSTON_BRIEF.assumptions, questions: [BUDGET_QUESTION] }, "shown", "brief"),
    );
  }
  return {
    trip: { id, title: "Boston · 2 nights", status: "draft", version: 0, amending: false, brief: stage === "budget" ? { ...BOSTON_BRIEF, dates: BOSTON_DATES } : BOSTON_BRIEF, shareToken: null, lastSeq: 8, createdAt: new Date(Date.now() - 14_000).toISOString() },
    slots: slots("Boston", "Getting there", { brief: stage === "budget" ? "decided" : "options_ready", route: "researching" }, {}, false),
    feed, options: {},
    crew: crew({ concierge: ["done", "Said hello"], intake: ["done", "Parsed your sentence into a brief"], director: ["working", "Lining up the first card"], strategist: ["working", "One base or two for two nights"] }),
    budget: { currency: "USD", cap: null, total: 0, lines: [] }, taste: taste(), map: [{ kind: "pin", id: "base:boston", role: "candidate", label: "Boston", ...P.boston }],
    progress: { required: 6, decided: stage === "budget" ? 1 : 0, estSecondsLeft: 240 }, mock: true,
  };
}

function bostonPlan(stage: "plan" | "refined" | "done"): ViewIn {
  n = 0;
  const id = BOSTON_TRIP_ID;
  const brief = { ...BOSTON_BRIEF, dates: BOSTON_DATES, budget: { ...BOSTON_BRIEF.budget, cap: 1900 }, assumptions: BOSTON_BRIEF.assumptions.map((a) => (a.field === "budget" ? { field: "budget", label: "Under $1,900", confidence: 1, source: "stated" as const } : a)) };
  const days = stage === "refined" ? BOSTON_DAYS.map((d) => (d.index === 1 ? DAY2_REFINED : d)) : BOSTON_DAYS;
  const done = stage === "done";
  const st = (open: "shown" | "answered" = "shown"): "shown" | "answered" => (done ? "answered" : open);
  const feed: CardIn[] = [
    card(id, "b-user", { type: "user_message", text: BOSTON_PROMPT }),
    card(id, "b-hello", { type: "message", text: "Boston for a weekend, the four of you. The train is the natural way from New York; I'm checking the car and the coach against it." }),
    card(id, "b-ask", { type: "ask", title: "Assumed · tap to change", assumptions: brief.assumptions, questions: [{ id: "dates", prompt: "Which weekend?", input: "date_range", chips: WEEKEND_CHIPS, answer: "2027-03-13..2027-03-15" }, { ...BUDGET_QUESTION, answer: "range:1100-1900" }] }, "answered", "brief"),
    card(id, "b-route", { type: "options", title: "Route shape", slotId: "route", optionIds: ["route-boston"], pickId: "route-boston", because: "Two nights is one city: stay central and walk.", chosenId: "route-boston" }, "answered", "route"),
    card(id, "b-msg-getting", { type: "message", text: "Ways to get there are in; my pick is the train. City centre to city centre in a little over four hours, with room for the children to move about." }),
    card(id, "b-getting", done ? { ...GETTING_CARD, chosenId: "go-train" } : GETTING_CARD, st(), "flights"),
    card(id, "b-stay", { type: "options", title: "Stays · Boston · 2 nights", slotId: "stay:boston", optionIds: ["st-backbay"], pickId: "st-backbay", because: "Two connecting rooms on a quiet Back Bay street, a ten-minute walk from the Common.", chosenId: "st-backbay", delegated: true }, "answered", "stay:boston"),
    card(id, "b-msg-days", { type: "message", text: "Three days, built around the Freedom Trail on the afternoon you arrive and one museum morning." }),
    ...(stage === "refined" ? [
      card(id, "b-user-refine", { type: "user_message", text: "Less walking on Sunday, more time at the museum, and add the Tea Party ship" }),
      card(id, "b-miss", { type: "message", text: "I could not do all of that: the Boston Tea Party Ships are closed on the Sunday you are there, so they were not added; the Fenway tour came out to make room for the longer museum visit." }),
    ] : []),
    card(id, "b-days", { type: "day_plan", title: "Three days, composed", slotId: "days", optionId: "days-boston", days, findings: [], accepted: done }, st(), "days"),
    card(id, "b-dining", { type: "dining", slotId: "dining", optionId: "dining-boston", picks: BOSTON_DINING, summary: "Six places on your route. Three are local favourites for a dish; three are matched to where you will be standing.", accepted: done }, st(), "dining"),
    card(id, "b-checklist", { type: "checklist", slotId: "logistics", optionId: "logistics-boston", items: BOSTON_CHECKLIST.map((i) => (done && i.id === "tickets" ? { ...i, choice: "remind" as const } : i)), accepted: done }, st(), "logistics"),
    ...(done ? [
      card(id, "b-review", { type: "review", canLock: true, locked: true, budget: BOSTON_BUDGET, findings: [{ id: "rv-fenway", severity: "info" as const, slotId: "days", title: "1 ticket not priced", detail: "The total does not include Fenway Park tour: no price could be confirmed for it.", fix: null, sources: [] }] }, "answered", "review"),
      card(id, "b-reveal", { type: "reveal", title: "Boston", subtitle: "Mar 13–15 · 1 base · 3 days", version: 1, total: 1774, currency: "USD", shareToken: "fixture-boston-share" }),
    ] : []),
  ];
  const all = ["brief", "route", "flights", "stay:boston", "days", "dining", "logistics", "review"];
  const options = bostonOptions();
  if (stage === "refined") options["days-boston"] = { ...options["days-boston"]!, data: { kind: "days", days } };
  if (done) for (const k of ["route-boston", "go-train", "st-backbay", "days-boston", "dining-boston", "logistics-boston"]) options[k] = { ...options[k]!, status: "chosen" };
  return {
    trip: { id, title: "Boston", status: done ? "ready" : "planning", version: done ? 1 : 0, amending: false, brief, shareToken: done ? "fixture-boston-share" : null, lastSeq: 60, createdAt: new Date(Date.now() - (done ? 221_000 : 150_000)).toISOString() },
    slots: done
      ? slots("Boston", "Getting there", Object.fromEntries(all.map((s) => [s, "locked" as const])), { route: "route-boston", flights: "go-train", "stay:boston": "st-backbay", days: "days-boston", dining: "dining-boston", logistics: "logistics-boston" })
      : slots("Boston", "Getting there", { brief: "decided", route: "decided", flights: "options_ready", "stay:boston": "decided", days: "options_ready", dining: "options_ready", logistics: "options_ready" }, { route: "route-boston", "stay:boston": "st-backbay" }),
    feed, options,
    crew: done ? CREW.map((c) => ({ id: c.id as string, state: "done" as const, note: null })) : crew({ concierge: ["done", "Introduced the day plans"], director: ["working", "Pacing the next card"], flight_scout: ["done", "Compared the train, the coach and the drive"], composer: ["done", "Composed three days"], food_scout: ["done", "Matched six tables from 64 places"], logistics_officer: ["done", "Worked out getting around for four"] }),
    budget: done ? BOSTON_BUDGET : { currency: "USD", cap: 1900, total: 578, lines: [BOSTON_BUDGET.lines[1]!] },
    taste: taste({ walkability: [0.82, 0.3], culture: [0.76, 0.4] }),
    map: bostonMap(true),
    progress: { required: 7, decided: done ? 7 : 3, estSecondsLeft: done ? 0 : 120 }, mock: true,
    ...(done ? {
      bookings: [], bookingProgress: { booked: 0, total: 2 }, bookingPending: false, updates: [], monitor: { enabled: true, lastCheckedAt: null }, debrief: { available: false, done: false },
      bookables: [
        { slotId: "flights", itemId: null, kind: "flight" as const, label: "Train tickets", detail: "JFK ⇄ BOS · Mar 13 – Mar 15", required: true, booked: false },
        { slotId: "stay:boston", itemId: null, kind: "stay" as const, label: "Stay · Boston", detail: "Back Bay Brownstone Inn · Mar 13–15", required: true, booked: false },
      ],
    } : {}),
  };
}

export function buildBostonFixture(stage: GroundStage = "plan"): TripView {
  return TripView.parse(stage === "ask" || stage === "budget" ? bostonEarly(stage) : bostonPlan(stage));
}

/** The locked Boston weekend as a dossier, for /dev/dossier?trip=boston and /dev/share?trip=boston. */
export function buildBostonDossier(): Dossier {
  const view = buildBostonFixture("done");
  const data = (id: string) => view.options[id]?.data ?? null;
  return Dossier.parse({
    tripId: BOSTON_TRIP_ID, title: "Boston", version: 1, lockedAt: "2026-11-21T15:06:10.000Z", brief: view.trip.brief,
    route: data("route-boston"), flights: data("go-train"), stays: [data("st-backbay")],
    days: BOSTON_DAYS, dining: [data("dining-boston")], logistics: BOSTON_CHECKLIST.map((i) => (i.id === "tickets" ? { ...i, choice: "remind" } : i)),
    budget: BOSTON_BUDGET,
    bookingLinks: [
      { slotId: "flights", label: "Amtrak Northeast Regional: New York Penn Station (Moynihan Train Hall) to Boston South Station", url: "https://www.amtrak.com", deadline: "2027-02-27" },
      { slotId: "stay:boston", label: "Back Bay Brownstone Inn · 2 nights", url: "https://example.com/stay/back-bay", deadline: null },
      { slotId: "dining", label: "Reserve Toscano", url: "https://www.google.com/search?q=Toscano+Boston+reservation", deadline: "2027-03-14" },
    ],
    packing: ["A warm coat and a hat", "Shoes for a long walk on brick", "Layers for heated museums", "A day bag for the pastry box", "Train tickets on your phone"],
    taxiSheet: [{ name: "Back Bay Brownstone Inn", address: "Newbury Street, Back Bay, Boston, MA", localAddress: null }, { name: "Boston South Station", address: "700 Atlantic Avenue, Boston, MA", localAddress: null }],
    ics: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//trip-studio//fixture//EN\r\nEND:VCALENDAR\r\n",
    status: "ready", bookings: view.bookings, bookables: view.bookables, bookingProgress: view.bookingProgress, updates: [], monitor: { enabled: true, lastCheckedAt: null }, debrief: { available: false, done: false },
  });
}

/* ------------------------------------------------------------------ Mumbai ⇄ Goa: an overnight train, a coach, a flight */
const GOA_OPTIONS: OptionIn[] = [
  {
    id: "route-goa", slotId: "route", role: "best_fit", title: "North Goa, one base", status: "proposed", because: "Four nights in one place: Panjim for the old quarter, the beaches a short ride north.",
    data: {
      kind: "route", name: "North Goa, one base", entryAirport: "GOI", exitAirport: "GOI", bases: [{ id: "panjim", name: "Panjim", nights: 4, ...P.panjim, why: "The Latin quarter on foot and the northern beaches within half an hour." }],
      seasonNote: "January is dry and warm, 21 to 32°C, and the busiest month of the year.", highlights: ["Fontainhas", "Old Goa's churches", "Ashwem beach"], tradeoffs: { pros: ["No packing and unpacking"], cons: ["South Goa is a day trip"] }, traitTags: { beach: 0.8, culture: 0.6 },
    },
    scores: { fit: 0.88, value: 0.8, logistics: 0.9, quality: 0.85, risk: 0.1, total: 0.86 }, sources: [src("Wikivoyage: Goa", "https://en.wikivoyage.org/wiki/Goa")],
  },
  {
    id: "goa-train", slotId: "flights", role: "best_fit", title: "Train, overnight · Konkan Kanya Express", status: "proposed",
    because: "You sleep through the journey and wake on the Konkan coast: it costs a third of the flight and saves a hotel night each way.",
    data: {
      kind: "flights", summary: "Train, overnight · Konkan Kanya Express", price: price(64, "total"), baggageNote: "Berths in AC 2-tier; bedding provided", doorToDoorHours: 13,
      outbound: { from: "BOM", to: "GOI", stops: 0, via: [], departLocal: "2027-01-15T23:05", arriveLocal: "2027-01-16T10:45", durationHours: 11.7, airline: "Indian Railways", mode: "train", operator: "Indian Railways · Konkan Kanya Express (20111)", fromStation: "Mumbai CSMT", toStation: "Madgaon Junction", frequencyNote: "One overnight departure each evening; reservations open 60 days ahead and sell out for January.", overnight: true },
      inbound: { from: "GOI", to: "BOM", stops: 0, via: [], departLocal: "2027-01-20T18:00", arriveLocal: "2027-01-21T05:50", durationHours: 11.8, airline: "Indian Railways", mode: "train", operator: "Indian Railways · Konkan Kanya Express (20112)", fromStation: "Madgaon Junction", toStation: "Mumbai CSMT", frequencyNote: "One overnight departure each evening.", overnight: true },
    },
    scores: { fit: 0.86, value: 0.9, logistics: 0.7, quality: 0.75, risk: 0.2, total: 0.82 }, sources: [src("Konkan Railway: timetable", "https://konkanrailway.com"), src("IRCTC", "https://www.irctc.co.in")],
  },
  {
    id: "goa-coach", slotId: "flights", role: "best_value", title: "Coach, overnight · Paulo Travels", status: "proposed", because: null,
    data: {
      kind: "flights", summary: "Coach, overnight · Paulo Travels", price: price(48, "total"), baggageNote: "One hold bag each", doorToDoorHours: 13.5,
      outbound: { from: "BOM", to: "GOI", stops: 0, via: [], departLocal: "2027-01-15T21:00", arriveLocal: "2027-01-16T09:30", durationHours: 12.5, airline: "Paulo Travels", mode: "coach", operator: "Paulo Travels · AC sleeper", fromStation: "Dadar East", toStation: "Panjim Kadamba Bus Stand", frequencyNote: "Several sleeper coaches every evening between 18:00 and 22:00.", overnight: true },
      inbound: { from: "GOI", to: "BOM", stops: 0, via: [], departLocal: "2027-01-20T19:30", arriveLocal: "2027-01-21T08:00", durationHours: 12.5, airline: "Paulo Travels", mode: "coach", operator: "Paulo Travels · AC sleeper", fromStation: "Panjim Kadamba Bus Stand", toStation: "Dadar East", frequencyNote: "Several sleeper coaches every evening.", overnight: true },
    },
    scores: { fit: 0.6, value: 0.95, logistics: 0.6, quality: 0.6, risk: 0.3, total: 0.7 }, sources: [src("Paulo Travels", "https://www.paulotravels.com")],
  },
  {
    id: "goa-flight", slotId: "flights", role: "wildcard", title: "Nonstop · IndiGo", status: "proposed", because: null,
    data: {
      kind: "flights", summary: "Nonstop · IndiGo", price: price(210, "total"), baggageNote: "15 kg checked bag included", doorToDoorHours: 5.5,
      outbound: { from: "BOM", to: "GOI", stops: 0, via: [], departLocal: "2027-01-16T07:10", arriveLocal: "2027-01-16T08:30", durationHours: 1.33, airline: "IndiGo", mode: "flight" },
      inbound: { from: "GOI", to: "BOM", stops: 0, via: [], departLocal: "2027-01-20T19:40", arriveLocal: "2027-01-20T21:00", durationHours: 1.33, airline: "IndiGo", mode: "flight" },
    },
    scores: { fit: 0.7, value: 0.5, logistics: 0.85, quality: 0.8, risk: 0.15, total: 0.72 }, sources: [src("Google Flights BOM–GOI", "https://www.google.com/travel/flights")],
  },
];

/** Mumbai to Goa: one options card with three different ways of getting there, and the map drawn for the pick. */
export function buildGoaFixture(): TripView {
  n = 0;
  const id = GOA_TRIP_ID;
  const prompt = "Mumbai to Goa for four nights in January, the two of us";
  const brief = {
    rawPrompt: prompt, destination: { query: "Goa", country: "IN", packId: null }, origin: { city: "Mumbai", airport: "BOM" }, nights: 4,
    dates: { start: "2027-01-16", end: "2027-01-20", hint: null }, travelers: { adults: 2, children: 0 }, budget: { level: "mid" as const, cap: null, currency: "USD", displayCurrency: "INR" }, passportCountry: "IN",
    assumptions: [{ field: "travelers", label: "Two of us", confidence: 1, source: "stated" as const }, { field: "origin", label: "From Mumbai", confidence: 1, source: "stated" as const }, { field: "budget", label: "Mid budget (assumed)", confidence: 0.5, source: "default" as const }],
  };
  const options: Record<string, OptionIn> = {};
  for (const o of GOA_OPTIONS) options[o.id] = o;
  const view: ViewIn = {
    trip: { id, title: "Goa · 4 nights", status: "planning", version: 0, amending: false, brief, shareToken: null, lastSeq: 30, createdAt: new Date(Date.now() - 80_000).toISOString() },
    slots: slots("Panjim", "Getting there", { brief: "decided", route: "decided", flights: "options_ready", "stay:panjim": "researching" }, { route: "route-goa" }),
    feed: [
      card(id, "g-user", { type: "user_message", text: prompt }),
      card(id, "g-hello", { type: "message", text: "Goa in January, the two of you. From Mumbai most people go overnight, by train or sleeper coach; I'm putting the flight beside them." }),
      card(id, "g-route", { type: "options", title: "Route shape", slotId: "route", optionIds: ["route-goa"], pickId: "route-goa", because: "Four nights in one place.", chosenId: "route-goa" }, "answered", "route"),
      card(id, "g-msg", { type: "message", text: "Ways to get there are in; my pick is the overnight train. You sleep through the journey and wake on the Konkan coast." }),
      card(id, "g-getting", { type: "options", title: "Getting there · Mumbai ⇄ Panjim", slotId: "flights", optionIds: ["goa-train", "goa-coach", "goa-flight"], pickId: "goa-train", because: "You sleep through the journey and wake on the Konkan coast: it costs a third of the flight and saves a hotel night each way.", refineChips: ["Cheaper", "Faster door to door", "Earlier arrival"] }, "shown", "flights"),
    ],
    options,
    crew: crew({ concierge: ["done", "Introduced the ways to get there"], director: ["working", "Pacing the next card"], flight_scout: ["done", "Compared the overnight train, the coach and the flight"], stay_scout: ["working", "Shortlisting stays in Fontainhas"] }),
    budget: { currency: "USD", cap: null, total: 0, lines: [], display: { currency: "INR", rate: 84.2, asOf: "2026-11-21T09:00:00.000Z" } },
    taste: taste({ beach: [0.8, 0.4] }),
    map: [
      { kind: "pin", id: "base:panjim", role: "base", label: "Panjim", ...P.panjim },
      { kind: "pin", id: "airport:GOI", role: "airport", label: "GOI", ...P.goi },
      { kind: "path", id: "flight:outbound", role: "flight", points: [P.bom, P.goi] },
    ],
    progress: { required: 7, decided: 2, estSecondsLeft: 170 }, mock: true,
  };
  return TripView.parse(view);
}
