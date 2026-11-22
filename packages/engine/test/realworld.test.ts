import { describe, expect, it } from "vitest";
import { Brief, RouteData } from "@trip/protocol";
import { Activity } from "@trip/protocol";
import type { DayPlan, DiningPick, FlightData, StayData } from "@trip/protocol";
import { solveArgs } from "../src/algos/fixtures";
import { mergeDining } from "../src/algos/meals";
import { solveDays } from "../src/algos/solver";
import { buildPacking } from "../src/algos/dossier";
import { countryName, headForRoute, normalizeBrief } from "../src/brief";
import { sameThing, sharesWord, stayBand } from "../src/context";
import { defaultStartForMonth, monthChips, monthFromHint } from "../src/dates";
import { describeDay, requestedHints, statedStart, summaryHolds, titleDay, unmet, withGroupCosts, withRequested } from "../src/days";
import { truthful } from "../src/faults";
import { LATEST_MEAL_START, labelOpenMeals, reachablePicks, rideFirst, settleDay } from "../src/algos/meals";
import { intercity, minVisit } from "../src/algos/solver";
import { rangeChips } from "../src/dates";
import { faultsOf, totalText } from "../src/faults";
import { longExitNote } from "../src/results";
import { checkFlight, type FlightCheckContext } from "../src/flights";
import { honestRoles } from "../src/ranking";

/** Rules that came out of the real-world trial runs: each one is a defect a traveler actually saw. */

const AT = "2026-11-21T06:00:00.000Z";
type Leg = FlightData["outbound"];
const leg = (l: Partial<Leg> & { from: string; to: string }): Leg => ({ stops: (l.via ?? []).length, via: [], departLocal: null, arriveLocal: null, durationHours: null, airline: "American", ...l });
const flight = (out: Leg, back: Leg, price = 320, summary = "Nonstop · American"): FlightData => ({ kind: "flights", summary, outbound: out, inbound: back, price: { amount: price, currency: "USD", basis: "total", freshness: "estimate", checkedAt: AT }, baggageNote: null });
const chicago = (patch: Partial<FlightCheckContext> = {}): FlightCheckContext => ({ originAirport: "JFK", originCity: "New York", entryAirport: "ORD", exitAirport: "ORD", travelers: 1, tripStart: "2027-03-12", tripEnd: "2027-03-14", requireTimes: true, ...patch });
const out = leg({ from: "JFK", to: "ORD", departLocal: "2027-03-12T08:00", arriveLocal: "2027-03-12T09:35", durationHours: 2.6 });
const back = leg({ from: "ORD", to: "JFK", departLocal: "2027-03-14T17:30", arriveLocal: "2027-03-14T20:50", durationHours: 2.3 });
const why = (f: FlightData, c: FlightCheckContext = chicago()): string => checkFlight(f, c).reasons.join(" | ");

