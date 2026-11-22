import { describe, expect, it } from "vitest";
import { Brief } from "@trip/protocol";
import type { ChecklistItem, DayPlan, DiningPick, FlightData, RouteData, Slot, StayData, TripOption, TripView } from "@trip/protocol";
import { failures, hopMinutes, runChecks, statedMinute, type CheckInput } from "../src/checks";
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
  ({ id, type, title, start, end, activityId: type === "activity" ? id : null, ...(type === "activity" ? { description: "See the main rooms and the view of the lake from the upper terrace; allow an hour. Tip: go early, before the queues build.", ...(/walk/i.test(title) ? { waypoints: [{ name: "Wrigley Building", note: "Start at the river." }, { name: "Marina City", note: "The corn-cob towers." }] } : {}) } : {}), placeId: null, lat: at?.lat ?? null, lng: at?.lng ?? null, travelMinFromPrev: null, note: null, cost: null });
const art = { lat: 41.8796, lng: -87.6237 };
const days: DayPlan[] = [
  { index: 0, date: "2027-03-12", baseId: "loop", title: "Arrival", summary: "", items: [item("a", "arrival", "Arrive at ORD", "09:35", "10:35"), item("t", "transfer", "Transfer", "10:35", "11:25"), item("l0", "meal", "Lunch", "12:00", "13:00"), item("art", "activity", "Art Institute", "13:30", "16:00", art), item("d0", "meal", "Dinner", "18:30", "19:30")] },
  { index: 1, date: "2027-03-13", baseId: "loop", title: "Full day", summary: "", items: [item("arch", "activity", "Architecture walk", "09:30", "11:30", { lat: 41.888, lng: -87.624 }), item("l1", "meal", "Lunch", "12:00", "13:00"), item("sky", "activity", "Skydeck", "14:00", "15:15", { lat: 41.8789, lng: -87.6359 }), item("d1", "meal", "Dinner", "18:30", "19:30")] },
  { index: 2, date: "2027-03-14", baseId: "loop", title: "Departure", summary: "", items: [item("cc", "activity", "Cultural Center", "10:00", "11:00", { lat: 41.8838, lng: -87.6249 }), item("l2", "meal", "Lunch", "12:00", "13:00"), item("out", "transfer", "Check out and collect your bags", "14:30", "14:45"), item("ride", "transfer", "Transfer to ORD airport", "14:45", "15:30"), item("dep", "departure", "Depart from ORD", "15:30", "18:30")] },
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

  it("catch the errors that kept coming back across real trips, each as a major", () => {
    const day = (k: number): DayPlan => days[k]!;
    const withDay = (k: number, items: DayPlan["items"]): DayPlan[] => days.map((d) => (d.index === k ? { ...d, items } : d));
    // 1. The day of the flight home without check-out, a ride or a meal; and a ride that leaves too little time.
    const bare = withDay(2, [item("dep", "departure", "Depart from ORD", "15:15", "18:30")]);
    expect(runChecks(build({ days: bare, dining: dining.slice(0, 4) })).find((c) => c.id === "days.departure_day")).toMatchObject({ pass: false, severity: "major" });
    expect(runChecks(build({ days: bare, dining: dining.slice(0, 4) })).find((c) => c.id === "days.departure_day")?.evidence).toContain("no transfer to the airport");
    const lateRide = withDay(2, [item("l2", "meal", "Lunch", "12:00", "13:00"), item("out", "transfer", "Check out and collect your bags", "16:00", "16:15"), item("ride", "transfer", "Transfer to ORD airport", "16:15", "17:00"), item("dep", "departure", "Depart from ORD", "17:00", "18:30")]);
    expect(runChecks(build({ days: lateRide })).find((c) => c.id === "days.departure_day")?.evidence).toContain("90 min before");
    const runsUp = withDay(2, [item("l2", "meal", "Lunch", "13:40", "14:40"), item("out", "transfer", "Check out and collect your bags", "14:30", "14:45"), item("ride", "transfer", "Transfer to ORD airport", "14:45", "15:30"), item("dep", "departure", "Depart from ORD", "15:30", "18:30")]);
    expect(runChecks(build({ days: runsUp })).find((c) => c.id === "days.departure_day")?.evidence).toContain("runs up against the ride");

    // 2. A hop across town in five minutes; three long visits before two o'clock.
    const hop = withDay(1, [item("arch", "activity", "Architecture walk", "09:30", "11:30", { lat: 41.888, lng: -87.624 }), item("far", "activity", "Museum of Science and Industry", "11:35", "13:35", { lat: 41.7906, lng: -87.583 }), item("l1", "meal", "Lunch", "13:45", "14:45"), item("d1", "meal", "Dinner", "18:30", "19:30")]);
    expect(failed(build({ days: hop }))).toContain("days.travel_between");
    const three = withDay(1, [item("a1", "activity", "Museum A", "08:00", "10:00", art), item("a2", "activity", "Museum B", "10:05", "12:05", art), item("a3", "activity", "Museum C", "12:10", "14:10", art), item("l1", "meal", "Lunch", "14:15", "15:15"), item("d1", "meal", "Dinner", "18:30", "19:30")]);
    expect(failed(build({ days: three }))).toContain("days.major_sights_morning");
    // A ride that is a line of its own is the travel: the stop after it is not a missed hop.
    const rode = withDay(1, [item("arch", "activity", "Architecture walk", "09:30", "11:30", { lat: 41.888, lng: -87.624 }), item("r", "transfer", "Ride to Museum of Science and Industry", "11:30", "12:05"), item("far", "activity", "Museum of Science and Industry", "12:05", "13:35", { lat: 41.7906, lng: -87.583 }), item("l1", "meal", "Lunch", "13:45", "14:45"), item("d1", "meal", "Dinner", "18:30", "19:30")]);
    expect(failed(build({ days: rode }))).not.toContain("days.travel_between");

    // 3. A full day of two "free" blocks and no stops.
    const blank = withDay(1, [item("f1", "free", "Free morning", "09:30", "12:00"), item("l1", "meal", "Lunch", "12:00", "13:00"), item("f2", "free", "Free afternoon", "13:30", "18:00"), item("d1", "meal", "Dinner", "18:30", "19:30")]);
    expect(failed(build({ days: blank }))).toEqual(expect.arrayContaining(["days.full_days_have_stops", "days.one_free_block"]));

    // 5. "Make day 2 lighter" answered with the same two stops.
    const asked = build();
    asked.startedAt = AT;
    asked.steps = [{ atMs: 100_000, kind: "refine", detail: 'days (Critic fix): "Make day 2 lighter"' }];
    asked.view.feed = [{ id: "c1", tripId: "t", slotId: "days", state: "answered", payload: { type: "day_plan", title: "Your 3 days", slotId: "days", optionId: "days", days, findings: [], accepted: true }, score: {}, shownAt: new Date(Date.parse(AT) + 90_000).toISOString(), createdAt: AT }] as never;
    expect(failed(asked)).toContain("days.lighter_honoured");
    const honoured = build({ days: withDay(1, day(1).items.filter((i) => i.id !== "sky")) });
    honoured.startedAt = asked.startedAt;
    honoured.steps = asked.steps;
    honoured.view.feed = asked.view.feed;
    expect(failed(honoured)).not.toContain("days.lighter_honoured");

    // 6. A fee for a party shown as a bare total; a ride folded into a ticket.
    const folded = withDay(1, day(1).items.map((i) => (i.id === "sky" ? { ...i, note: "About $24 of the price is the car there and back." } : i)));
    expect(failed(build({ days: folded }))).toContain("prices.rides_and_party");
  });

  it("catch the round-five classes: the wrong airport, a late ride, an 'all in' total with unpriced tickets, a lock over budget", () => {
    const withDay = (k: number, items: DayPlan["items"]): DayPlan[] => days.map((d) => (d.index === k ? { ...d, items } : d));
    // The flight home leaves from Midway; the plan drives to O'Hare.
    const mdw = { ...flights, inbound: { ...flights.inbound, from: "MDW" } };
    const wrong = runChecks(build({ flights: mdw })).find((x) => x.id === "flights.airports_match_plan");
    expect(wrong).toMatchObject({ pass: false, severity: "blocker" });
    expect(wrong?.evidence).toContain("leaves from MDW");
    const remark = { ...flights, inbound: { ...flights.inbound, airline: "American (from MDW, not ORD)" } };
    expect(runChecks(build({ flights: remark })).find((x) => x.id === "flights.airline_is_a_name")).toMatchObject({ pass: false, severity: "blocker" });
    expect(runChecks(build()).find((x) => x.id === "flights.airline_is_a_name")?.pass).toBe(true);

    // Lunch out at the far stop, then the ride to that stop.
    const far = { lat: 41.7906, lng: -87.583 };
    const late = withDay(1, [item("l1", "meal", "Lunch", "12:00", "13:00", { lat: far.lat + 0.001, lng: far.lng }), item("r", "transfer", "Ride to Museum of Science and Industry", "13:15", "13:50"), item("msi", "activity", "Museum of Science and Industry", "13:50", "15:50", far), item("d1", "meal", "Dinner", "18:30", "19:30")]);
    expect(failed(build({ days: late }))).toContain("days.ride_before_place");
    const first = withDay(1, [item("r", "transfer", "Ride to Museum of Science and Industry", "11:20", "11:55"), item("l1", "meal", "Lunch", "12:00", "13:00", { lat: far.lat + 0.001, lng: far.lng }), item("msi", "activity", "Museum of Science and Industry", "13:10", "15:10", far), item("d1", "meal", "Dinner", "18:30", "19:30")]);
    expect(failed(build({ days: first }))).not.toContain("days.ride_before_place");

    // Five tickets without a price and a message that says "all in".
    const open = withDay(1, days[1]!.items.map((i) => (i.id === "sky" ? { ...i, cost: null, note: "Ticket price not confirmed." } : i)));
    const said = build({ days: open });
    said.view.feed = [{ id: "m", tripId: "t", slotId: null, state: "shown", payload: { type: "message", text: "Locked as v1: $774 all in." }, score: {}, shownAt: AT, createdAt: AT }] as never;
    expect(failed(said)).toContain("budget.partial_total_labelled");
    const honest = build({ days: open });
    honest.view.budget.unpricedCount = 1;
    expect(failed(honest)).not.toContain("budget.partial_total_labelled");

    // Locked 30% over the budget without the traveler being asked.
    const over = build();
    over.view.budget.cap = 600;
    expect(failed(over)).toContain("budget.over_cap_was_asked");
    over.view.feed = [{ id: "g", tripId: "t", slotId: "review", state: "answered", payload: { type: "gate", gate: "lock", title: "This plan is $215 over your $600 budget", detail: "", pendingAction: { type: "lock" }, confirmLabel: "Lock anyway", cancelLabel: "Show me savings", accepted: true }, score: {}, shownAt: AT, createdAt: AT }] as never;
    expect(failed(over)).not.toContain("budget.over_cap_was_asked");

    // A $140 dinner for one on a budget trip; a bare "Dinner" is a major, one marked as the traveler's pick is a known gap.
    const dear = build({ dining: dining.map((p, k) => (k === 1 ? { ...p, estCost: 140 } : p)) });
    dear.view.trip.brief.budget.level = "low";
    expect(failed(dear)).toContain("dining.estimates_sane");
    const marked = withDay(1, days[1]!.items.map((i) => (i.id === "d1" ? { ...i, title: "Dinner near Skydeck: your pick" } : i)));
    const gap = runChecks(build({ days: marked, dining: dining.filter((p) => !(p.dayIndex === 1 && p.meal === "dinner")) }));
    expect(gap.find((x) => x.id === "dining.open_meals_said")).toMatchObject({ pass: false, severity: "minor" });
    expect(gap.find((x) => x.id === "dining.covers_every_meal")?.pass).toBe(true);
  });

  it("catch a plan of blank stops, tableless meals and words that contradict the clock", () => {
    const blank = days.map((d) => ({ ...d, items: d.items.map((i) => ({ ...i, description: null })) }));
    expect(failed(build({ days: blank }))).toContain("days.stops_say_what_you_do");
    // Two of five lunches and dinners left as "your pick": 40%, over the 10% allowed.
    const open = days.map((d) => ({ ...d, items: d.items.map((i) => (i.type === "meal" && d.index === 1 ? { ...i, title: `${i.title} near Skydeck: your pick` } : i)) }));
    const res = runChecks(build({ days: open, dining: dining.filter((p) => p.dayIndex !== 1) })).find((x) => x.id === "dining.placeless_meal_ratio");
    expect(res).toMatchObject({ pass: false, severity: "major" });
    expect(res?.evidence).toContain("2 of 5");
    expect(runChecks(build()).find((x) => x.id === "dining.placeless_meal_ratio")?.pass).toBe(true);
    const lie = days.map((d) => (d.index === 1 ? { ...d, summary: "Skydeck at 14:00, dinner at 19:40." } : d));
    expect(failed(build({ days: lie }))).toContain("days.summary_matches_times");
    // An accepted find that is nowhere on the plan.
    const lost = build();
    lost.view.feed = [{ id: "f", tripId: "t", slotId: null, state: "answered", payload: { type: "discovery", discoveryId: "d-sunrise", title: "Sunrise walk on the lakefront", detail: "", addLabel: "Add", accepted: true }, score: {}, shownAt: AT, createdAt: AT }] as never;
    expect(failed(lost)).toContain("discovery.accepted_on_plan");
  });

  it("catch a bare walk, a description that says nothing, a signature dish nobody eats and a change request that was neither done nor explained", () => {
    // A generic walk with no named waypoints, and a long open-ended stop with none.
    const bare = days.map((d) => ({ ...d, items: d.items.map((i) => (/walk/i.test(i.title) ? { ...i, waypoints: undefined } : i)) }));
    expect(failed(build({ days: bare }))).toContain("days.no_generic_unwaypointed");
    const longPark = days.map((d) => (d.index === 1 ? { ...d, items: d.items.map((i) => (/walk/i.test(i.title) ? { ...i, title: "Lincoln Park", start: "08:00", end: "11:30", waypoints: undefined } : i)) } : d));
    expect(failed(build({ days: longPark }))).toContain("days.long_stops_have_waypoints");
    expect(runChecks(build()).find((x) => x.id === "days.no_generic_unwaypointed")?.pass).toBe(true);

    // Descriptions that are the name again or empty praise.
    const thin = days.map((d) => ({ ...d, items: d.items.map((i) => (i.type === "activity" ? { ...i, description: `${i.title} is a popular attraction and a must-see.` } : i)) }));
    const q = runChecks(build({ days: thin })).find((x) => x.id === "days.description_quality");
    expect(q).toMatchObject({ pass: false, severity: "major" });
    expect(runChecks(build()).find((x) => x.id === "days.description_quality")?.pass).toBe(true);

    // Signature dishes: proposed and eaten passes; proposed and on no table fails; never proposed is a minor.
    const withSig = (sigs: { dish: string; placeId: string | null; note: string }[]): CheckInput => {
      const input = build();
      const o = input.view.options.dining!;
      if (o.data.kind === "dining") o.data = { ...o.data, picks: o.data.picks.map((p, k) => (k === 0 ? { ...p, dish: "Deep-dish pizza" } : p)), signatureDishes: sigs };
      return input;
    };
    expect(runChecks(withSig([{ dish: "Deep-dish pizza", placeId: "p-0-lunch", note: "" }, { dish: "Italian beef", placeId: "p-1-lunch", note: "" }])).find((x) => x.id === "dining.signature_dishes")?.pass).toBe(true);
    expect(runChecks(withSig([{ dish: "Italian beef", placeId: null, note: "" }, { dish: "Chicago hot dog", placeId: null, note: "" }])).find((x) => x.id === "dining.signature_dishes")).toMatchObject({ pass: false, severity: "major" });
    expect(runChecks(build()).find((x) => x.id === "dining.signature_dishes")).toMatchObject({ pass: false, severity: "minor" });

    // "No early mornings": the plan still starts at 08:00 on the full day and nobody said why.
    const early = days.map((d) => (d.index === 1 ? { ...d, items: d.items.map((i) => (/walk/i.test(i.title) ? { ...i, start: "08:00", end: "10:00" } : i)) } : d));
    const asked = build({ days: early });
    const card = (id: string, payload: unknown, at: string): unknown => ({ id, tripId: "t", slotId: "days", state: "answered", payload, score: {}, shownAt: at, createdAt: at });
    asked.view.feed = [card("dp", { type: "day_plan", title: null, slotId: "days", optionId: "days", days: early, findings: [], accepted: true }, "2026-11-21T06:01:00.000Z")] as never;
    asked.startedAt = AT;
    asked.steps = [{ atMs: 90_000, kind: "refine", detail: 'days: "No early mornings please"' }];
    expect(failed(asked)).toContain("days.refine_ops_honoured");
    // A line in passing while the plan is shown as updated is not enough any more (the Chicago trial was told
    // "I could not do all of that" and handed a plan with Willis Tower still on day 2).
    const fed = asked.view.feed;
    asked.view.feed = [...fed, card("m", { type: "message", text: "I could not do all of that: day 2 still starts at 08:00 with Architecture walk (it only happens at that hour, or you put it there yourself)." }, "2026-11-21T06:02:00.000Z")] as never;
    expect(failed(asked)).toContain("days.refine_ops_honoured");
    // Put to the traveler as its own note and answered by them: that is honest, and passes.
    asked.view.feed = [...fed, card("n", { type: "notice", severity: "warning", title: "One change you asked for was not made", detail: "day 2 still starts at 08:00 with Architecture walk.", choices: [{ value: "keep", label: "Keep the plan as it is" }], choice: "keep", sources: [] }, "2026-11-21T06:02:00.000Z")] as never;
    expect(failed(asked)).not.toContain("days.refine_ops_honoured");
    // Shown and not answered: the request is still open.
    asked.view.feed = [...fed, card("n", { type: "notice", severity: "warning", title: "One change you asked for was not made", detail: "day 2 still starts at 08:00 with Architecture walk.", choices: [{ value: "keep", label: "Keep the plan as it is" }], choice: null, sources: [] }, "2026-11-21T06:02:00.000Z")] as never;
    expect(failed(asked)).toContain("days.refine_ops_honoured");
    // And a plan that does start later passes without a word.
    const later = build();
    later.view.feed = [card("dp", { type: "day_plan", title: null, slotId: "days", optionId: "days", days: early, findings: [], accepted: true }, "2026-11-21T06:01:00.000Z")] as never;
    later.startedAt = AT;
    later.steps = asked.steps;
    const walk = days[1]!.items.find((i) => /walk/i.test(i.title))!;
    expect(walk.start >= "09:30").toBe(true);
    expect(runChecks(later).find((x) => x.id === "days.refine_ops_honoured")?.evidence).toMatch(/still starts at 09:30|carried out or explained/);
  });

  it("read the hour a find names, and time a hop the way people move", () => {
    expect(statedMinute("Add the 2:30 pm show on Saturday, April 10 to your Kyoto day?")).toBe(14 * 60 + 30);
    expect(statedMinute("The market runs from 6 pm to 11 pm.")).toBeNull();
    expect(hopMinutes(0.6)).toBe(7);
    expect(hopMinutes(4)).toBe(21);
    expect(hopMinutes(20)).toBe(44);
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
