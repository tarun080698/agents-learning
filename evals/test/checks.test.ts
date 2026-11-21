import { describe, expect, it } from "vitest";
import { Brief } from "@trip/protocol";
import type { ChecklistItem, DayPlan, DiningPick, FlightData, RouteData, Slot, StayData, TripOption, TripView } from "@trip/protocol";
import { failures, runChecks, type CheckInput } from "../src/checks";
import { personaById } from "../src/personas";

/** The checks are the trial's yardstick, so they are tested on a small hand-built Chicago weekend: sound, then broken. */

const AT = "2026-11-21T06:00:00.000Z";
const src = [{ url: "https://www.choosechicago.com/", title: "Choose Chicago", retrievedAt: AT }];
const persona = personaById("chicago")!;

const route: RouteData = {
  kind: "route", name: "Downtown", bases: [{ id: "loop", name: "Chicago Loop", nights: 2, lat: 41.8819, lng: -87.6278, why: "Walkable" }], entryAirport: "ORD", exitAirport: "ORD",
  seasonNote: "Cold in March", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {},
};
const leg = (from: string, to: string, departLocal: string, arriveLocal: string, durationHours: number): FlightData["outbound"] => ({ from, to, stops: 0, via: [], departLocal, arriveLocal, durationHours, airline: "American" });
const flights: FlightData = {
  kind: "flights", summary: "Nonstop · American", outbound: leg("JFK", "ORD", "2027-03-12T08:00", "2027-03-12T09:35", 2.6), inbound: leg("ORD", "JFK", "2027-03-14T18:30", "2027-03-14T21:45", 2.3),
  price: { amount: 280, currency: "USD", basis: "total", freshness: "estimate", checkedAt: AT }, baggageNote: null,
};
const stay: StayData = {
  kind: "stay", baseId: "loop", placeId: "ChIJ-stay", name: "Loop Hotel", area: "The Loop", lat: 41.8825, lng: -87.629, rating: 4.4, reviewCount: 2100,
  price: { amount: 210, currency: "USD", basis: "per_night", freshness: "estimate", checkedAt: AT }, walkMinToCenter: 4, facts: [], photos: ["/api/photo?ref=x"], traitTags: {}, bookingUrl: "https://loophotel.example/",
};
const item = (id: string, type: DayPlan["items"][number]["type"], title: string, start: string, end: string, at: { lat: number; lng: number } | null = null): DayPlan["items"][number] =>
  ({ id, type, title, start, end, activityId: type === "activity" ? id : null, placeId: null, lat: at?.lat ?? null, lng: at?.lng ?? null, travelMinFromPrev: null, note: null, cost: null });
const art = { lat: 41.8796, lng: -87.6237 };
const days: DayPlan[] = [
  { index: 0, date: "2027-03-12", baseId: "loop", title: "Arrival", summary: "", items: [item("a", "arrival", "Arrive at ORD", "09:35", "10:35"), item("t", "transfer", "Transfer", "10:35", "11:25"), item("l0", "meal", "Lunch", "12:00", "13:00"), item("art", "activity", "Art Institute", "13:30", "16:00", art), item("d0", "meal", "Dinner", "18:30", "19:30")] },
  { index: 1, date: "2027-03-13", baseId: "loop", title: "Full day", summary: "", items: [item("arch", "activity", "Architecture walk", "09:30", "11:30", { lat: 41.888, lng: -87.624 }), item("l1", "meal", "Lunch", "12:00", "13:00"), item("sky", "activity", "Skydeck", "14:00", "15:15", { lat: 41.8789, lng: -87.6359 }), item("d1", "meal", "Dinner", "18:30", "19:30")] },
  { index: 2, date: "2027-03-14", baseId: "loop", title: "Departure", summary: "", items: [item("cc", "activity", "Cultural Center", "10:00", "11:00", { lat: 41.8838, lng: -87.6249 }), item("l2", "meal", "Lunch", "12:00", "13:00"), item("dep", "departure", "Depart from ORD", "15:15", "18:30")] },
];
const pick = (dayIndex: number, meal: DiningPick["meal"], name: string): DiningPick => ({ id: `dining-d${dayIndex + 1}-${meal}`, dayIndex, meal, name, placeId: `p-${dayIndex}-${meal}`, lat: 41.88, lng: -87.63, dish: null, why: "", priceLevel: "$$", estCost: 35, needsBooking: false, rating: 4.5, photos: [], sources: src });
const dining = [pick(0, "lunch", "Lou Mitchell's"), pick(0, "dinner", "The Berghoff"), pick(1, "lunch", "Revival Food Hall"), pick(1, "dinner", "Girl & the Goat"), pick(2, "lunch", "Pizano's")];
const checklist: ChecklistItem[] = [
  { id: "id", category: "entry", title: "REAL ID for the flight", detail: "Bring a REAL ID-compliant licence.", deadline: null, cost: null, choices: ["done"], choice: "done", sources: [{ url: "https://www.tsa.gov/real-id", title: "TSA", retrievedAt: AT }] },
  { id: "transport", category: "transport", title: "Blue Line from O'Hare, about 45 min", detail: "$5 fare.", deadline: null, cost: null, choices: [], choice: null, sources: src },
];