describe("flight dates and concreteness", () => {
  it("accepts a flight that lands on the first day and leaves on the last", () => {
    expect(checkFlight(flight(out, back), chicago())).toEqual({ ok: true, reasons: [] });
  });

  it("rejects a flight with no times, no duration or no named airline when research is real", () => {
    expect(why(flight(leg({ from: "JFK", to: "ORD", durationHours: 2.6 }), back))).toContain("No time given for the outbound departure, outbound arrival");
    expect(why(flight({ ...out, durationHours: null }, back))).toContain("Outbound has no duration");
    expect(why(flight({ ...out, airline: "Varies" }, back))).toContain('names no airline ("Varies")');
    expect(why(flight({ ...out, airline: null }, back))).toContain("names no airline");
    // Demo data (requireTimes off) may omit a schedule.
    expect(checkFlight(flight(leg({ from: "JFK", to: "ORD", durationHours: 2.6 }), leg({ from: "ORD", to: "JFK", durationHours: 2.3 })), chicago({ requireTimes: false })).ok).toBe(true);
  });

  it("rejects a landing after the first day or before it, and a return on the wrong day", () => {
    expect(why(flight({ ...out, departLocal: "2027-03-13T08:00", arriveLocal: "2027-03-13T09:35" }, back))).toContain("lands on 2027-03-13, after the trip's first day (2027-03-12)");
    expect(why(flight({ ...out, departLocal: "2027-03-11T08:00", arriveLocal: "2027-03-11T09:35" }, back))).toContain("before the trip's first day");
    expect(why(flight(out, { ...back, departLocal: "2027-03-15T17:30", arriveLocal: "2027-03-15T20:50" }))).toContain("Return departs on 2027-03-15, after the trip's last day (2027-03-14)");
    expect(why(flight(out, { ...back, departLocal: "2027-03-13T17:30", arriveLocal: "2027-03-13T20:50" }))).toContain("before the trip's last day");
  });

  it("allows the long-haul shape: leave home the day before, land on the first day; leave just after midnight on the last night", () => {
    const vn = chicago({ entryAirport: "DAD", exitAirport: "DAD", tripStart: "2027-02-22", tripEnd: "2027-02-26" });
    const outbound = leg({ from: "JFK", to: "DAD", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-21T00:50", arriveLocal: "2027-02-22T10:40", durationHours: 21.8 });
    const home = leg({ from: "DAD", to: "JFK", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-27T00:30", arriveLocal: "2027-02-27T10:10", durationHours: 21.7 });
    expect(checkFlight(flight(outbound, home, 1120, "1 stop via ICN · Korean Air"), vn)).toEqual({ ok: true, reasons: [] });
    // Landing just after midnight still counts as the first night.
    expect(checkFlight(flight({ ...outbound, departLocal: "2027-02-21T15:00", arriveLocal: "2027-02-23T00:50" }, home, 1120, "1 stop via ICN · Korean Air"), vn).ok).toBe(true);
    expect(why(flight({ ...outbound, departLocal: "2027-02-22T00:50", arriveLocal: "2027-02-23T10:40" }, home, 1120, "1 stop via ICN · Korean Air"), vn)).toContain("leave a day earlier");
  });

  it("rejects an itinerary whose own description contradicts it, and an impossible nonstop", () => {
    expect(why(flight(out, back, 320, "Cheapest: 1+ stop, mixed airlines, no direct flights"))).toContain("listed as nonstop but its description says otherwise");
    expect(why(flight({ ...out, stops: 1, via: [] }, back))).toContain("says 1 stops but lists 0 connection airports");
    const far = chicago({ originAirport: "JFK", entryAirport: "PER", exitAirport: "PER" });
    const o = leg({ from: "JFK", to: "PER", departLocal: "2027-03-10T20:00", arriveLocal: "2027-03-12T06:00", durationHours: 22 });
    const b = leg({ from: "PER", to: "JFK", departLocal: "2027-03-14T22:00", arriveLocal: "2027-03-15T08:00", durationHours: 22 });
    expect(why(flight(o, b, 2400), far)).toContain("no nonstop flies that far");
  });
});

describe("option roles mean what they say", () => {
  const cand = (id: string, f: FlightData) => ({ id, data: f });
  const scores = { fit: 0.8, value: 0.5, logistics: 0.8, quality: 0.8, risk: 0.1, total: 0.8 };

  it("best value must be strictly cheaper than the best fit, otherwise the role moves or is dropped", () => {
    const fit = cand("fit", flight(out, back, 240));
    const dear = cand("dear", flight({ ...out, departLocal: "2027-03-12T13:00", arriveLocal: "2027-03-12T14:35" }, back, 310));
    const cheap = cand("cheap", flight({ ...out, airline: "Spirit", departLocal: "2027-03-12T06:10", arriveLocal: "2027-03-12T07:45" }, { ...back, airline: "Spirit" }, 150));
    const ranked = honestRoles([{ id: "fit", scores, role: "best_fit" }, { id: "dear", scores, role: "best_value" }, { id: "cheap", scores: { ...scores, value: 0.9 }, role: null }], [fit, dear, cheap]);
    expect(ranked.find((r) => r.id === "dear")?.role).toBeNull();
    expect(ranked.find((r) => r.id === "cheap")?.role).toBe("best_value");
    const none = honestRoles([{ id: "fit", scores, role: "best_fit" }, { id: "dear", scores, role: "best_value" }], [fit, dear]);
    expect(none.map((r) => r.role)).toEqual(["best_fit", null]);
  });

  it("a wildcard that is a near-copy of the best fit is not a wildcard", () => {
    const fit = cand("fit", flight(out, back, 240));
    const copy = cand("copy", flight({ ...out, departLocal: "2027-03-12T08:30", arriveLocal: "2027-03-12T10:05" }, back, 245));
    const ranked = honestRoles([{ id: "fit", scores, role: "best_fit" }, { id: "copy", scores, role: "wildcard" }], [fit, copy]);
    expect(ranked.find((r) => r.id === "copy")?.role).toBeNull();
  });
});

describe("dates the traveler hinted at", () => {
  it("reads the month from a hint and leads the chips with it", () => {
    expect(monthFromHint("March", "2026-11-21")).toBe("2027-03");
    expect(monthFromHint("late February", "2026-11-21")).toBe("2027-02");
    expect(monthFromHint("December 2026", "2026-11-21")).toBe("2026-12");
    expect(monthFromHint("next month", "2026-11-21")).toBe("2026-12");
    expect(monthFromHint("sometime", "2026-11-21")).toBeNull();
    expect(monthChips("2026-11-21", 6, "March").map((c) => c.value)).toEqual(["2027-03", "2027-04", "2027-05", "2027-06", "2027-07", "2027-08"]);
    expect(monthChips("2026-11-21", 6).map((c) => c.value)[0]).toBe("2026-12");
  });

  it("a weekend defaults to Friday to Sunday, a long weekend starts on a Friday too, longer trips on a Monday", () => {
    const friday = defaultStartForMonth("2027-03", "2026-11-21", 2);
    expect(friday).toBe("2027-03-05");
    expect(new Date(`${friday}T00:00:00Z`).getUTCDay()).toBe(5);
    expect(new Date(`${defaultStartForMonth("2027-03", "2026-11-21", 3)}T00:00:00Z`).getUTCDay()).toBe(5);
    expect(new Date(`${defaultStartForMonth("2027-02", "2026-11-21", 4)}T00:00:00Z`).getUTCDay()).toBe(1);
    // "late March" starts in the last third of the month.
    expect(defaultStartForMonth("2027-03", "2026-11-21", 2, "late March") >= "2027-03-20").toBe(true);
    // A month that is nearly here still yields a start inside it.
    expect(defaultStartForMonth("2026-12", "2026-11-21", 3).slice(0, 7)).toBe("2026-12");
  });
});

describe("brief defaults", () => {
  it("assumes the passport of the country the traveler flies from, as a visible assumption, until they say otherwise", () => {
    const b = normalizeBrief(Brief.parse({ origin: { city: "Sydney", airport: "SYD" }, destination: { query: "Bali" } }));
    expect(b.passportCountry).toBe("Australia");
    expect(b.assumptions.find((a) => a.field === "passportCountry")).toMatchObject({ label: "Australia passport", source: "default" });
    const stated = normalizeBrief(Brief.parse({ origin: { city: "Sydney", airport: "SYD" }, passportCountry: "Ireland" }));
    expect(stated.passportCountry).toBe("Ireland");
    expect(stated.assumptions.some((a) => a.field === "passportCountry")).toBe(false);
    expect(countryName("IN")).toBe("India");
  });

  it("sets the nightly band by destination cost level and party, not one band for the whole world", () => {
    const route = (entry: string): RouteData => RouteData.parse({ kind: "route", name: "x", bases: [{ id: "a", name: "A", nights: 2, lat: 0, lng: 0, why: "" }], entryAirport: entry, exitAirport: entry, seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const mid = Brief.parse({ budget: { level: "mid" }, travelers: { adults: 1, children: 0 } });
    expect(stayBand(mid, route("ORD")).max).toBeGreaterThan(stayBand(mid, route("DAD")).max * 2);
    expect(stayBand(mid, route("LIS")).max).toBeGreaterThan(stayBand(mid, route("DAD")).max);
    const family = Brief.parse({ budget: { level: "mid" }, travelers: { adults: 2, children: 2 } });
    expect(stayBand(family, route("DPS")).max).toBeGreaterThan(stayBand(mid, route("DPS")).max);
  });
});

describe("one plan, said once", () => {
  const day: DayPlan = {
    index: 1, date: "2027-02-23", baseId: "hoi-an", title: "Day 2", summary: "",
    items: [
      { id: "d1-old-town", type: "activity", title: "Hoi An Old Town on foot", start: "09:00", end: "11:30", activityId: "old-town", placeId: null, lat: 15.88, lng: 108.33, travelMinFromPrev: 10, note: null, cost: 6 },
      { id: "d1-lunch", type: "meal", title: "Lunch", start: "12:00", end: "13:00", activityId: null, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null },
      { id: "d1-dinner", type: "meal", title: "Dinner", start: "18:30", end: "19:30", activityId: null, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null },
    ],
  };
  const pick = (id: string, meal: DiningPick["meal"], name: string): DiningPick => ({ id, dayIndex: 1, meal, name, placeId: `p-${id}`, lat: 15.87, lng: 108.32, dish: "Cao lau", why: "", priceLevel: "$", estCost: 8, needsBooking: false, rating: 4.6, photos: [], sources: [] });

  it("names each meal after the place chosen for it and never counts the meal twice", () => {
    const merged = mergeDining([day], [pick("a", "lunch", "Ba Le"), pick("b", "dinner", "Morning Glory")]);
    const meals = merged[0]!.items.filter((i) => i.type === "meal");
    expect(meals.map((i) => i.title)).toEqual(["Lunch · Ba Le", "Dinner · Morning Glory"]);
    expect(meals.every((i) => i.cost === null && i.placeId !== null && i.lat !== null)).toBe(true);
    expect(merged[0]!.items[0]).toEqual(day.items[0]);
    expect(day.items[1]!.title).toBe("Lunch"); // the stored plan is untouched
    expect(mergeDining([day], [])).toEqual([day]);
  });

  it("recognises the same thing under two names, and different things as different", () => {
    expect(sameThing("Lantern boats on the Hoai River", "Hoai River lantern boat ride")).toBe(true);
    expect(sameThing("Han River night cruise", "Han River Night Cruise")).toBe(true);
    expect(sameThing("Han River night cruise", "Marble Mountains")).toBe(false);
    expect(sameThing("Art Institute of Chicago", "Chicago Cultural Center")).toBe(false);
    // Sharing only the kind of place is not being the same place: two markets on two nights are two markets.
    expect(sameThing("Arpora Saturday Night Market", "Hilltop Friday Night Market")).toBe(false);
    expect(sameThing("Anjuna Night Market", "Arpora Night Market")).toBe(false);
    expect(sameThing("Vagator beach sunset walk", "Vagator Beach Sunset Point", ["Vagator"])).toBe(false);
    expect(sameThing("Vagator beach sunset walk", "Vagator Beach Sunset Point", ["Vagator"], true)).toBe(true);
    expect(sameThing("Arpora Saturday Night Market", "Saturday Night Market, Arpora")).toBe(true);
    expect(sameThing("Night Market", "The night market")).toBe(true);
    expect(sameThing("Chapora Fort", "Chapora fort at sunset")).toBe(true);
    // A declined find under another name shares a word with the pool's entry (and, checked by the caller, its spot).
    expect(sharesWord("Han River night cruise", "Evening cruise past lit bridges")).toBe(true);
    expect(sharesWord("Han River night cruise", "Dragon Bridge fire show")).toBe(false);
    expect(sharesWord("Da Nang night market", "Da Nang cathedral", ["Da Nang"])).toBe(false);
  });

  it("replaces a day summary that names a time or a stop the day does not have", () => {
    const names = ["Hoi An Old Town on foot", "An Hoi night market"];
    expect(summaryHolds("Walk the Old Town from 9:00, then lunch at 12:00.", day, names)).toBe(true);
    expect(summaryHolds("Dinner at 18:30 is followed by the An Hoi night market from 19:40.", day, names)).toBe(false);
    expect(summaryHolds("Start at 08:15 before the heat.", day, names)).toBe(false);
    expect(describeDay(day)).toBe("Morning: Hoi An Old Town on foot.");
  });
});

describe("packing for a trip inside the traveler's own country", () => {
  const route = RouteData.parse({ kind: "route", name: "Downtown", bases: [{ id: "loop", name: "Chicago Loop", nights: 2, lat: 41.88, lng: -87.63, why: "" }], entryAirport: "ORD", exitAirport: "ORD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
  const stays: StayData[] = [];
  void stays;

  it("asks for a photo ID, not a passport, an adapter or a no-fee card", () => {
    const home = buildPacking({ brief: Brief.parse({ origin: { city: "New York", airport: "JFK" } }), route, flights: null, days: [], dining: [], logistics: [] });
    expect(home.join(" | ")).toContain("Government photo ID for the flight");
    expect(home.join(" | ")).not.toMatch(/passport|adapter|foreign fees/i);
    const abroad = buildPacking({ brief: Brief.parse({ origin: { city: "London", airport: "LHR" } }), route, flights: null, days: [], dining: [], logistics: [] });
    expect(abroad.join(" | ")).toMatch(/Passport/);
  });
});

describe("days a person would actually walk", () => {
  const stops = (items: DayPlan["items"]): DayPlan["items"] => items.filter((i) => i.type === "activity" || i.type === "anchor");
  const min = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const chicagoRoute = RouteData.parse({ kind: "route", name: "Downtown", bases: [{ id: "loop", name: "The Loop", nights: 2, lat: 41.8819, lng: -87.6278, why: "" }], entryAirport: "ORD", exitAirport: "ORD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
  const hop = flight(leg({ from: "JFK", to: "ORD", departLocal: "2027-03-12T10:39", arriveLocal: "2027-03-12T12:26", durationHours: 2.8 }), leg({ from: "ORD", to: "JFK", departLocal: "2027-03-14T18:10", arriveLocal: "2027-03-14T21:45", durationHours: 2.6 }));
  const sight = (id: string, o: Record<string, unknown> = {}): Activity => Activity.parse({ id, baseId: "loop", name: id, blurb: "", lat: 41.88 + (id.length % 5) * 0.002, lng: -87.625, durationMin: 90, bestTime: "any", priority: 0.7, energy: 0.3, sources: [], ...o });
  const args = (activities: Activity[], extra: Record<string, unknown> = {}) => ({ startDate: "2027-03-12", route: chicagoRoute, flights: hop, stays: [], activities, anchors: [], pace: "moderate" as const, ...extra });

  it("a midday landing still gets lunch, a short hop does not halve the first day, and the first afternoon is used", () => {
    const r = solveDays(args([sight("art-institute", { durationMin: 150, openHours: { open: "11:00", close: "17:00" }, priority: 0.95 }), sight("cloud-gate", { durationMin: 30 }), sight("riverwalk", { durationMin: 60 }), sight("cultural-center", { openHours: { open: "10:00", close: "17:00" } }), sight("skydeck")]));
    const first = r.days[0]!;
    const lunch = first.items.find((i) => i.title === "Lunch");
    expect(lunch).toBeDefined();
    expect(min(lunch!.end)).toBeLessThanOrEqual(min("16:00"));
    expect(stops(first.items).length).toBeGreaterThanOrEqual(1);
    // One traveler from O'Hare is priced on the train, with the taxi fare alongside: getting in is never free or silent.
    expect(first.items.find((i) => i.type === "transfer")?.cost).toBeGreaterThan(5);
    expect(first.items.find((i) => i.type === "transfer")?.note).toMatch(/priced on the airport train or bus; a taxi is about \$\d+/);
    expect(r.days[2]!.items.find((i) => i.id.endsWith("-checkout"))?.note).toContain("have the stay hold your bags");
  });

  it("leaves time to get to the table: dinner never starts the minute the last stop ends", () => {
    const r = solveDays(args([sight("observation-deck", { bestTime: "sunset", durationMin: 90, priority: 0.9 })]));
    const day = r.days.find((d) => d.items.some((i) => i.activityId === "observation-deck"))!;
    const deck = day.items.find((i) => i.activityId === "observation-deck")!;
    const dinner = day.items.find((i) => i.title === "Dinner")!;
    expect(min(dinner.start) - min(deck.end)).toBeGreaterThanOrEqual(15);
    expect(min(dinner.end)).toBeLessThanOrEqual(min("21:00"));
  });

  it("fills an empty half-day with a sight at its second-best time, but never moves a show or a sunset", () => {
    // Everything prefers the morning, and the only full day has one morning: the rest would be left out and the afternoons empty.
    const pool = [sight("museum-a", { bestTime: "morning", durationMin: 150, priority: 0.9 }), sight("museum-b", { bestTime: "morning", durationMin: 150, priority: 0.8 }), sight("museum-c", { bestTime: "morning", durationMin: 150, priority: 0.7 }), sight("night-show", { bestTime: "evening", durationMin: 60, priority: 0.8, openHours: { open: "20:00", close: "21:00" } })];
    const r = solveDays(args(pool));
    const placed = r.days.flatMap((d) => stops(d.items));
    expect(placed.map((i) => i.activityId)).toEqual(expect.arrayContaining(["museum-a", "museum-b", "museum-c"]));
    const moved = placed.filter((i) => /Usually best in the morning/.test(i.note ?? ""));
    expect(moved.length).toBeGreaterThanOrEqual(1);
    const show = placed.find((i) => i.activityId === "night-show");
    if (show) expect(min(show.start)).toBeGreaterThanOrEqual(min("20:00"));
  });

  it("a pin to the arrival day wins over a morning preference, as the traveler asked", () => {
    const pool = [sight("cloud-gate", { bestTime: "morning", durationMin: 30 }), sight("riverwalk")];
    const r = solveDays(args(pool, { pin: [{ activityId: "cloud-gate", dayIndex: 0 }] }));
    expect(r.days[0]!.items.some((i) => i.activityId === "cloud-gate")).toBe(true);
  });

  it("a long morning sight no longer loses its day to a rigid lunch hour", () => {
    // Lands 10:40 the day before; day 3 moves to Da Nang at 08:30. Marble Mountains (150 min, morning) must fit that day.
    const r = solveDays({ ...solveArgs(), anchors: [] });
    const day = r.days.find((d) => d.items.some((i) => i.activityId === "marble-mountains"));
    expect(day?.baseId).toBe("da-nang");
  });
});

describe("the rhythm of the day and the map", () => {
  const stops = (items: DayPlan["items"]): DayPlan["items"] => items.filter((i) => i.type === "activity" || i.type === "anchor");
  const min = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const route = (bases: { id: string; name: string; nights: number; lat: number; lng: number }[], entry: string, exit: string): RouteData =>
    RouteData.parse({ kind: "route", name: "x", bases: bases.map((b) => ({ ...b, why: "" })), entryAirport: entry, exitAirport: exit, seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
  const lisbon = route([{ id: "lisbon", name: "Lisbon", nights: 3, lat: 38.7139, lng: -9.1394 }], "LIS", "LIS");
  const redEye = flight(leg({ from: "BOS", to: "LIS", airline: "TAP", departLocal: "2027-05-13T17:45", arriveLocal: "2027-05-14T05:20", durationHours: 6.6 }), leg({ from: "LIS", to: "BOS", airline: "TAP", departLocal: "2027-05-17T10:30", arriveLocal: "2027-05-17T13:10", durationHours: 7.7 }));
  const sight = (id: string, lat: number, lng: number, o: Record<string, unknown> = {}): Activity => Activity.parse({ id, baseId: "lisbon", name: id, blurb: "", lat, lng, durationMin: 120, bestTime: "any", priority: 0.7, energy: 0.3, sources: [], ...o });
  const pool = [sight("alfama", 38.711, -9.13), sight("gulbenkian", 38.737, -9.154), sight("belem", 38.6916, -9.216), sight("pena", 38.7876, -9.3906, { durationMin: 180, priority: 0.9, energy: 0.6 }), sight("oceanario", 38.7633, -9.0937)];
  const solve = (extra: Record<string, unknown> = {}) => solveDays({ startDate: "2027-05-14", route: lisbon, flights: redEye, stays: [], activities: pool, anchors: [], pace: "relaxed" as const, ...extra });

  it("slow mornings start at ten, and Lisbon dines later than 18:30", () => {
    const r = solve({ dayStartMin: 10 * 60, lunchStartMin: 13 * 60, dinnerStartMin: 19 * 60 + 30 });
    for (const d of r.days) {
      for (const s of stops(d.items)) expect(min(s.start), `${d.index}:${s.title}`).toBeGreaterThanOrEqual(10 * 60);
      const dinner = d.items.find((i) => i.title === "Dinner");
      if (dinner) expect(min(dinner.start)).toBeGreaterThanOrEqual(19 * 60 + 30);
      const lunch = d.items.find((i) => i.title === "Lunch");
      if (lunch && d.index > 0) expect(min(lunch.start)).toBeGreaterThanOrEqual(13 * 60);
    }
  });

  it("keeps a sunset the traveler added, at its real hour, with dinner after it where people dine late", () => {
    const sunset = sight("senhora-do-monte", 38.7192, -9.1328, { name: "Sunset at Senhora do Monte", bestTime: "sunset", durationMin: 90, openHours: { open: "19:45", close: "21:30" }, priority: 1 });
    const r = solve({ activities: [...pool, sunset], anchors: [{ activityId: "senhora-do-monte", dayIndex: 1 }], dayStartMin: 10 * 60, lunchStartMin: 13 * 60, dinnerStartMin: 19 * 60 + 30 });
    const day = r.days[1]!;
    const stop = day.items.find((i) => i.activityId === "senhora-do-monte");
    expect(stop?.type).toBe("anchor");
    expect(min(stop!.start)).toBeGreaterThanOrEqual(19 * 60 + 45);
    expect(min(stop!.end)).toBeLessThanOrEqual(21 * 60 + 30);
    const dinner = day.items.find((i) => i.title === "Dinner")!;
    expect(min(dinner.start)).toBeGreaterThanOrEqual(min(stop!.end));
    expect(min(dinner.end)).toBeLessThanOrEqual(22 * 60 + 30);
    // And a slow morning means the door, not just the first sight: nobody leaves before 09:30 for the day trip.
    const trip = r.days.flatMap((d) => d.items).find((i) => i.activityId === "pena");
    if (trip) expect(min(trip.start) - (trip.travelMinFromPrev ?? 0)).toBeGreaterThanOrEqual(9 * 60 + 30);
  });

  it("a dawn landing off an overnight flight is a gentle day, and a morning flight home leaves no sightseeing", () => {
    const r = solve();
    const first = r.days[0]!;
    for (const s of stops(first.items)) expect(min(s.start)).toBeGreaterThanOrEqual(9 * 60 + 30);
    expect(stops(first.items).reduce((n, s) => n + (pool.find((a) => a.id === s.activityId)?.energy ?? 0), 0)).toBeLessThanOrEqual(0.6 + 1e-9);
    // Leaves for the airport around 07:30 for a 10:30 flight: nothing else belongs on that morning.
    expect(stops(r.days[3]!.items)).toHaveLength(0);
  });

  it("a day trip does not share its day with a sight on the far side of town", () => {
    const r = solve({ pace: "moderate" });
    const day = r.days.find((d) => d.items.some((i) => i.activityId === "pena"));
    expect(day).toBeDefined();
    expect(day!.items.some((i) => i.activityId === "oceanario")).toBe(false);
  });

  it("two sights in the same far town share the ride, so a relaxed day trip can hold both", () => {
    const sintra = sight("sintra-palace", 38.7976, -9.3906, { durationMin: 90, priority: 0.85, energy: 0.4 });
    const r = solve({ activities: [...pool, sintra], pin: [{ activityId: "sintra-palace", dayIndex: 2 }, { activityId: "pena", dayIndex: 2 }] });
    const day = r.days[2]!;
    expect(day.items.filter((i) => i.activityId === "pena" || i.activityId === "sintra-palace")).toHaveLength(2);
    // Left to itself the solver pairs them too, rather than making the trip out twice.
    const free = solve({ activities: [...pool, sintra], pace: "moderate" });
    const penaDay = free.days.find((d) => d.items.some((i) => i.activityId === "pena"));
    expect(penaDay?.items.some((i) => i.activityId === "sintra-palace")).toBe(true);
  });

  it("a full day with nothing fixed reads as a day off", () => {
    const r = solveDays({ startDate: "2027-05-14", route: lisbon, flights: redEye, stays: [], activities: [], anchors: [], pace: "relaxed" as const });
    // One free block, not a morning and an afternoon of them.
    expect(r.days[1]!.items.map((i) => i.type)).toEqual(["meal", "free", "meal"]);
  });

  it("a move between far-apart bases is timed as the train or flight it is, not as a drive at city speed", () => {
    const japan = route([{ id: "tokyo", name: "Tokyo", nights: 2, lat: 35.6812, lng: 139.7671 }, { id: "kyoto", name: "Kyoto", nights: 2, lat: 35.0116, lng: 135.7681 }], "HND", "KIX");
    const r = solveDays({ startDate: "2027-04-05", route: japan, flights: null, stays: [], activities: [], anchors: [], pace: "moderate" as const });
    const move = r.days[2]!.items.find((i) => i.type === "transfer")!;
    expect(min(move.end) - min(move.start)).toBeLessThan(5 * 60); // about 370 km: under five hours door to door, not fifteen
    expect(move.note).toContain("By fast train");
    // Tokyo to Kyoto is the bullet train: about two and a half hours door to door, at a rail fare.
    expect(min(move.end) - min(move.start)).toBeGreaterThanOrEqual(135);
    expect(min(move.end) - min(move.start)).toBeLessThanOrEqual(165);
    expect(move.cost).toBeGreaterThan(60);
    expect(move.cost).toBeLessThan(130);
    const twoCities = route([{ id: "rome", name: "Rome", nights: 2, lat: 41.9028, lng: 12.4964 }, { id: "barcelona", name: "Barcelona", nights: 1, lat: 41.3874, lng: 2.1686 }], "FCO", "BCN");
    const hop = solveDays({ startDate: "2026-12-11", route: twoCities, flights: null, stays: [], activities: [], anchors: [], pace: "moderate" as const }).days[2]!.items.find((i) => i.type === "transfer")!;
    expect(hop.note).toContain("This is a flight (book it separately)");
    expect(min(hop.end)).toBeLessThanOrEqual(15 * 60); // in Barcelona by mid-afternoon, with an evening left
    expect(hop.cost).toBeGreaterThan(0);
  });
});

describe("round two: an evening flight home, and money in the traveler's own currency", () => {
  const min = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

  it("eats dinner before leaving for a late flight instead of skipping it", () => {
    const late = flight(leg({ from: "JFK", to: "DAD", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-21T00:50", arriveLocal: "2027-02-22T10:40", durationHours: 21.8 }), leg({ from: "DAD", to: "JFK", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-26T22:30", arriveLocal: "2027-02-27T11:30", durationHours: 25 }), 1250, "1 stop via ICN · Korean Air");
    const r = solveDays({ ...solveArgs(), flights: late });
    const last = r.days[r.days.length - 1]!;
    const dinner = last.items.find((i) => i.title === "Dinner");
    const depart = last.items.find((i) => i.type === "departure")!;
    expect(dinner).toBeDefined();
    expect(min(dinner!.end)).toBeLessThanOrEqual(min(depart.start));
    expect(min(dinner!.start)).toBeGreaterThanOrEqual(17 * 60);
  });

  it("a night market the traveler added runs after dinner, later than the planner's own evenings, and a mid-evening flight still gets an early dinner", () => {
    const goa = RouteData.parse({ kind: "route", name: "North", bases: [{ id: "vagator", name: "Vagator", nights: 3, lat: 15.6, lng: 73.74, why: "" }], entryAirport: "GOX", exitAirport: "GOX", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const hop = flight(leg({ from: "BOM", to: "GOX", airline: "IndiGo", departLocal: "2026-12-18T05:35", arriveLocal: "2026-12-18T06:50", durationHours: 1.3 }), leg({ from: "GOX", to: "BOM", airline: "IndiGo", departLocal: "2026-12-21T21:40", arriveLocal: "2026-12-21T23:00", durationHours: 1.3 }), 190, "Nonstop · IndiGo");
    const market = Activity.parse({ id: "night-market", baseId: "vagator", name: "Arpora Saturday Night Market", blurb: "", lat: 15.565, lng: 73.765, durationMin: 150, bestTime: "evening", openDays: [6], openHours: { open: "18:00", close: "23:59" }, priority: 1, energy: 0.3, sources: [] });
    const beach = Activity.parse({ id: "beach", baseId: "vagator", name: "Vagator Beach", blurb: "", lat: 15.6, lng: 73.735, durationMin: 120, bestTime: "any", priority: 0.7, energy: 0.2, sources: [] });
    const r = solveDays({ startDate: "2026-12-18", route: goa, flights: hop, stays: [], activities: [market, beach], anchors: [{ activityId: "night-market", dayIndex: 1 }], pace: "moderate" as const });
    const saturday = r.days[1]!;
    const stop = saturday.items.find((i) => i.activityId === "night-market");
    expect(stop?.type).toBe("anchor");
    expect(saturday.items.some((i) => i.title === "Dinner")).toBe(true);
    expect(min(stop!.end)).toBeLessThanOrEqual(23 * 60 + 30);
    const last = r.days[3]!;
    const dinner = last.items.find((i) => i.title === "Dinner");
    expect(dinner).toBeDefined();
    expect(min(dinner!.end)).toBeLessThanOrEqual(min(last.items.find((i) => i.type === "departure")!.start));
  });

  it("derives the display currency from where the traveler flies from, and leaves it out for dollar travelers", () => {
    expect(normalizeBrief(Brief.parse({ origin: { city: "Mumbai", airport: "BOM" } })).budget.displayCurrency).toBe("INR");
    expect(normalizeBrief(Brief.parse({ origin: { city: "Sydney", airport: "SYD" } })).budget.displayCurrency).toBe("AUD");
    expect(normalizeBrief(Brief.parse({ origin: { city: "London", airport: "LHR" } })).budget.displayCurrency).toBe("GBP");
    expect(normalizeBrief(Brief.parse({ origin: { city: "Lisbon", airport: "LIS" } })).budget.displayCurrency).toBe("EUR");
    expect(normalizeBrief(Brief.parse({ origin: { city: "New York", airport: "JFK" } })).budget.displayCurrency ?? null).toBeNull();
    expect(normalizeBrief(Brief.parse({})).budget.displayCurrency ?? null).toBeNull();
  });
});

describe("round two: an afternoon landing, and words that name a place", () => {
  const min = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

  it("an arrival too late for lunch still gets its dinner and its pinned sight (a meal that cannot be seated never empties the day)", () => {
    const bcn = RouteData.parse({ kind: "route", name: "Barcelona", bases: [{ id: "barcelona", name: "Barcelona", nights: 2, lat: 41.3874, lng: 2.1686, why: "" }], entryAirport: "BCN", exitAirport: "BCN", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const hop = flight(leg({ from: "LHR", to: "BCN", airline: "Vueling", departLocal: "2026-12-11T10:00", arriveLocal: "2026-12-11T13:10", durationHours: 2.2 }), leg({ from: "BCN", to: "LHR", airline: "Vueling", departLocal: "2026-12-13T18:45", arriveLocal: "2026-12-13T20:10", durationHours: 2.4 }), 170, "Nonstop · Vueling");
    const museum = Activity.parse({ id: "picasso", baseId: "barcelona", name: "Picasso Museum Barcelona", blurb: "", lat: 41.3852, lng: 2.1809, durationMin: 90, bestTime: "any", openHours: { open: "10:00", close: "19:00" }, priority: 0.9, energy: 0.3, sources: [] });
    const r = solveDays({ startDate: "2026-12-11", route: bcn, flights: hop, stays: [], activities: [museum], anchors: [], pin: [{ activityId: "picasso", dayIndex: 0 }], pace: "moderate" as const, ...({ lunchStartMin: 13 * 60 + 30, dinnerStartMin: 20 * 60 + 30 } as object) });
    const first = r.days[0]!;
    expect(first.items.some((i) => i.activityId === "picasso")).toBe(true);
    const dinner = first.items.find((i) => i.title === "Dinner");
    expect(dinner).toBeDefined();
    expect(min(dinner!.start)).toBeGreaterThanOrEqual(20 * 60 + 30);
  });

  it("gives the ride to a stop out of town a line of its own, with its minutes and its price, and leaves the ticket as the ticket", () => {
    const hoiAn = RouteData.parse({ kind: "route", name: "Hoi An", bases: [{ id: "hoi-an", name: "Hoi An", nights: 3, lat: 15.8801, lng: 108.338, why: "" }], entryAirport: "DAD", exitAirport: "DAD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const longHaul = flight(leg({ from: "JFK", to: "DAD", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-21T00:50", arriveLocal: "2027-02-22T10:40", durationHours: 21.8 }), leg({ from: "DAD", to: "JFK", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-25T12:10", arriveLocal: "2027-02-25T20:50", durationHours: 20.7 }), 1120, "1 stop via ICN · Korean Air");
    const stop = (id: string, lat: number, lng: number, price: number | null, name = id): Activity => Activity.parse({ id, baseId: "hoi-an", name, blurb: "", lat, lng, durationMin: 120, bestTime: "any", priority: 0.9, energy: 0.3, sources: [], ...(price === null ? {} : { price: { amount: price, currency: "USD", basis: "per_person", freshness: "estimate", checkedAt: AT } }) });
    // My Son is about 30 km inland; the old town is on the doorstep; the safari park has no price anyone could find.
    const pool = [stop("my-son", 15.764, 108.124, 6), stop("old-town", 15.8775, 108.3285, 5), stop("safari", 15.99, 108.2, null, "Hoi An Safari Park")];
    const r = solveDays({ startDate: "2027-02-22", route: hoiAn, flights: longHaul, stays: [], activities: pool, anchors: [], pace: "balanced" as const });
    const day = r.days.find((d) => d.items.some((i) => i.activityId === "my-son"))!;
    const at = day.items.findIndex((i) => i.activityId === "my-son");
    const far = day.items[at]!;
    const rideOut = day.items[at - 1]!;
    expect(far.cost).toBe(6); // the ticket, and only the ticket
    expect(rideOut).toMatchObject({ type: "transfer", title: "Ride to my-son", end: far.start });
    expect(min(rideOut.end) - min(rideOut.start)).toBeGreaterThanOrEqual(40);
    expect(rideOut.note).toMatch(/^About \d+ min by car\.$/);
    expect(rideOut.cost).toBeGreaterThan(10);
    expect(rideOut.cost).toBeLessThan(50);
    expect(far.travelMinFromPrev).toBe(0);
    // Nothing near the stay gets a ride line.
    const near = r.days.flatMap((d) => d.items).find((i) => i.activityId === "old-town")!;
    expect(near.cost).toBe(5);
    expect(r.days.flatMap((d) => d.items).some((i) => i.title === "Ride to old-town")).toBe(false);
    // A ticket nobody could price says so and shows no number; the car to it is still its own priced line.
    const safari = r.days.flatMap((d) => d.items).find((i) => i.activityId === "safari")!;
    expect(safari.cost).toBeNull();
    expect(safari.note).toContain("Ticket price not confirmed.");
    expect(r.days.flatMap((d) => d.items).find((i) => i.title === "Ride to Hoi An Safari Park")?.cost).toBeGreaterThan(5);
    // For a party of four the ticket counts four times and the car once.
    const four = withGroupCosts(r.days, pool, 4).flatMap((d) => d.items);
    expect(four.find((i) => i.activityId === "my-son")?.cost).toBe(24);
    expect(four.find((i) => i.title === "Ride to my-son")?.cost).toBe(rideOut.cost);
    // The way back is a line too, unless the day's next thing is already at the stay's door.
    expect(r.days.flatMap((d) => d.items).some((i) => i.title.startsWith("Ride back to "))).toBe(true);
  });

  it("prices a far stop on the train or bus where a taxi would cost more", () => {
    const kyoto = RouteData.parse({ kind: "route", name: "Kyoto", bases: [{ id: "kyoto", name: "Kyoto", nights: 3, lat: 35.0116, lng: 135.7681, why: "" }], entryAirport: "KIX", exitAirport: "KIX", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "LAX", to: "KIX", airline: "ANA", departLocal: "2027-04-04T11:00", arriveLocal: "2027-04-05T15:30", durationHours: 12.5 }), leg({ from: "KIX", to: "LAX", airline: "ANA", departLocal: "2027-04-08T17:00", arriveLocal: "2027-04-08T10:30", durationHours: 10.5 }), 1400, "Nonstop · ANA");
    const nara = Activity.parse({ id: "nara-park", baseId: "kyoto", name: "Nara Park", blurb: "", lat: 34.685, lng: 135.843, durationMin: 180, bestTime: "any", priority: 0.9, energy: 0.3, sources: [] });
    const r = solveDays({ startDate: "2027-04-05", route: kyoto, flights: fl, stays: [], activities: [nara], anchors: [], pace: "balanced" as const, partySize: 2 });
    const items = r.days.flatMap((d) => d.items);
    const ride = items.find((i) => i.title === "Ride to Nara Park")!;
    expect(ride).toBeDefined();
    expect(ride.note).toMatch(/by train or bus\.$/);
    // Two seats, not a taxi at ninety dollars.
    expect(ride.cost).toBeGreaterThan(10);
    expect(ride.cost).toBeLessThan(45);
    // A park is not a ticket: nothing about an unconfirmed price.
    expect(items.find((i) => i.activityId === "nara-park")?.note ?? "").not.toContain("Ticket price");
  });


  it("reads a named removal or move out of a refine in code, whatever the Composer returned", () => {
    const pool = [{ id: "mag-mile", name: "The Magnificent Mile" }, { id: "skydeck", name: "Skydeck Chicago" }, { id: "park", name: "Millennium Park" }, { id: "sanur", name: "Sanur" }, { id: "sanur-beach", name: "Sanur Beach" }, { id: "garden", name: "Big Garden Corner" }];
    const days = [0, 1, 2, 3, 4, 5].map((index) => ({ index, date: "2027-03-12", baseId: "b", title: "", summary: "", items: [] }));
    // The words the Critic's fix used in the live run that was not honoured.
    expect(requestedHints("Make day 2 lighter by removing The Magnificent Mile, keeping the river and the towers", days, pool)).toMatchObject({ energyBudgetByDay: { "1": 0.5 }, drop: ["mag-mile"], pin: [] });
    expect(requestedHints("Remove Sanur from day 2; Move Big Garden Corner to day 6", days, pool)).toEqual({ energyBudgetByDay: {}, drop: ["sanur"], pin: [{ activityId: "garden", dayIndex: 5 }] });
    expect(requestedHints("Skip Sanur Beach on day 3", days, pool).drop).toEqual(["sanur-beach"]);
    expect(requestedHints("Move Skydeck Chicago to day 3 alongside Millennium Park", days, pool).pin.sort((a, b) => a.activityId.localeCompare(b.activityId))).toEqual([{ activityId: "park", dayIndex: 2 }, { activityId: "skydeck", dayIndex: 2 }]);
    // Nothing named, a day that does not exist, or no such verb: nothing is invented.
    // "Lighter" without a name is that day's load, read in code as well (the live Vietnam run ignored it twice).
    expect(requestedHints("Make day 1 lighter; Make day 4 lighter", days, pool)).toMatchObject({ energyBudgetByDay: { "0": 0.5, "3": 0.5 }, drop: [], pin: [] });
    expect(requestedHints("Day 3 is too packed", days, pool).energyBudgetByDay).toEqual({ "2": 0.5 });
    expect(requestedHints("Make day 12 lighter", days, pool)).toEqual({ energyBudgetByDay: {}, drop: [], pin: [] });
    expect(requestedHints("Move Skydeck Chicago to day 9", days, pool).pin).toEqual([]);
    expect(requestedHints("I loved Millennium Park last time", days, pool)).toEqual({ energyBudgetByDay: {}, drop: [], pin: [] });

    // A Composer that returned an energy tweak but forgot the removal, or even pinned the stop: the request wins.
    const asked = requestedHints("Make day 2 lighter by removing The Magnificent Mile", days, pool);
    const laid = withRequested({ energyBudgetByDay: { "0": 0.5, "1": 0.8 }, drop: [], pin: [{ activityId: "mag-mile", dayIndex: 1 }, { activityId: "park", dayIndex: 2 }] }, asked);
    expect(laid).toMatchObject({ drop: ["mag-mile"], pin: [{ activityId: "park", dayIndex: 2 }] });
    // The request named day 2 only: day 2 goes down, and the figure the Composer returned for day 1 is not applied.
    expect(laid?.energyBudgetByDay).toEqual({ "1": 0.5 });
    // A figure the Composer gave that already goes the right way is kept as it is.
    expect(withRequested({ energyBudgetByDay: { "1": 0.2 }, drop: [], pin: [] }, asked)?.energyBudgetByDay).toEqual({ "1": 0.2 });
    expect(withRequested(null, asked)).toMatchObject({ energyBudgetByDay: { "1": 0.5 }, drop: ["mag-mile"], pin: [] });
    expect(withRequested(null, { energyBudgetByDay: {}, drop: [], pin: [] })).toBeNull();
  });

  it("drops a stop the traveler asked to remove and keeps it off the plan, even when it was an accepted find", () => {
    const chi = RouteData.parse({ kind: "route", name: "Chicago", bases: [{ id: "loop", name: "Chicago Loop", nights: 2, lat: 41.8819, lng: -87.6278, why: "" }], entryAirport: "ORD", exitAirport: "ORD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const sightAt = (id: string, name: string, lng: number): Activity => Activity.parse({ id, baseId: "loop", name, blurb: "", lat: 41.885, lng, durationMin: 90, bestTime: "any", priority: 0.9, energy: 0.3, sources: [] });
    const pool = [sightAt("mag-mile", "The Magnificent Mile", -87.624), sightAt("skydeck", "Skydeck Chicago", -87.636), sightAt("park", "Millennium Park", -87.622)];
    const base = { startDate: "2027-03-12", route: chi, flights: flight(out, back), stays: [], activities: pool, anchors: [{ activityId: "mag-mile", dayIndex: 1 }], pace: "balanced" as const };
    const before = solveDays(base);
    expect(before.days.flatMap((d) => d.items).some((i) => i.activityId === "mag-mile")).toBe(true);
    const asked = requestedHints("Make day 2 lighter by removing The Magnificent Mile", before.days, pool);
    const after = solveDays({ ...base, drop: asked.drop, pin: asked.pin });
    expect(after.days.flatMap((d) => d.items).some((i) => i.activityId === "mag-mile")).toBe(false);
    expect(after.unusedActivityIds).toContain("mag-mile");
    expect(after.days.flatMap((d) => d.items).some((i) => i.activityId === "skydeck")).toBe(true);
  });

  it("schedules a sunrise outing the traveler added themselves even when their days usually start at nine", () => {
    const sanur = RouteData.parse({ kind: "route", name: "Sanur", bases: [{ id: "sanur", name: "Sanur", nights: 3, lat: -8.6783, lng: 115.2636, why: "" }], entryAirport: "DPS", exitAirport: "DPS", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "SYD", to: "DPS", airline: "Jetstar", departLocal: "2027-07-03T10:00", arriveLocal: "2027-07-03T15:00", durationHours: 7 }), leg({ from: "DPS", to: "SYD", airline: "Jetstar", departLocal: "2027-07-06T15:00", arriveLocal: "2027-07-06T23:00", durationHours: 6 }), 2100, "Nonstop · Jetstar");
    const sunrise = Activity.parse({ id: "sunrise-beach", baseId: "sanur", name: "Sunrise Beach", blurb: "", lat: -8.6708, lng: 115.2617, durationMin: 90, bestTime: "sunrise", priority: 0.6, energy: 0.2, sources: [] });
    const turtles = Activity.parse({ id: "turtles", baseId: "sanur", name: "Sea Turtle village", blurb: "", lat: -8.71, lng: 115.25, durationMin: 60, bestTime: "any", priority: 0.9, energy: 0.2, sources: [] });
    const family = { startDate: "2027-07-03", route: sanur, flights: fl, stays: [], activities: [sunrise, turtles], pace: "relaxed" as const, ...({ dayStartMin: 9 * 60, partySize: 4 } as object) };
    // Left to the planner, a family that starts at nine gets no dawn outing.
    const unasked = solveDays({ ...family, anchors: [] });
    expect(unasked.days.flatMap((d) => d.items).some((i) => i.activityId === "sunrise-beach")).toBe(false);
    // Asked for by the traveler (an accepted find for day 2), it is on day 2 at dawn.
    const asked = solveDays({ ...family, anchors: [{ activityId: "sunrise-beach", dayIndex: 1 }] });
    const it = asked.days[1]!.items.find((i) => i.activityId === "sunrise-beach");
    expect(it).toBeDefined();
    expect(min(it!.start)).toBeLessThanOrEqual(7 * 60 + 30);
    expect(asked.unusedActivityIds).not.toContain("sunrise-beach");
  });

  it("keeps the day of landing after a long flight to two stops and four hours, whatever the pool offers", () => {
    const hoiAn = RouteData.parse({ kind: "route", name: "Hoi An", bases: [{ id: "hoi-an", name: "Hoi An", nights: 3, lat: 15.8801, lng: 108.338, why: "" }], entryAirport: "DAD", exitAirport: "DAD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const longHaul = flight(leg({ from: "JFK", to: "DAD", via: ["MNL"], airline: "Philippine Airlines", departLocal: "2027-02-20T23:30", arriveLocal: "2027-02-22T10:00", durationHours: 22.5 }), leg({ from: "DAD", to: "JFK", via: ["MNL"], airline: "Philippine Airlines", departLocal: "2027-02-25T13:00", arriveLocal: "2027-02-25T22:30", durationHours: 22.5 }), 1000, "1 stop via MNL · Philippine Airlines");
    // What the live run scheduled on day 1: a three-hour beach, a two-hour ride and the lantern boat, all easy on paper.
    const easy = (id: string, lat: number, lng: number, durationMin: number, bestTime: "any" | "afternoon" | "evening" = "any"): Activity => Activity.parse({ id, baseId: "hoi-an", name: id, blurb: "", lat, lng, durationMin, bestTime, priority: 0.9, energy: 0.1, sources: [] });
    const pool = [easy("an-bang-beach", 15.913, 108.34, 180, "afternoon"), easy("bike-loop", 15.9, 108.335, 120), easy("old-town", 15.8775, 108.3285, 150), easy("pottery", 15.8775, 108.2995, 75), easy("lantern-boat", 15.8765, 108.327, 45, "evening")];
    const r = solveDays({ startDate: "2027-02-22", route: hoiAn, flights: longHaul, stays: [], activities: pool, anchors: [{ activityId: "lantern-boat", dayIndex: 0 }], pace: "packed" as const });
    const first = r.days[0]!.items.filter((i) => i.type === "activity" || i.type === "anchor");
    expect(first.some((i) => i.activityId === "lantern-boat")).toBe(true); // what the traveler asked for stays
    expect(first.length).toBeLessThanOrEqual(2);
    expect(first.reduce((sum, i) => sum + (min(i.end) - min(i.start)), 0)).toBeLessThanOrEqual(240);
    // Nothing is lost: what did not go on day one is on another day.
    expect(r.unusedActivityIds).toEqual([]);
    // "Make day 1 lighter" keeps the limit (the live run answered it with the same three stops), and a lighter day
    // elsewhere is three stops and five hours at most.
    const lighter = solveDays({ startDate: "2027-02-22", route: hoiAn, flights: longHaul, stays: [], activities: pool, anchors: [{ activityId: "lantern-boat", dayIndex: 0 }], pace: "packed" as const, energyBudgetByDay: { 0: 0.35, 1: 0.35 } });
    const stopsOn = (d: number): DayPlan["items"] => lighter.days[d]!.items.filter((i) => i.type === "activity" || i.type === "anchor");
    // Day one was already at two stops: asked to lighten it, it keeps what the traveler asked for and nothing else
    // (the second live run answered "make day 1 lighter" with the same beach afternoon and night market).
    expect(stopsOn(0).map((i) => i.activityId)).toEqual(["lantern-boat"]);
    const none = solveDays({ startDate: "2027-02-22", route: hoiAn, flights: longHaul, stays: [], activities: pool, anchors: [], pace: "packed" as const, energyBudgetByDay: { 0: 0.35 } });
    const landing = none.days[0]!.items.filter((i) => i.type === "activity");
    expect(landing.length).toBeLessThanOrEqual(1);
    expect(landing.reduce((sum, i) => sum + (min(i.end) - min(i.start)), 0)).toBeLessThanOrEqual(180);
    expect(stopsOn(1).length).toBeLessThanOrEqual(3);
    expect(stopsOn(1).reduce((sum, i) => sum + (min(i.end) - min(i.start)), 0)).toBeLessThanOrEqual(300);
    // Asked to make day one fuller, the traveler has set its load themselves: the limit steps aside.
    const fuller = solveDays({ startDate: "2027-02-22", route: hoiAn, flights: longHaul, stays: [], activities: pool, anchors: [{ activityId: "lantern-boat", dayIndex: 0 }], pace: "packed" as const, energyBudgetByDay: { 0: 1 } });
    expect(fuller.days[0]!.items.filter((i) => i.type === "activity" || i.type === "anchor").length).toBeGreaterThan(2);
  });

  it("titles a day from what it holds when its written title was thrown out, never a bare day number", () => {
    const it0 = (type: DayPlan["items"][number]["type"], title: string, start: string): DayPlan["items"][number] => ({ id: title, type, title, start, end: start, activityId: null, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null });
    const day = (items: DayPlan["items"]): DayPlan => ({ index: 2, date: "2027-02-24", baseId: "hoi-an", title: "Day 3", summary: "", items });
    expect(titleDay(day([it0("activity", "Marble Mountains", "08:00"), it0("meal", "Lunch", "12:00"), it0("activity", "My Son Sanctuary", "13:15")]))).toBe("Marble Mountains and My Son Sanctuary");
    expect(titleDay(day([it0("anchor", "Lantern boat on the Hoai River", "19:40")]))).toBe("Lantern boat on the Hoai River");
    expect(titleDay(day([it0("transfer", "Transfer to Da Nang", "08:30"), it0("meal", "Lunch", "12:30")]))).toBe("On to Da Nang");
    expect(titleDay(day([it0("departure", "Depart from DAD", "09:05")]))).toBe("Heading home");
    expect(titleDay(day([it0("meal", "Lunch", "12:30")]))).toBe("A free day");
  });

  it("off an overnight flight plans nothing before lunch, and serves an early lunch before an afternoon flight home", () => {
    // Lisbon, live: landing 05:35 with the castle at 10:00, and no lunch at all before a 17:00 flight.
    const lis = RouteData.parse({ kind: "route", name: "Lisbon", bases: [{ id: "lisbon", name: "Lisbon", nights: 2, lat: 38.7108, lng: -9.1376, why: "" }], entryAirport: "LIS", exitAirport: "LIS", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "BOS", to: "LIS", airline: "TAP Air Portugal", departLocal: "2027-05-13T18:05", arriveLocal: "2027-05-14T05:35", durationHours: 6.5 }), leg({ from: "LIS", to: "BOS", airline: "TAP Air Portugal", departLocal: "2027-05-16T17:00", arriveLocal: "2027-05-16T19:55", durationHours: 7.9 }), 1600, "Nonstop · TAP Air Portugal");
    const sightAt = (id: string, lat: number, lng: number): Activity => Activity.parse({ id, baseId: "lisbon", name: id, blurb: "", lat, lng, durationMin: 90, bestTime: "any", priority: 0.9, energy: 0.3, sources: [] });
    const r = solveDays({ startDate: "2027-05-14", route: lis, flights: fl, stays: [], activities: [sightAt("castle", 38.7139, -9.1335), sightAt("belem-tower", 38.6916, -9.216), sightAt("gulbenkian", 38.7374, -9.1548), sightAt("cathedral", 38.7098, -9.1326)], anchors: [], pace: "relaxed" as const, ...({ dayStartMin: 10 * 60, lunchStartMin: 13 * 60, dinnerStartMin: 19 * 60 + 30 } as object) });
    const first = r.days[0]!;
    const lunch1 = first.items.find((i) => i.title === "Lunch")!;
    expect(lunch1).toBeDefined();
    for (const i of first.items.filter((x) => x.type === "activity")) expect(min(i.start)).toBeGreaterThanOrEqual(min(lunch1.end));
    const last = r.days[2]!;
    const leaving = last.items.find((i) => i.type === "departure")!;
    const lunch3 = last.items.find((i) => i.title === "Lunch");
    expect(lunch3).toBeDefined();
    expect(min(lunch3!.start)).toBeGreaterThanOrEqual(11 * 60 + 30);
    expect(min(lunch3!.end)).toBeLessThanOrEqual(min(leaving.start));
  });

  it("says how the ride to the airport on the way home is priced, as the ride in does", () => {
    const lis = RouteData.parse({ kind: "route", name: "Lisbon", bases: [{ id: "lisbon", name: "Lisbon", nights: 2, lat: 38.7108, lng: -9.1376, why: "" }], entryAirport: "LIS", exitAirport: "LIS", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "BOS", to: "LIS", airline: "TAP Air Portugal", departLocal: "2027-05-13T17:45", arriveLocal: "2027-05-14T05:20", durationHours: 6.6 }), leg({ from: "LIS", to: "BOS", airline: "TAP Air Portugal", departLocal: "2027-05-16T18:00", arriveLocal: "2027-05-16T20:35", durationHours: 7.6 }), 1800, "Nonstop · TAP Air Portugal");
    const r = solveDays({ startDate: "2027-05-14", route: lis, flights: fl, stays: [], activities: [], anchors: [], pace: "relaxed" as const, partySize: 2 });
    const home = r.days.flatMap((d) => d.items).find((i) => i.type === "departure")!;
    const inbound = r.days.flatMap((d) => d.items).find((i) => i.type === "transfer")!;
    const out = r.days.flatMap((d) => d.items).find((i) => i.id.endsWith("-to-airport"))!;
    expect(inbound.note).toMatch(/priced (on the airport train or bus|as a taxi)/);
    expect(out.note).toMatch(/^About \d+ min door to door, priced (on the airport train or bus; a taxi is about \$\d+|as a taxi)\. You are at the airport 3 h( \d+ min)? before the flight\.$/);
    expect(out.cost).toBe(inbound.cost);
    expect(home.cost).toBeNull();
  });

  it("lands mid-afternoon to a late lunch and a later dinner, and fits an evening event the traveler asked for that has no published hours", () => {
    // South Goa, live: landed 12:40, at the stay 15:55, and the day had no lunch; the silent disco added to day 2 "did not fit".
    const palolem = RouteData.parse({ kind: "route", name: "South Goa", bases: [{ id: "palolem", name: "Palolem", nights: 3, lat: 15.0115, lng: 74.0229, why: "" }], entryAirport: "GOI", exitAirport: "GOI", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "BOM", to: "GOI", airline: "IndiGo", departLocal: "2026-12-18T11:25", arriveLocal: "2026-12-18T12:40", durationHours: 1.3 }), leg({ from: "GOI", to: "BOM", airline: "IndiGo", departLocal: "2026-12-21T20:15", arriveLocal: "2026-12-21T21:30", durationHours: 1.3 }), 160, "Nonstop · IndiGo");
    const act = (id: string, lat: number, lng: number, durationMin: number, bestTime: "any" | "evening" = "any"): Activity => Activity.parse({ id, baseId: "palolem", name: id, blurb: "", lat, lng, durationMin, bestTime, priority: 0.9, energy: 0.3, sources: [] });
    const disco = act("silent-disco", 15.008, 74.0273, 180, "evening"); // no opening hours known
    const r = solveDays({ startDate: "2026-12-18", route: palolem, flights: fl, stays: [], activities: [act("kayaking", 15.012, 74.02, 90), act("mangroves", 15.013, 74.021, 45), disco], anchors: [{ activityId: "silent-disco", dayIndex: 1 }], pace: "balanced" as const, airportTransferMin: { arrival: 101, departure: 103 } });
    const first = r.days[0]!;
    const lunch = first.items.find((i) => i.title === "Lunch");
    const dinner = first.items.find((i) => i.title === "Dinner");
    const bagsDown = first.items.find((i) => i.type === "transfer")!;
    expect(lunch).toBeDefined();
    expect(min(lunch!.start)).toBeGreaterThanOrEqual(min(bagsDown.end));
    expect(dinner).toBeDefined();
    expect(min(dinner!.start) - min(lunch!.start)).toBeGreaterThanOrEqual(180);
    // The disco is on day 2, in the evening, and the day still has its dinner.
    const second = r.days[1]!;
    const party = second.items.find((i) => i.activityId === "silent-disco");
    expect(party).toBeDefined();
    expect(min(party!.start)).toBeGreaterThanOrEqual(18 * 60 + 30);
    expect(min(party!.end)).toBeLessThanOrEqual(23 * 60 + 30);
    expect(second.items.some((i) => i.title === "Dinner")).toBe(true);
    expect(r.unusedActivityIds).not.toContain("silent-disco");
  });

  it("says a long airport run is priced on the train or coach, not as a taxi", () => {
    // Kyoto to Kansai airport is about 75 km: a seat on the airport express, never a $37 taxi.
    const kyoto = RouteData.parse({ kind: "route", name: "Kyoto", bases: [{ id: "kyoto", name: "Kyoto", nights: 2, lat: 35.0116, lng: 135.7681, why: "" }], entryAirport: "KIX", exitAirport: "KIX", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "SFO", to: "KIX", airline: "United", departLocal: "2027-04-04T11:00", arriveLocal: "2027-04-05T15:30", durationHours: 11.5 }), leg({ from: "KIX", to: "SFO", airline: "United", departLocal: "2027-04-07T17:00", arriveLocal: "2027-04-07T10:30", durationHours: 9.5 }), 1200, "Nonstop · United");
    const r = solveDays({ startDate: "2027-04-05", route: kyoto, flights: fl, stays: [], activities: [], anchors: [], pace: "balanced" as const, partySize: 2 });
    const home = r.days.flatMap((d) => d.items).find((i) => i.type === "departure")!;
    const out = r.days.flatMap((d) => d.items).find((i) => i.id.endsWith("-to-airport"))!;
    expect(home.type).toBe("departure");
    expect(out.note).toContain("priced on the train or coach, a seat each");
    expect(out.note).not.toContain("taxi");
    expect(out.cost).toBeGreaterThan(20);
    expect(out.cost).toBeLessThan(120);
  });

  it("makes a day measurably lighter: one stop fewer than it had, and nothing the planner chose after 21:00", () => {
    // Goa, live: "make day 2 lighter" came back with the same stops and a festival ending 22:15.
    const goa = RouteData.parse({ kind: "route", name: "North Goa", bases: [{ id: "panjim", name: "Panjim", nights: 3, lat: 15.4989, lng: 73.8278, why: "" }], entryAirport: "GOX", exitAirport: "GOX", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "BOM", to: "GOX", airline: "IndiGo", departLocal: "2026-12-18T08:25", arriveLocal: "2026-12-18T09:40", durationHours: 1.3 }), leg({ from: "GOX", to: "BOM", airline: "IndiGo", departLocal: "2026-12-21T20:15", arriveLocal: "2026-12-21T21:30", durationHours: 1.3 }), 160, "Nonstop · IndiGo");
    const at = (id: string, k: number, o: Record<string, unknown> = {}): Activity => Activity.parse({ id, baseId: "panjim", name: id, blurb: "", lat: 15.4989 + k * 0.004, lng: 73.8278, durationMin: 90, bestTime: "any", priority: 0.9, energy: 0.2, sources: [], ...o });
    const pool = [at("fort", 1), at("church", 2), at("promenade", 3), at("museum", 4), at("market", 5), at("festival", 6, { bestTime: "evening", durationMin: 150, openHours: { open: "19:30", close: "23:00" } }), at("latin-quarter", 7), at("beach", 8)];
    const base = { startDate: "2026-12-18", route: goa, flights: fl, stays: [], activities: pool, anchors: [], pace: "packed" as const };
    const before = solveDays(base);
    const stopsOf = (r: typeof before, d: number): DayPlan["items"] => r.days[d]!.items.filter((i) => i.type === "activity" || i.type === "anchor");
    const had = stopsOf(before, 1).length;
    expect(had).toBeGreaterThanOrEqual(2);
    const asked = requestedHints("Make day 2 lighter", before.days, pool);
    expect(asked.maxStops).toEqual({ "1": had - 1 });
    const after = solveDays({ ...base, energyBudgetByDay: { 1: 0.35 }, ...({ maxStopsByDay: { 1: had - 1 } } as object) });
    expect(stopsOf(after, 1).length).toBeLessThanOrEqual(had - 1);
    for (const i of stopsOf(after, 1)) expect(min(i.end)).toBeLessThanOrEqual(21 * 60);
    // An evening the traveler added themselves is the exception: it stays, and stays late.
    const own = solveDays({ ...base, anchors: [{ activityId: "festival", dayIndex: 1 }], energyBudgetByDay: { 1: 0.35 }, ...({ maxStopsByDay: { 1: 1 } } as object) });
    expect(stopsOf(own, 1).map((i) => i.activityId)).toEqual(["festival"]);
  });

  it("holds an accepted find to the hour its own words give", () => {
    expect(statedStart("Geiko dance at Gion theater. Miyako Odori runs every day of April 2027 with three shows a day, each about an hour. Add the 2:30 pm show on Saturday, April 10 to your Kyoto day?")).toBe("14:30");
    expect(statedStart("The fire show starts at 21:00 on Saturdays.")).toBe("21:00");
    expect(statedStart("Doors at 7pm.")).toBe("19:00");
    // A range of hours, or no hour, fixes nothing.
    expect(statedStart("The night market runs from 6 pm to 11 pm on Saturdays.")).toBeNull();
    expect(statedStart("A sunset stroll on the beach.")).toBeNull();
    // In the solver: a one-hour show with a 12:30-17:30 window, pinned to its own 14:30.
    const kyoto = RouteData.parse({ kind: "route", name: "Kyoto", bases: [{ id: "kyoto", name: "Kyoto", nights: 3, lat: 35.0116, lng: 135.7681, why: "" }], entryAirport: "KIX", exitAirport: "KIX", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "SFO", to: "KIX", airline: "United", departLocal: "2027-04-07T11:00", arriveLocal: "2027-04-08T15:30", durationHours: 11.5 }), leg({ from: "KIX", to: "SFO", airline: "United", departLocal: "2027-04-11T17:00", arriveLocal: "2027-04-11T10:30", durationHours: 9.5 }), 1200, "Nonstop · United");
    const show = Activity.parse({ id: "geiko", baseId: "kyoto", name: "Geiko dance at Gion theater", blurb: "", lat: 35.0014, lng: 135.7755, durationMin: 60, bestTime: "any", openHours: { open: "14:30", close: "15:30" }, priority: 1, energy: 0.2, sources: [] });
    const temple = Activity.parse({ id: "kiyomizu", baseId: "kyoto", name: "Kiyomizu-dera", blurb: "", lat: 34.9949, lng: 135.785, durationMin: 120, bestTime: "any", priority: 0.9, energy: 0.3, sources: [] });
    const r = solveDays({ startDate: "2027-04-08", route: kyoto, flights: fl, stays: [], activities: [show, temple], anchors: [{ activityId: "geiko", dayIndex: 2 }], pace: "balanced" as const });
    expect(r.days[2]!.items.find((i) => i.activityId === "geiko")).toMatchObject({ start: "14:30", end: "15:30", type: "anchor" });
  });

  it("gives big sights the time they take and says so before a route with a far last base is chosen", () => {
    expect(minVisit("Colosseum")).toBe(120);
    expect(minVisit("Vatican Museums and Sistine Chapel")).toBe(180);
    expect(minVisit("Pantheon")).toBe(0);
    const rome = RouteData.parse({ kind: "route", name: "Rome", bases: [{ id: "rome", name: "Rome", nights: 2, lat: 41.9028, lng: 12.4964, why: "" }], entryAirport: "FCO", exitAirport: "FCO", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "LHR", to: "FCO", airline: "British Airways", departLocal: "2026-12-11T09:55", arriveLocal: "2026-12-11T13:25", durationHours: 2.5 }), leg({ from: "FCO", to: "LHR", airline: "British Airways", departLocal: "2026-12-13T15:40", arriveLocal: "2026-12-13T17:30", durationHours: 2.8 }), 230, "Nonstop · British Airways");
    const sight = (id: string, name: string, lat: number, lng: number, durationMin: number): Activity => Activity.parse({ id, baseId: "rome", name, blurb: "", lat, lng, durationMin, bestTime: "any", priority: 0.95, energy: 0.3, sources: [] });
    const r = solveDays({ startDate: "2026-12-11", route: rome, flights: fl, stays: [], activities: [sight("colosseum", "Colosseum", 41.8902, 12.4922, 90), sight("pantheon", "Pantheon", 41.8986, 12.4769, 45), sight("vatican", "Vatican Museums", 41.9065, 12.4536, 150)], anchors: [], pin: [{ activityId: "colosseum", dayIndex: 1 }, { activityId: "pantheon", dayIndex: 1 }, { activityId: "vatican", dayIndex: 1 }], pace: "packed" as const });
    const day = r.days[1]!.items;
    const of = (id: string): DayPlan["items"][number] => day.find((i) => i.activityId === id)!;
    expect(min(of("colosseum").end) - min(of("colosseum").start)).toBe(120);
    expect(min(of("vatican").end) - min(of("vatican").start)).toBe(180);
    // Each hop leaves the minutes the distance needs (the live plan had 15 minutes from the Pantheon to the Vatican).
    const stops = day.filter((i) => i.type === "activity");
    for (let k = 1; k < stops.length; k++) expect(min(stops[k]!.start) - min(stops[k - 1]!.end)).toBeGreaterThanOrEqual(stops[k]!.travelMinFromPrev ?? 0);
    expect(stops.every((i) => (i.travelMinFromPrev ?? 0) >= 12)).toBe(true);
    // No more than two big ones (two hours or more) begin before 14:00.
    expect(stops.filter((i) => min(i.end) - min(i.start) >= 120 && min(i.start) < 14 * 60).length).toBeLessThanOrEqual(2);
    // The last day: a 15:40 short flight means a meal before leaving, check-out, the ride, the airport over two hours ahead.
    const last = r.days[2]!.items;
    expect(last.some((i) => i.type === "meal")).toBe(true); // the live plan had none: "Depart from FCO" and nothing else
    // (Leaving the stay before lunch for a mid-afternoon flight: lunch is at the airport, on the plan, not left to chance.)
    expect(last.map((i) => i.id).slice(-4)).toEqual(["d2-checkout", "d2-to-airport", "d2-airport-meal", "d2-departure"]);
    expect(last.find((i) => i.id === "d2-airport-meal")?.title).toBe("Lunch at the airport");
    expect(15 * 60 + 40 - min(last.find((i) => i.id === "d2-to-airport")!.end)).toBeGreaterThanOrEqual(120);
    for (const i of last.filter((x) => (x.type === "activity" || x.type === "meal") && x.id !== "d2-airport-meal")) expect(min(i.end)).toBeLessThanOrEqual(min(last.find((x) => x.id === "d2-to-airport")!.start) - 15);

    expect(longExitNote("Kinosaki Onsen", "KIX", 235)).toBe("Kinosaki Onsen is about 4 h from KIX: on the day you fly home you leave for the airport 7 h before the flight. Ending the trip one night nearer the airport makes that day easier.");
  });

  it("gives a dawn flight a meal at the airport, since nothing is open before the ride", () => {
    const goa = RouteData.parse({ kind: "route", name: "South Goa", bases: [{ id: "palolem", name: "Palolem", nights: 2, lat: 15.0115, lng: 74.0229, why: "" }], entryAirport: "GOI", exitAirport: "GOI", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "BOM", to: "GOI", airline: "IndiGo", departLocal: "2026-12-18T11:25", arriveLocal: "2026-12-18T12:40", durationHours: 1.3 }), leg({ from: "GOI", to: "BOM", airline: "IndiGo", departLocal: "2026-12-20T06:15", arriveLocal: "2026-12-20T07:30", durationHours: 1.3 }), 160, "Nonstop · IndiGo");
    const r = solveDays({ startDate: "2026-12-18", route: goa, flights: fl, stays: [], activities: [], anchors: [], pace: "balanced" as const, airportTransferMin: { arrival: 101, departure: 103 } });
    const last = r.days[2]!.items;
    expect(last.map((i) => i.id)).toEqual(["d2-checkout", "d2-to-airport", "d2-airport-meal", "d2-departure"]);
    const meal = last.find((i) => i.id === "d2-airport-meal")!;
    expect(meal).toMatchObject({ type: "meal", title: "Breakfast at the airport" });
    for (let k = 1; k < last.length; k++) expect(min(last[k]!.start)).toBeGreaterThanOrEqual(min(last[k - 1]!.end));
    expect(min(meal.end)).toBeLessThanOrEqual(6 * 60 + 15);
  });

  it("after the tables are chosen, gives every hop its minutes and moves a dinner that could not be reached later", () => {
    const it0 = (id: string, type: DayPlan["items"][number]["type"], title: string, start: string, end: string, at: { lat: number; lng: number } | null): DayPlan["items"][number] => ({ id, type, title, start, end, activityId: type === "activity" ? id : null, placeId: null, lat: at?.lat ?? null, lng: at?.lng ?? null, travelMinFromPrev: null, note: null, cost: null });
    const safari = { lat: -8.585, lng: 115.343 };
    const sanur = { lat: -8.6783, lng: 115.2636 };
    // Bali, live: the safari ends 18:15 an hour's drive from Sanur and dinner in Sanur was at 18:35.
    const day = settleDay([it0("lunch", "meal", "Lunch · Warung", "12:00", "13:00", sanur), it0("safari", "activity", "Taman Safari", "14:15", "18:15", safari), it0("dinner", "meal", "Dinner · Kayumanis", "18:35", "19:35", sanur)]);
    const dinner = day[2]!;
    expect(dinner.travelMinFromPrev).toBeGreaterThanOrEqual(30);
    expect(min(dinner.start)).toBeGreaterThanOrEqual(min("18:15") + (dinner.travelMinFromPrev ?? 0));
    expect(min(dinner.start)).toBeLessThanOrEqual(LATEST_MEAL_START.dinner!);
    expect(min(dinner.end) - min(dinner.start)).toBe(60);
    expect(day[1]!.travelMinFromPrev).toBeGreaterThanOrEqual(30); // and the way out to the safari after lunch is known too
    // A table two streets from the stop is a walk of minutes and nothing moves.
    const near = settleDay([it0("museum", "activity", "Museum", "10:00", "12:00", sanur), it0("lunch", "meal", "Lunch · Next door", "12:15", "13:15", { lat: sanur.lat + 0.002, lng: sanur.lng })]);
    expect(near[1]).toMatchObject({ start: "12:15", travelMinFromPrev: 3 });
    // A ride that is a line of its own already is the travel.
    const rode = settleDay([it0("a", "activity", "Temple", "09:00", "10:00", sanur), it0("ride", "transfer", "Ride to Taman Safari", "10:00", "10:40", null), it0("safari", "activity", "Taman Safari", "10:40", "13:00", safari)]);
    expect(rode[2]!.travelMinFromPrev).toBeNull();
  });

  it("spreads a thin pool over the days instead of leaving a full day blank", () => {
    // Bali, live: twelve things for seven nights were packed three to a day, leaving one day with only its meals.
    const sanur = RouteData.parse({ kind: "route", name: "Sanur", bases: [{ id: "sanur", name: "Sanur", nights: 5, lat: -8.6783, lng: 115.2636, why: "" }], entryAirport: "DPS", exitAirport: "DPS", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "SYD", to: "DPS", airline: "Jetstar", departLocal: "2027-07-03T06:00", arriveLocal: "2027-07-03T10:45", durationHours: 6.5 }), leg({ from: "DPS", to: "SYD", airline: "Jetstar", departLocal: "2027-07-08T13:00", arriveLocal: "2027-07-08T21:00", durationHours: 6 }), 2100, "Nonstop · Jetstar");
    const at = (id: string, k: number): Activity => Activity.parse({ id, baseId: "sanur", name: id, blurb: "", lat: -8.6783 + k * 0.003, lng: 115.2636, durationMin: 90, bestTime: "any", priority: 0.9 - k * 0.05, energy: 0.2, sources: [] });
    const pool = [at("beach", 0), at("turtles", 1), at("garden", 2), at("market", 3), at("harbour", 4), at("playground", 5), at("temple", 6)];
    const r = solveDays({ startDate: "2027-07-03", route: sanur, flights: fl, stays: [], activities: pool, anchors: [], pace: "relaxed" as const, ...({ dayStartMin: 9 * 60 } as object) });
    const counts = r.days.map((d) => d.items.filter((i) => i.type === "activity").length);
    // Four full days (2 to 5) share what there is: none is blank while another has three.
    const full = counts.slice(1, 5);
    expect(Math.min(...full)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...full) - Math.min(...full)).toBeLessThanOrEqual(1);
    expect(r.unusedActivityIds).toEqual([]);
    for (const d of r.days) expect(d.items.filter((i) => i.type === "free").length).toBeLessThanOrEqual(1);
  });

  it("times and prices a move between bases as the journey it is", () => {
    const km = (a: [number, number], b: [number, number]): number => { const r = (x: number): number => (x * Math.PI) / 180; const h = Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2; return 6371 * 2 * Math.asin(Math.sqrt(h)); };
    const tokyoKyoto = intercity(km([35.6812, 139.7671], [35.0116, 135.7681]), "JP", 2);
    expect(tokyoKyoto.mode).toBe("fast train");
    expect(tokyoKyoto.minutes).toBeGreaterThanOrEqual(135); // 2 h 15
    expect(tokyoKyoto.minutes).toBeLessThanOrEqual(165); // 2 h 45
    expect(tokyoKyoto.cost).toBeGreaterThan(150); // two seats on the Shinkansen, not $330
    expect(tokyoKyoto.cost).toBeLessThan(230);
    const romeFlorence = intercity(km([41.9028, 12.4964], [43.7696, 11.2558]), "IT", 1);
    expect(romeFlorence.mode).toBe("fast train");
    expect(romeFlorence.minutes).toBeGreaterThanOrEqual(90);
    expect(romeFlorence.minutes).toBeLessThanOrEqual(120);
    const hanoiDaNang = intercity(km([21.0278, 105.8342], [16.0544, 108.2022]), "VN", 1);
    expect(hanoiDaNang.mode).toBe("flight");
    expect(hanoiDaNang.minutes).toBeGreaterThanOrEqual(180);
    expect(hanoiDaNang.minutes).toBeLessThanOrEqual(240);
    expect(hanoiDaNang.cost).toBeGreaterThan(40);
    expect(hanoiDaNang.cost).toBeLessThan(110);
    // No fast rail and not far: a train or a coach at road speed.
    expect(intercity(120, "VN", 1).mode).toBe("train or coach");
    expect(intercity(120, "VN", 1).minutes).toBeGreaterThanOrEqual(120);
  });

  it("puts the ride before the first thing out there, drops a table the day no longer passes, and names a meal nobody found a table for", () => {
    const it1 = (id: string, type: DayPlan["items"][number]["type"], title: string, start: string, end: string, at: { lat: number; lng: number } | null, extra: Partial<DayPlan["items"][number]> = {}): DayPlan["items"][number] => ({ id, type, title, start, end, activityId: type === "activity" ? id : null, placeId: null, lat: at?.lat ?? null, lng: at?.lng ?? null, travelMinFromPrev: null, note: null, cost: null, ...extra });
    const ashvem = { lat: 15.6427, lng: 73.7172 };
    const panjim = { lat: 15.4989, lng: 73.8278 };
    // Goa, live: "Lunch at Hari Cafe, Ashvem Beach 12:00" and then "Ride to Ashvem Beach 13:15".
    const fixed = rideFirst([it1("lunch", "meal", "Lunch · Hari Cafe", "12:00", "13:00", { lat: ashvem.lat + 0.001, lng: ashvem.lng }), it1("ride", "transfer", "Ride to Ashvem Beach", "13:15", "14:00", null, { cost: 9 }), it1("beach", "activity", "Ashvem Beach", "14:00", "17:00", ashvem)]);
    expect(fixed.map((i) => i.title)).toEqual(["Ride to Ashvem Beach", "Lunch · Hari Cafe", "Ashvem Beach"]);
    expect(min(fixed[0]!.end) - min(fixed[0]!.start)).toBe(45);
    expect(fixed[0]!.cost).toBe(9);
    expect(min(fixed[1]!.start)).toBeGreaterThanOrEqual(min(fixed[0]!.end));
    expect(min(fixed[2]!.start)).toBeGreaterThanOrEqual(min(fixed[1]!.end));
    // A lunch in town before a ride out of town is left alone.
    const inTown = [it1("lunch", "meal", "Lunch · Ritz Classic", "12:00", "13:00", panjim), it1("ride", "transfer", "Ride to Ashvem Beach", "13:15", "14:00", null), it1("beach", "activity", "Ashvem Beach", "14:00", "17:00", ashvem)];
    expect(rideFirst(inTown).map((i) => i.title)).toEqual(inTown.map((i) => i.title));

    // Bali, live: lunch at the safari park's restaurant on a day that no longer goes to the safari park.
    const pick = (id: string, name: string, at: { lat: number; lng: number }): DiningPick => ({ id, dayIndex: 0, meal: "lunch", name, placeId: `p-${id}`, lat: at.lat, lng: at.lng, dish: null, why: "", priceLevel: "$$", estCost: 30, needsBooking: false, rating: 4.5, photos: [], sources: [] });
    const sanur = { lat: -8.6783, lng: 115.2636 };
    const safari = { lat: -8.585, lng: 115.343 };
    const day: DayPlan = { index: 0, date: "2027-07-04", baseId: "sanur", title: "", summary: "", items: [it1("beach", "activity", "Karang Beach", "09:00", "11:30", sanur), it1("l", "meal", "Lunch", "12:00", "13:00", null), it1("garden", "activity", "Big Garden Corner", "13:30", "15:00", { lat: sanur.lat + 0.005, lng: sanur.lng })] };
    expect(reachablePicks([day], [pick("tsavo", "Tsavo Lion Restaurant", safari)])).toEqual([]);
    expect(reachablePicks([day], [pick("near", "Warung Coconut Tree", { lat: sanur.lat + 0.002, lng: sanur.lng })]).map((x) => x.id)).toEqual(["near"]);
    const merged = mergeDining([day], [pick("tsavo", "Tsavo Lion Restaurant", safari)]);
    expect(merged[0]!.items[1]!.title).toBe("Lunch near Karang Beach: your pick");
    expect(merged[0]!.items[1]!.note).toContain("No table was found");
    // Breakfast and a named meal are left as they are.
    expect(labelOpenMeals([it1("b", "meal", "Breakfast", "08:00", "08:45", null), it1("d", "meal", "Dinner · Soul Curry", "19:00", "20:00", panjim, { placeId: "x" })]).map((i) => i.title)).toEqual(["Breakfast", "Dinner · Soul Curry"]);
  });

  it("finds in code what must stop a lock: the wrong airport, an overlap, a day outside the dates; and says a total is partial", () => {
    const it2 = (id: string, type: DayPlan["items"][number]["type"], title: string, start: string, end: string): DayPlan["items"][number] => ({ id, type, title, start, end, activityId: null, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null });
    const days: DayPlan[] = [
      { index: 0, date: "2026-12-18", baseId: "panjim", title: "", summary: "", items: [it2("a", "arrival", "Arrive at GOI", "13:40", "14:40"), it2("d0", "meal", "Dinner · Soul Curry", "19:00", "20:00")] },
      { index: 1, date: "2026-12-21", baseId: "panjim", title: "", summary: "", items: [it2("l", "meal", "Lunch · Ritz Classic", "12:15", "13:15"), it2("o", "transfer", "Check out and collect your bags", "18:05", "18:20"), it2("r", "transfer", "Transfer to GOI airport", "18:20", "19:25"), it2("dep", "departure", "Depart from GOI", "19:25", "21:40")] },
    ];
    // Goa, live: the flight home leaves from Mopa (GOX); the plan drives to Dabolim (GOI).
    const fl = flight(leg({ from: "BOM", to: "GOI", airline: "Air India Express", departLocal: "2026-12-18T12:30", arriveLocal: "2026-12-18T13:40", durationHours: 1.2 }), leg({ from: "GOX", to: "BOM", airline: "IndiGo", departLocal: "2026-12-21T21:40", arriveLocal: "2026-12-21T23:00", durationHours: 1.3 }), 260, "Nonstop");
    const dates = { start: "2026-12-18", end: "2026-12-21" };
    const found = faultsOf(days, fl, dates, true);
    expect(found.map((f) => `${f.id}:${f.severity}`)).toEqual(["code:airports:blocker"]);
    expect(found[0]!.detail).toContain("leaves from GOX");
    expect(found[0]!.fix?.instruction).toContain("leaving from GOX");
    // With the plan built around GOX there is nothing to block.
    const right = days.map((d) => ({ ...d, items: d.items.map((i) => ({ ...i, title: i.type === "arrival" ? i.title : i.title.replace("GOI", "GOX") })) }));
    expect(faultsOf(right, fl, dates, true)).toEqual([]);
    // Two things at once; a day after the trip ends; a meal marked as the traveler's own pick.
    const clash = right.map((d) => (d.index === 0 ? { ...d, items: [...d.items, it2("x", "activity", "Dona Paula", "19:30", "20:30")] } : d));
    expect(faultsOf(clash, fl, dates, true).map((f) => f.id)).toEqual(["code:overlap"]);
    expect(faultsOf(right.map((d) => (d.index === 1 ? { ...d, date: "2026-12-22" } : d)), fl, dates, true).map((f) => `${f.id}:${f.severity}`)).toEqual(["code:dates:blocker"]);
    const open = right.map((d) => (d.index === 0 ? { ...d, items: d.items.map((i) => (i.id === "d0" ? { ...i, title: "Dinner near Ashvem Beach: your pick" } : i)) } : d));
    // One meal left as "your pick" out of a handful is more than a tenth of them: a fault of the plan, until dining has been looked at again.
    expect(faultsOf(open, fl, dates, true).map((f) => `${f.id}:${f.severity}`)).toEqual(["code:open-meal:blocker"]);
    expect(faultsOf(open, fl, dates, true, { lookedAgain: true }).map((f) => `${f.id}:${f.severity}`)).toEqual(["code:open-meal:warning"]);
    const bare = right.map((d) => (d.index === 0 ? { ...d, items: d.items.map((i) => (i.id === "d0" ? { ...i, title: "Dinner" } : i)) } : d));
    expect(faultsOf(bare, fl, dates, true).map((f) => `${f.id}:${f.severity}`)).toEqual(["code:bare-meal:blocker"]);
    expect(faultsOf(bare, fl, dates, false)).toEqual([]); // before dining is decided a plain "Dinner" is simply not chosen yet

    expect(totalText("$774", 5)).toBe("$774 plus 5 tickets not priced");
    expect(totalText("$774", 1)).toBe("$774 plus 1 ticket not priced");
    expect(totalText("$774", 0)).toBe("$774 all in");
  });

  it("offers three concrete ranges when the traveler named only a month", () => {
    const chips = rangeChips("2027-02", "2026-11-21", 4);
    expect(chips.map((c) => c.label)).toEqual(["Feb 1–5 (early)", "Feb 15–19 (mid)", "Feb 22–26 (late)"]);
    expect(chips.map((c) => c.value)).toEqual(["2027-02-01..2027-02-05", "2027-02-15..2027-02-19", "2027-02-22..2027-02-26"]);
    // A weekend starts on a Friday.
    expect(rangeChips("2027-03", "2026-11-21", 2).map((c) => c.value)).toEqual(["2027-03-05..2027-03-07", "2027-03-12..2027-03-14", "2027-03-26..2027-03-28"]);
    // "Late February" by itself defaults to the last full week.
    expect(defaultStartForMonth("2027-02", "2026-11-21", 4, "late February")).toBe("2027-02-22");
  });

  it("keeps the day of landing realistic: rest after a long flight, and an evening arrival is check-in, dinner and one short stop at most", () => {
    const hoiAn = RouteData.parse({ kind: "route", name: "Hoi An", bases: [{ id: "hoi-an", name: "Hoi An", nights: 3, lat: 15.8801, lng: 108.338, why: "" }], entryAirport: "DAD", exitAirport: "DAD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const act = (id: string, durationMin: number, o: Record<string, unknown> = {}): Activity => Activity.parse({ id, baseId: "hoi-an", name: id, blurb: "Paper lanterns set afloat from a rowing boat. Go just after dark. Bring small notes.", lat: 15.877, lng: 108.328, durationMin, bestTime: "any", priority: 0.9, energy: 0.1, sources: [], ...o });
    const home = leg({ from: "DAD", to: "JFK", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-25T13:00", arriveLocal: "2027-02-25T22:30", durationHours: 22 });
    // Vietnam, live: landed 17:40 after a day in the air, and the lantern boat was five minutes after reaching the hotel.
    const evening = flight(leg({ from: "JFK", to: "DAD", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-21T17:00", arriveLocal: "2027-02-22T17:40", durationHours: 24 }), home, 1100, "1 stop");
    const boat = act("lantern-boat", 45, { bestTime: "evening", openHours: { open: "17:30", close: "21:30" } });
    const pool = [boat, act("old-town", 150), act("market", 60)];
    const late = solveDays({ startDate: "2027-02-22", route: hoiAn, flights: evening, stays: [], activities: pool, anchors: [], pace: "packed" as const });
    const first = late.days[0]!;
    const atStay = min(first.items.find((i) => i.type === "transfer")!.end);
    const stops = first.items.filter((i) => i.type === "activity" || i.type === "anchor");
    expect(stops.length).toBeLessThanOrEqual(1);
    for (const st of stops) {
      expect(min(st.start)).toBeGreaterThanOrEqual(atStay + 150);
      expect(min(st.end)).toBeLessThanOrEqual(21 * 60);
      expect(min(st.end) - min(st.start)).toBeLessThanOrEqual(45);
    }
    expect(late.unusedActivityIds).toEqual([]); // what did not go on the first evening is on another day
    // A morning landing after the same flight: nothing for two and a half hours after the stay, nothing past 21:00.
    const morning = flight(leg({ from: "JFK", to: "DAD", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-21T00:50", arriveLocal: "2027-02-22T10:40", durationHours: 21.8 }), home, 1100, "1 stop");
    const day = solveDays({ startDate: "2027-02-22", route: hoiAn, flights: morning, stays: [], activities: pool, anchors: [], pace: "packed" as const }).days[0]!;
    const reached = min(day.items.find((i) => i.type === "transfer")!.end);
    for (const st of day.items.filter((i) => i.type === "activity")) {
      expect(min(st.start)).toBeGreaterThanOrEqual(reached + 150);
      expect(min(st.end)).toBeLessThanOrEqual(21 * 60);
    }
    // Every stop says what you do there, in the curator's own words.
    const any = late.days.flatMap((d) => d.items).find((i) => i.type === "activity")!;
    expect(any.description).toBe("Paper lanterns set afloat from a rowing boat. Go just after dark. Bring small notes.");
  });

  it("checks every change request against the plan that came back, and never keeps a summary that contradicts the times", () => {
    const it3 = (id: string, start: string, end: string): DayPlan["items"][number] => ({ id, type: "activity", title: id, start, end, activityId: id, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null });
    const day = (index: number, ids: string[], summary = ""): DayPlan => ({ index, date: "2027-05-14", baseId: "lisbon", title: "", summary, items: ids.map((id, k) => it3(id, `${String(9 + k * 2).padStart(2, "0")}:00`, `${String(10 + k * 2).padStart(2, "0")}:30`)) });
    const pool = [{ id: "jeronimos", name: "Jerónimos Monastery" }, { id: "hilltop", name: "Hill Top" }, { id: "castle", name: "Castelo de São Jorge" }];
    const before = [day(0, ["castle", "hilltop"]), day(1, ["jeronimos"])];
    // Lisbon and Goa, live: "move Jerónimos to day 1" and "remove Hill Top" came back unchanged and nobody said so.
    const asked = requestedHints("Move Jerónimos Monastery to day 1; remove Hill Top; make day 1 lighter", before, pool);
    expect(asked).toMatchObject({ drop: ["hilltop"], pin: [{ activityId: "jeronimos", dayIndex: 0 }], maxStops: { "0": 1 } });
    expect(unmet(asked, before, [day(0, ["jeronimos"]), day(1, ["castle"])], pool)).toEqual([]);
    const ignored = unmet(asked, before, before, pool);
    expect(ignored).toHaveLength(3);
    expect(ignored[0]).toContain("Jerónimos Monastery could not go on day 1");
    expect(ignored[1]).toBe("Hill Top is still on the plan");
    expect(ignored[2]).toContain("day 1 still has 2 stops");

    // Bali, live: the summary said dinner at 19:40 after the day had been re-timed.
    const told = truthful([{ ...day(0, ["castle"]), summary: "Castle at 9:00, then dinner back in town at 19:40." }]);
    expect(told[0]!.summary).toBe("Morning: castle.");
    const fine = truthful([{ ...day(0, ["castle"]), summary: "Castle at 9:00 before the crowds." }]);
    expect(fine[0]!.summary).toBe("Castle at 9:00 before the crowds.");
  });

  it("titles the trip after the places the chosen route really goes to", () => {
    expect(headForRoute("Rome and Barcelona", ["Barcelona"])).toBe("Barcelona");
    expect(headForRoute("Rome and Barcelona", ["Rome", "Barcelona"])).toBe("Rome and Barcelona");
    expect(headForRoute("Tokyo, Kyoto & Osaka", ["Tokyo", "Kyoto"])).toBe("Tokyo and Kyoto");
    // One place asked for, or a country: the title is left as the traveler said it.
    expect(headForRoute("Vietnam", ["Hoi An", "Da Nang"])).toBe("Vietnam");
    expect(headForRoute("Lisbon", ["Lisbon"])).toBe("Lisbon");
    expect(headForRoute("Japan and Korea", ["Tokyo", "Kyoto"])).toBe("Japan and Korea");
  });

  it("dines before an evening show where the country eats late, never after it at eleven at night", () => {
    // Barcelona, live: the Magic Fountain at 21:00 and dinner at 22:15-23:15.
    const bcn = RouteData.parse({ kind: "route", name: "Barcelona", bases: [{ id: "barcelona", name: "Barcelona", nights: 2, lat: 41.3874, lng: 2.1686, why: "" }], entryAirport: "BCN", exitAirport: "BCN", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const hop = flight(leg({ from: "LHR", to: "BCN", airline: "Vueling", departLocal: "2026-12-11T09:55", arriveLocal: "2026-12-11T13:10", durationHours: 2.3 }), leg({ from: "BCN", to: "LHR", airline: "Vueling", departLocal: "2026-12-13T20:50", arriveLocal: "2026-12-13T22:05", durationHours: 2.3 }), 230, "Nonstop · Vueling");
    const fountain = Activity.parse({ id: "magic-fountain", baseId: "barcelona", name: "Magic Fountain of Montjuïc", blurb: "", lat: 41.3712, lng: 2.1517, durationMin: 60, bestTime: "evening", openHours: { open: "21:00", close: "22:00" }, priority: 0.9, energy: 0.2, sources: [] });
    const r = solveDays({ startDate: "2026-12-11", route: bcn, flights: hop, stays: [], activities: [fountain], anchors: [], pin: [{ activityId: "magic-fountain", dayIndex: 0 }], pace: "balanced" as const, ...({ lunchStartMin: 13 * 60 + 30, dinnerStartMin: 20 * 60 + 30 } as object) });
    const day = r.days[0]!;
    const show = day.items.find((i) => i.activityId === "magic-fountain");
    const dinner = day.items.find((i) => i.title === "Dinner");
    expect(show?.start).toBe("21:00");
    expect(dinner).toBeDefined();
    expect(min(dinner!.end)).toBeLessThanOrEqual(min(show!.start));
    expect(min(dinner!.start)).toBeGreaterThanOrEqual(19 * 60 + 15);
    // And no meal anywhere ends after 23:00.
    for (const d of r.days) for (const i of d.items.filter((x) => x.type === "meal")) expect(min(i.end)).toBeLessThanOrEqual(23 * 60);
  });

  it("leaves the whole ride back before dinner after a sunset far out of town", () => {
    // Bali, live: Tanah Lot at sunset, 17 km from the stay, and dinner 40 minutes later was booked out there.
    const sanur = RouteData.parse({ kind: "route", name: "Sanur", bases: [{ id: "sanur", name: "Sanur", nights: 3, lat: -8.6783, lng: 115.2636, why: "" }], entryAirport: "DPS", exitAirport: "DPS", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "SYD", to: "DPS", airline: "Jetstar", departLocal: "2027-07-03T10:00", arriveLocal: "2027-07-03T15:00", durationHours: 7 }), leg({ from: "DPS", to: "SYD", airline: "Jetstar", departLocal: "2027-07-06T15:00", arriveLocal: "2027-07-06T23:00", durationHours: 6 }), 2100, "Nonstop · Jetstar");
    const tanahLot = Activity.parse({ id: "tanah-lot", baseId: "sanur", name: "Tanah Lot", blurb: "", lat: -8.6212, lng: 115.0868, durationMin: 90, bestTime: "sunset", priority: 0.95, energy: 0.3, sources: [] });
    const travel = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => Math.round(Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180)) / 30 * 60 + 5);
    const r = solveDays({ startDate: "2027-07-03", route: sanur, flights: fl, stays: [], activities: [tanahLot], anchors: [], pin: [{ activityId: "tanah-lot", dayIndex: 1 }], pace: "relaxed" as const, travelMinutes: travel } as never);
    const day = r.days[1]!;
    const sunset = day.items.find((i) => i.activityId === "tanah-lot")!;
    const dinner = day.items.find((i) => i.title === "Dinner")!;
    expect(sunset).toBeDefined();
    expect(dinner).toBeDefined();
    const ride = travel({ lat: -8.6212, lng: 115.0868 }, { lat: -8.6783, lng: 115.2636 });
    expect(ride).toBeGreaterThan(40);
    expect(min(dinner.start) - min(sunset.end)).toBeGreaterThanOrEqual(Math.min(75, ride - 5));
  });

  it("keeps an early dinner before a late flight home when lunch ended two hours or more before it", () => {
    // Goa, last day: beaches run lunch to 13:20-14:20, the car for a 21:40 flight leaves at 18:10. Dinner is at about 16:35.
    const goa = RouteData.parse({ kind: "route", name: "North Goa", bases: [{ id: "vagator", name: "Vagator", nights: 3, lat: 15.5932, lng: 73.7525, why: "" }], entryAirport: "GOX", exitAirport: "GOX", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "BOM", to: "GOX", airline: "Air India Express", departLocal: "2026-12-18T05:35", arriveLocal: "2026-12-18T06:50", durationHours: 1.3 }), leg({ from: "GOX", to: "BOM", airline: "Air India Express", departLocal: "2026-12-21T21:40", arriveLocal: "2026-12-21T23:00", durationHours: 1.3 }), 173, "Nonstop · Air India Express");
    const beach = (id: string, lat: number, lng: number, durationMin: number): Activity => Activity.parse({ id, baseId: "vagator", name: id, blurb: "", lat, lng, durationMin, bestTime: "any", priority: 0.9, energy: 0.3, sources: [] });
    const r = solveDays({ startDate: "2026-12-18", route: goa, flights: fl, stays: [], activities: [beach("dream-beach", 15.602, 73.737, 90), beach("ashvem", 15.642, 73.716, 180), beach("chapora-fort", 15.606, 73.736, 75)], anchors: [], pin: [{ activityId: "dream-beach", dayIndex: 3 }, { activityId: "ashvem", dayIndex: 3 }, { activityId: "chapora-fort", dayIndex: 3 }], pace: "balanced" as const, airportTransferMin: { arrival: 59, departure: 53 } });
    const last = r.days[3]!;
    const lunch = last.items.find((i) => i.title === "Lunch");
    const dinner = last.items.find((i) => i.title === "Dinner");
    const leaving = last.items.find((i) => i.type === "departure")!;
    expect(lunch).toBeDefined();
    expect(dinner).toBeDefined();
    expect(min(dinner!.start) - min(lunch!.end)).toBeGreaterThanOrEqual(120);
    expect(min(dinner!.end)).toBeLessThanOrEqual(min(leaving.start));
  });

  it("does not serve an early dinner an hour after a late lunch on the day of the flight home", () => {
    const bcn = RouteData.parse({ kind: "route", name: "Barcelona", bases: [{ id: "barcelona", name: "Barcelona", nights: 2, lat: 41.3874, lng: 2.1686, why: "" }], entryAirport: "BCN", exitAirport: "BCN", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const hop = flight(leg({ from: "LHR", to: "BCN", airline: "Vueling", departLocal: "2026-12-11T09:55", arriveLocal: "2026-12-11T13:10", durationHours: 2.3 }), leg({ from: "BCN", to: "LHR", airline: "Vueling", departLocal: "2026-12-13T20:50", arriveLocal: "2026-12-13T22:05", durationHours: 2.3 }), 130, "Nonstop · Vueling");
    const sightAt = (id: string, lng: number): Activity => Activity.parse({ id, baseId: "barcelona", name: id, blurb: "", lat: 41.385, lng, durationMin: 90, bestTime: "any", priority: 0.8, energy: 0.3, sources: [] });
    const r = solveDays({ startDate: "2026-12-11", route: bcn, flights: hop, stays: [], activities: [sightAt("palau", 2.174), sightAt("picasso", 2.181), sightAt("beach", 2.19)], anchors: [], pace: "packed" as const, ...({ lunchStartMin: 13 * 60 + 30, dinnerStartMin: 20 * 60 + 30 } as object) });
    const last = r.days[2]!;
    const lunch = last.items.find((i) => i.title === "Lunch");
    const dinner = last.items.find((i) => i.title === "Dinner");
    if (lunch && dinner) expect(min(dinner.start) - min(lunch.end)).toBeGreaterThanOrEqual(120);
    expect(last.items.filter((i) => i.type === "meal").length).toBeGreaterThanOrEqual(1);
  });

  it("a summary that names a particular place the day does not have is caught even when one of its words is common", () => {
    const day: DayPlan = { index: 0, date: "2026-12-11", baseId: "barcelona", title: "Arrival", summary: "", items: [{ id: "d0-arrival", type: "arrival", title: "Arrive at BCN", start: "13:10", end: "14:10", activityId: null, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null }] };
    expect(summaryHolds("You land at 13:10, then walk over to Carrer Montcada for the Picasso Museum later in the afternoon.", day, ["Picasso Museum Barcelona", "Sagrada Familia"])).toBe(false);
    expect(summaryHolds("You land at 13:10 and settle in; the old town is close if you want a stroll.", day, ["Picasso Museum Barcelona", "Gothic Quarter old town walk"])).toBe(true);
  });
});
