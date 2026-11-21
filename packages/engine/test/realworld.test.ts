import { describe, expect, it } from "vitest";
import { Brief, RouteData } from "@trip/protocol";
import { Activity } from "@trip/protocol";
import type { DayPlan, DiningPick, FlightData, StayData } from "@trip/protocol";
import { solveArgs } from "../src/algos/fixtures";
import { mergeDining } from "../src/algos/meals";
import { solveDays } from "../src/algos/solver";
import { buildPacking } from "../src/algos/dossier";
import { countryName, normalizeBrief } from "../src/brief";
import { sameThing, stayBand } from "../src/context";
import { defaultStartForMonth, monthChips, monthFromHint } from "../src/dates";
import { describeDay, summaryHolds } from "../src/days";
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
    expect(r.days[2]!.items.at(-1)?.note).toContain("have the stay hold your bags");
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

  it("a full day with nothing fixed reads as a day off", () => {
    const r = solveDays({ startDate: "2027-05-14", route: lisbon, flights: redEye, stays: [], activities: [], anchors: [], pace: "relaxed" as const });
    expect(r.days[1]!.items.map((i) => i.type)).toEqual(["free", "meal", "free", "meal"]);
  });

  it("a move between far-apart bases is timed as the train or flight it is, not as a drive at city speed", () => {
    const japan = route([{ id: "tokyo", name: "Tokyo", nights: 2, lat: 35.6812, lng: 139.7671 }, { id: "kyoto", name: "Kyoto", nights: 2, lat: 35.0116, lng: 135.7681 }], "HND", "KIX");
    const r = solveDays({ startDate: "2027-04-05", route: japan, flights: null, stays: [], activities: [], anchors: [], pace: "moderate" as const });
    const move = r.days[2]!.items.find((i) => i.type === "transfer")!;
    expect(min(move.end) - min(move.start)).toBeLessThan(5 * 60); // about 370 km: under five hours door to door, not fifteen
    expect(move.note).toContain("By train or road");
    const twoCities = route([{ id: "rome", name: "Rome", nights: 2, lat: 41.9028, lng: 12.4964 }, { id: "barcelona", name: "Barcelona", nights: 1, lat: 41.3874, lng: 2.1686 }], "FCO", "BCN");
    const hop = solveDays({ startDate: "2026-12-11", route: twoCities, flights: null, stays: [], activities: [], anchors: [], pace: "moderate" as const }).days[2]!.items.find((i) => i.type === "transfer")!;
    expect(hop.note).toContain("This is a flight (book it separately)");
    expect(min(hop.end)).toBeLessThanOrEqual(15 * 60); // in Barcelona by mid-afternoon, with an evening left
    expect(hop.cost).toBeGreaterThan(0);
  });
});