function build(patch: { flights?: FlightData; dining?: DiningPick[]; checklist?: ChecklistItem[]; days?: DayPlan[] } = {}): CheckInput {
  const opt = (id: string, slotId: string, data: TripOption["data"]): TripOption => ({ id, slotId, role: "best_fit", title: id, because: null, data, scores: null, sources: src, status: "chosen", rejection: null });
  const options: Record<string, TripOption> = {
    route: opt("route", "route", route), flights: opt("flights", "flights", patch.flights ?? flights), stay: opt("stay", "stay:loop", stay),
    days: opt("days", "days", { kind: "days", days: patch.days ?? days, unusedActivityIds: [] }), dining: opt("dining", "dining", { kind: "dining", picks: patch.dining ?? dining }),
    logistics: opt("logistics", "logistics", { kind: "logistics", items: patch.checklist ?? checklist }),
  };
  const slot = (slotId: string, kind: Slot["kind"], optionId: string | null): Slot => ({ slotId, kind, label: slotId, required: kind !== "dining", dependsOn: [], status: "locked", inputsHash: "h", speculative: false, decision: { optionId, by: "user", reason: null, external: null, at: AT } });
  const f = patch.flights ?? flights;
  const lines = [{ slotId: "flights", label: "Flights", amount: f.price.amount, freshness: "estimate" as const }, { slotId: "stay:loop", label: "Stay", amount: 420, freshness: "estimate" as const }, { slotId: "dining", label: "Dining", amount: 175, freshness: "estimate" as const }];
  const view: TripView = {
    trip: { id: "t", title: "Downtown Chicago · Mar 12–14", status: "ready", version: 1, amending: false, brief: Brief.parse({ rawPrompt: persona.prompt, destination: { query: "Chicago", country: "United States" }, origin: { city: "New York", airport: "JFK" }, dates: { start: "2027-03-12", end: "2027-03-14" }, nights: 2, budget: { level: "mid", cap: 1200 } }), shareToken: "tok", lastSeq: 1, createdAt: AT },
    slots: [slot("brief", "brief", null), slot("route", "route", "route"), slot("flights", "flights", "flights"), slot("stay:loop", "stay", "stay"), slot("days", "days", "days"), slot("dining", "dining", "dining"), slot("logistics", "logistics", "logistics"), slot("review", "review", null)],
    feed: [], options, crew: [], budget: { currency: "USD", cap: 1200, total: lines.reduce((s, l) => s + l.amount, 0), lines }, taste: { traits: {} as TripView["taste"]["traits"], evidence: [] }, map: [],
    progress: { required: 7, decided: 7, estSecondsLeft: 0 }, mock: false,
  };
  return { persona, view, dossier: null, shared: null, activities: [], shareStatus: null, failedTasks: [] };
}

const failed = (input: CheckInput): string[] => failures(runChecks(input)).map((c) => c.id).filter((id) => !id.startsWith("dossier") && id !== "share.token");

describe("trial checks", () => {
  it("pass a sound weekend", () => {
    expect(failed(build())).toEqual([]);
  });

  it("catch a flight without times, on the wrong day, or priced out of band", () => {
    const noTimes = { ...flights, outbound: { ...flights.outbound, departLocal: null, arriveLocal: null } };
    expect(failed(build({ flights: noTimes }))).toEqual(expect.arrayContaining(["flights.times_present"]));
    const lateBy1 = { ...flights, outbound: leg("JFK", "ORD", "2027-03-13T08:00", "2027-03-13T09:35", 2.6) };
    expect(failed(build({ flights: lateBy1 }))).toEqual(expect.arrayContaining(["flights.outbound_dates"]));
    const cheap = { ...flights, price: { ...flights.price, amount: 45 } };
    expect(failed(build({ flights: cheap }))).toContain("flights.fare_band");
  });

  it("catch a plan that ends too close to the flight home, a meal with no place, and something before landing", () => {
    const tight = days.map((d) => (d.index === 2 ? { ...d, items: [item("cc", "activity", "Cultural Center", "15:30", "17:00", { lat: 41.8838, lng: -87.6249 }), item("dep", "departure", "Depart from ORD", "17:05", "18:30")] } : d));
    expect(failed(build({ days: tight, dining: dining.filter((p) => p.dayIndex !== 2) }))).toEqual(expect.arrayContaining(["flights.return_buffer", "days.nothing_after_departure"]));
    expect(failed(build({ dining: dining.slice(0, 3) }))).toContain("dining.covers_every_meal");
    const early = days.map((d) => (d.index === 0 ? { ...d, items: [item("art", "activity", "Art Institute", "09:00", "11:00", art), ...d.items.filter((x) => x.id !== "art")] } : d));
    expect(failed(build({ days: early }))).toContain("days.nothing_before_landing");
  });

  it("catch international advice on a domestic trip, but not a sentence that says none is needed", () => {
    const visa: ChecklistItem = { id: "entry", category: "entry", title: "Entry rules · check before booking", detail: "Entry requirements for United States could not be confirmed.", deadline: "2027-02-19", cost: null, choices: ["remind", "done"], choice: null, sources: src };
    expect(failed(build({ checklist: [visa, ...checklist] }))).toContain("logistics.domestic");
    const fine: ChecklistItem = { id: "money", category: "money", title: "Cards work everywhere", detail: "No currency exchange or roaming to think about on a domestic trip.", deadline: null, cost: null, choices: [], choice: null, sources: src };
    expect(failed(build({ checklist: [...checklist, fine] }))).not.toContain("logistics.domestic");
  });
});
