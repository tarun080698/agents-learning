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
import { describeDay, keepRide, requestedHints, summaryHolds, titleDay, withGroupCosts, withRequested } from "../src/days";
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

  it("prices the ride to a stop out of town into that stop, and says so, so the total is not silent about it", () => {
    const hoiAn = RouteData.parse({ kind: "route", name: "Hoi An", bases: [{ id: "hoi-an", name: "Hoi An", nights: 3, lat: 15.8801, lng: 108.338, why: "" }], entryAirport: "DAD", exitAirport: "DAD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const longHaul = flight(leg({ from: "JFK", to: "DAD", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-21T00:50", arriveLocal: "2027-02-22T10:40", durationHours: 21.8 }), leg({ from: "DAD", to: "JFK", via: ["ICN"], airline: "Korean Air", departLocal: "2027-02-25T12:10", arriveLocal: "2027-02-25T20:50", durationHours: 20.7 }), 1120, "1 stop via ICN · Korean Air");
    const stop = (id: string, lat: number, lng: number, price: number | null): Activity => Activity.parse({ id, baseId: "hoi-an", name: id, blurb: "", lat, lng, durationMin: 120, bestTime: "any", priority: 0.9, energy: 0.3, sources: [], ...(price === null ? {} : { price: { amount: price, currency: "USD", basis: "total", freshness: "estimate", checkedAt: AT } }) });
    // My Son is about 30 km inland; the old town is on the doorstep.
    const r = solveDays({ startDate: "2027-02-22", route: hoiAn, flights: longHaul, stays: [], activities: [stop("my-son", 15.764, 108.124, 6), stop("old-town", 15.8775, 108.3285, 5)], anchors: [], pace: "balanced" as const });
    const items = r.days.flatMap((d) => d.items);
    const far = items.find((i) => i.activityId === "my-son")!;
    const near = items.find((i) => i.activityId === "old-town")!;
    expect(far).toBeDefined();
    expect(near.cost).toBe(5);
    expect(near.note ?? "").not.toContain("of the price is");
    // The ticket is $6; the rest is the car out and back, at a believable rate for the country.
    expect(far.cost).toBeGreaterThan(6 + 20);
    expect(far.cost).toBeLessThan(6 + 80);
    expect(far.note).toContain(`About $${(far.cost ?? 0) - 6} of the price is the car there and back.`);

    // For a party of four the ticket counts four times and the car once; a rewritten note keeps the sentence about the car.
    const acts = [stop("my-son", 15.764, 108.124, 6), stop("old-town", 15.8775, 108.3285, 5)].map((a) => ({ ...a, price: a.price ? { ...a.price, basis: "per_person" as const } : a.price }));
    const four = withGroupCosts(r.days, acts, 4).flatMap((d) => d.items);
    expect(four.find((i) => i.activityId === "my-son")?.cost).toBe(6 * 4 + ((far.cost ?? 0) - 6));
    expect(four.find((i) => i.activityId === "old-town")?.cost).toBe(20);
    expect(keepRide("Go at opening, before the tour buses.", far.note)).toBe(`Go at opening, before the tour buses. About $${(far.cost ?? 0) - 6} of the price is the car there and back.`);
    expect(keepRide(null, far.note)).toBe(far.note);
    expect(keepRide("Near your stay.", null)).toBe("Near your stay.");
  });

  it("prices a far stop on the train or bus where a taxi would cost more, and prices it even when the sight is free", () => {
    const kyoto = RouteData.parse({ kind: "route", name: "Kyoto", bases: [{ id: "kyoto", name: "Kyoto", nights: 3, lat: 35.0116, lng: 135.7681, why: "" }], entryAirport: "KIX", exitAirport: "KIX", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} });
    const fl = flight(leg({ from: "LAX", to: "KIX", airline: "ANA", departLocal: "2027-04-04T11:00", arriveLocal: "2027-04-05T15:30", durationHours: 12.5 }), leg({ from: "KIX", to: "LAX", airline: "ANA", departLocal: "2027-04-08T17:00", arriveLocal: "2027-04-08T10:30", durationHours: 10.5 }), 1400, "Nonstop · ANA");
    const nara = Activity.parse({ id: "nara-park", baseId: "kyoto", name: "Nara Park", blurb: "", lat: 34.685, lng: 135.843, durationMin: 180, bestTime: "any", priority: 0.9, energy: 0.3, sources: [] });
    const r = solveDays({ startDate: "2027-04-05", route: kyoto, flights: fl, stays: [], activities: [nara], anchors: [], pace: "balanced" as const, partySize: 2 });
    const it = r.days.flatMap((d) => d.items).find((i) => i.activityId === "nara-park")!;
    expect(it).toBeDefined();
    expect(it.note).toContain("the train or bus there and back");
    // Two seats each way, not two taxis at ninety dollars.
    expect(it.cost).toBeGreaterThan(20);
    expect(it.cost).toBeLessThan(80);
  });

  it("reads a named removal or move out of a refine in code, whatever the Composer returned", () => {
    const pool = [{ id: "mag-mile", name: "The Magnificent Mile" }, { id: "skydeck", name: "Skydeck Chicago" }, { id: "park", name: "Millennium Park" }, { id: "sanur", name: "Sanur" }, { id: "sanur-beach", name: "Sanur Beach" }, { id: "garden", name: "Big Garden Corner" }];
    const days = [0, 1, 2, 3, 4, 5].map((index) => ({ index, date: "2027-03-12", baseId: "b", title: "", summary: "", items: [] }));
    // The words the Critic's fix used in the live run that was not honoured.
    expect(requestedHints("Make day 2 lighter by removing The Magnificent Mile, keeping the river and the towers", days, pool)).toEqual({ energyBudgetByDay: { "1": 0.35 }, drop: ["mag-mile"], pin: [] });
    expect(requestedHints("Remove Sanur from day 2; Move Big Garden Corner to day 6", days, pool)).toEqual({ energyBudgetByDay: {}, drop: ["sanur"], pin: [{ activityId: "garden", dayIndex: 5 }] });
    expect(requestedHints("Skip Sanur Beach on day 3", days, pool).drop).toEqual(["sanur-beach"]);
    expect(requestedHints("Move Skydeck Chicago to day 3 alongside Millennium Park", days, pool).pin.sort((a, b) => a.activityId.localeCompare(b.activityId))).toEqual([{ activityId: "park", dayIndex: 2 }, { activityId: "skydeck", dayIndex: 2 }]);
    // Nothing named, a day that does not exist, or no such verb: nothing is invented.
    // "Lighter" without a name is that day's load, read in code as well (the live Vietnam run ignored it twice).
    expect(requestedHints("Make day 1 lighter; Make day 4 lighter", days, pool)).toEqual({ energyBudgetByDay: { "0": 0.35, "3": 0.35 }, drop: [], pin: [] });
    expect(requestedHints("Day 3 is too packed", days, pool).energyBudgetByDay).toEqual({ "2": 0.35 });
    expect(requestedHints("Make day 12 lighter", days, pool)).toEqual({ energyBudgetByDay: {}, drop: [], pin: [] });
    expect(requestedHints("Move Skydeck Chicago to day 9", days, pool).pin).toEqual([]);
    expect(requestedHints("I loved Millennium Park last time", days, pool)).toEqual({ energyBudgetByDay: {}, drop: [], pin: [] });

    // A Composer that returned an energy tweak but forgot the removal, or even pinned the stop: the request wins.
    const asked = requestedHints("Make day 2 lighter by removing The Magnificent Mile", days, pool);
    expect(withRequested({ energyBudgetByDay: { "0": 0.5, "1": 0.8 }, drop: [], pin: [{ activityId: "mag-mile", dayIndex: 1 }, { activityId: "park", dayIndex: 2 }] }, asked)).toEqual({ energyBudgetByDay: { "0": 0.5, "1": 0.5 }, drop: ["mag-mile"], pin: [{ activityId: "park", dayIndex: 2 }] });
    // A figure the Composer gave that already goes the right way is kept as it is.
    expect(withRequested({ energyBudgetByDay: { "1": 0.2 }, drop: [], pin: [] }, asked)?.energyBudgetByDay).toEqual({ "1": 0.2 });
    expect(withRequested(null, asked)).toEqual({ energyBudgetByDay: { "1": 0.35 }, drop: ["mag-mile"], pin: [] });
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
    expect(inbound.note).toMatch(/priced (on the airport train or bus|as a taxi)/);
    expect(home.note).toMatch(/Leave for the airport \(about \d+ min, priced (on the airport train or bus; a taxi is about \$\d+|as a taxi)\)/);
    expect(home.cost).toBe(inbound.cost);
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
    expect(home.note).toContain("priced on the train or coach, a seat each");
    expect(home.note).not.toContain("taxi");
    expect(home.cost).toBeGreaterThan(20);
    expect(home.cost).toBeLessThan(120);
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
