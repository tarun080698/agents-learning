import { describe, expect, it } from "vitest";
import { Activity, Brief } from "@trip/protocol";
import type { DayPlan } from "@trip/protocol";
import { findByWords, parseOps, requestedHints, unmet, walkingMinutes } from "../src/days";
import { AIRPORTS, distanceKm, resolveOrigin } from "../src/airports";
import { budgetChipLabel, budgetPatch, budgetQuestion, budgetStated, computeBlockers, deepMerge, mergeBrief, parseBudgetAnswer } from "../src/brief";
import { stayBand } from "../src/context";
import { defaultStartForMonth, fmtRange, monthChips, parseDatesAnswer } from "../src/dates";
import { twoSentences } from "../src/text";

describe("dates", () => {
  it("parses ranges, single days, month chips and month names", () => {
    expect(parseDatesAnswer("2027-02-22..2027-02-26", "2026-11-20")).toEqual({ kind: "range", start: "2027-02-22", end: "2027-02-26" });
    expect(parseDatesAnswer("2027-02-22..26", "2026-11-20")).toEqual({ kind: "range", start: "2027-02-22", end: "2027-02-26" });
    expect(parseDatesAnswer("2027-02-22 to 2027-02-26", "2026-11-20")).toEqual({ kind: "range", start: "2027-02-22", end: "2027-02-26" });
    expect(parseDatesAnswer("2027-02-22", "2026-11-20")).toEqual({ kind: "start", start: "2027-02-22" });
    expect(parseDatesAnswer("2027-02", "2026-11-20")).toEqual({ kind: "month", month: "2027-02" });
    expect(parseDatesAnswer("late Feb", "2026-11-20")).toEqual({ kind: "month", month: "2027-02" });
    expect(parseDatesAnswer("2027-02-30", "2026-11-20")).toBeNull();
    expect(parseDatesAnswer("2027-02-26..2027-02-22", "2026-11-20")).toBeNull();
    expect(parseDatesAnswer("whenever", "2026-11-20")).toBeNull();
  });

  it("month chips start three weeks out; a chip resolves to the first Monday that is at least three weeks away", () => {
    expect(monthChips("2026-11-20").map((c) => c.value)).toEqual(["2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05"]);
    expect(monthChips("2026-11-20")[0]?.label).toBe("Dec");
    expect(defaultStartForMonth("2027-02", "2026-11-20")).toBe("2027-02-01"); // a Monday
    expect(defaultStartForMonth("2027-03", "2026-11-20")).toBe("2027-03-01");
    expect(defaultStartForMonth("2026-12", "2026-11-20")).toBe("2026-12-14"); // Dec 11 is the earliest; next Monday is the 14th
    expect(new Date("2026-12-14T00:00:00Z").getUTCDay()).toBe(1);
    expect(fmtRange("2027-02-22", "2027-02-26")).toBe("Feb 22–26");
    expect(fmtRange("2027-02-27", "2027-03-03")).toBe("Feb 27 – Mar 3");
  });
});

describe("brief", () => {
  const base = Brief.parse({ destination: { query: "Vietnam" }, origin: { airport: "JFK" }, nights: 4 });

  it("deep-merges patches and keeps dates and nights consistent", () => {
    expect(deepMerge({ a: { b: 1, c: [1] } }, { a: { c: [2], d: null } })).toEqual({ a: { b: 1, c: [2], d: null } });
    const withStart = mergeBrief(base, { dates: { start: "2027-02-22" } });
    expect(withStart.dates.end).toBe("2027-02-26"); // start + known nights
    const range = mergeBrief(base, { dates: { start: "2027-03-01", end: "2027-03-08" } });
    expect(range.nights).toBe(7); // an explicit range wins over the earlier night count
    const longer = mergeBrief(withStart, { nights: 6 });
    expect(longer.dates).toMatchObject({ start: "2027-02-22", end: "2027-02-28" });
    const moved = mergeBrief(withStart, { dates: { start: "2027-03-01" } });
    expect(moved.dates.end).toBe("2027-03-05");
    expect(() => mergeBrief(base, { nights: "four" })).toThrowError(/does not fit/);
  });

  it("finds a pack, resolves origins and lists what still blocks research", () => {
    expect(mergeBrief(base, {}).destination?.packId).toBeTruthy();
    expect(computeBlockers(Brief.parse({}))).toEqual(["destination", "dates", "origin", "nights"]);
    expect(computeBlockers(base)).toEqual(["dates"]);
    expect(resolveOrigin("jfk")).toEqual({ city: "New York", airport: "JFK" });
    expect(resolveOrigin("London")).toMatchObject({ airport: "LHR" });
    expect(resolveOrigin("Smallville")).toEqual({ city: "Smallville", airport: null });
  });
});

describe("airports and text", () => {
  it("has a usable airport table", () => {
    expect(Object.keys(AIRPORTS).length).toBeGreaterThanOrEqual(80);
    const km = distanceKm(AIRPORTS.JFK!, AIRPORTS.DAD!);
    expect(km).toBeGreaterThan(13000);
    expect(km).toBeLessThan(14500);
  });

  it("keeps Concierge lines to two sentences without cutting inside numbers", () => {
    expect(twoSentences("One. Two. Three.")).toBe("One. Two.");
    expect(twoSentences("Rated 4.7 by guests, $1,120 total. Easy to change.")).toBe("Rated 4.7 by guests, $1,120 total. Easy to change.");
  });
});

describe("the budget question", () => {
  const brief = (over: Record<string, unknown> = {}) => Brief.parse({ destination: { query: "Chicago", country: "US" }, origin: { city: "New York", airport: "JFK" }, nights: 2, travelers: { adults: 1, children: 0 }, assumptions: [{ field: "budget", label: "Mid budget", confidence: 0.5, source: "default" }], ...over });

  it("offers concrete whole-trip ranges for this trip, from distance, nights, party and the destination's cost level", () => {
    const q = budgetQuestion(brief());
    expect(q.id).toBe("budget");
    expect(q.chips.map((c) => c.label)).toEqual(["Under $800", "$800–1,500", "$1,500–2,500", "No limit / not sure"]);
    expect(q.prompt).toMatch(/whole trip/);
    // A family of four for a week costs more, and the prompt says it is for everyone.
    const family = budgetQuestion(brief({ nights: 7, travelers: { adults: 2, children: 2 } }));
    expect(Number(/under:(\d+)/.exec(family.chips[0]!.value)![1])).toBeGreaterThan(3000);
    expect(family.prompt).toMatch(/all 4 travelers/);
    // The same trip to a cheaper country starts lower.
    const hanoi = budgetQuestion(brief({ destination: { query: "Hanoi", country: "VN" }, origin: { city: "Bangkok", airport: "BKK" } }));
    expect(Number(/under:(\d+)/.exec(hanoi.chips[0]!.value)![1])).toBeLessThan(800);
  });

  it("writes the chips in the traveler's display currency when a rate is known, keeping the values in the trip's currency", () => {
    const b = brief({ budget: { level: "mid", cap: null, currency: "USD", displayCurrency: "EUR" } });
    const q = budgetQuestion(b, { currency: "EUR", rate: 0.9, asOf: new Date().toISOString() });
    expect(q.chips[0]).toEqual({ value: "under:800", label: "Under €720" });
    expect(q.prompt).toMatch(/in EUR/);
    expect(budgetChipLabel("range:800-1500", b, { currency: "EUR", rate: 0.9, asOf: new Date().toISOString() })).toBe("€720–1,400");
  });

  it("reads chips, free amounts and a skip", () => {
    const b = brief();
    expect(parseBudgetAnswer("under:800", b)).toEqual({ cap: 800 });
    expect(parseBudgetAnswer("range:800-1500", b)).toEqual({ cap: 1500 });
    expect(parseBudgetAnswer("skip", b)).toBeNull();
    expect(parseBudgetAnswer("No limit / not sure", b)).toBeNull();
    expect(parseBudgetAnswer("$2,000", b)).toEqual({ cap: 2000 });
    expect(parseBudgetAnswer("about 2.5k", b)).toEqual({ cap: 2500 });
    expect(parseBudgetAnswer("4", b)).toBeUndefined();
    expect(parseBudgetAnswer("cheap", b)).toBeUndefined();
    // A bare number is in the currency the chips were shown in; a named one is honoured when there is a rate for it.
    const eur = brief({ budget: { level: "mid", cap: null, currency: "USD", displayCurrency: "EUR" } });
    const fx = { currency: "EUR", rate: 0.9, asOf: new Date().toISOString() };
    expect(parseBudgetAnswer("1800", eur, fx)).toEqual({ cap: 2000 });
    expect(parseBudgetAnswer("$1800", eur, fx)).toEqual({ cap: 1800 });
    expect(parseBudgetAnswer("£1800", eur, fx)).toBeUndefined();
  });

  it("turns an amount into a level and a stated chip, and a skip into a chip that says it is assumed", () => {
    const b = brief();
    expect(budgetPatch(b, { cap: 700 })).toEqual({ patch: { budget: { level: "low", cap: 700 } }, assumption: { field: "budget", label: "Under $700", confidence: 1, source: "stated" } });
    expect(budgetPatch(b, { cap: 1500 }).patch).toEqual({ budget: { level: "mid", cap: 1500 } });
    expect(budgetPatch(b, { cap: 4000 }).patch).toEqual({ budget: { level: "high", cap: 4000 } });
    expect(budgetPatch(b, null)).toEqual({ patch: {}, assumption: { field: "budget", label: "Mid budget (assumed)", confidence: 0.5, source: "default" } });
    expect(budgetStated(b)).toBe(false);
    expect(budgetStated(brief({ assumptions: [{ field: "budget", label: "Low budget", confidence: 0.85, source: "stated" }] }))).toBe(true);
  });

  it("lets a whole-trip amount set the nightly band", () => {
    const route = { kind: "route" as const, name: "Chicago", bases: [{ id: "chicago", name: "Chicago", nights: 2, lat: 41.88, lng: -87.63, why: "" }], entryAirport: "ORD", exitAirport: "ORD", seasonNote: "", highlights: [], tradeoffs: { pros: [], cons: [] }, traitTags: {} };
    const assumed = stayBand(brief({ budget: { level: "mid", cap: 1000, currency: "USD" } }), route);
    const tight = stayBand(brief({ budget: { level: "mid", cap: 900, currency: "USD" }, assumptions: [{ field: "budget", label: "Under $900", confidence: 1, source: "stated" }] }), route);
    const roomy = stayBand(brief({ budget: { level: "high", cap: 2500, currency: "USD" }, assumptions: [{ field: "budget", label: "Under $2,500", confidence: 1, source: "stated" }] }), route);
    expect(assumed).toEqual({ min: 130, max: 330 });
    expect(tight.max).toBeLessThan(assumed.max);
    expect(roomy.max).toBeGreaterThan(assumed.max);
  });
});

describe("refine operations read by rules", () => {
  const A = (id: string, name: string, o: Record<string, unknown> = {}): Activity => Activity.parse({ id, baseId: "town", name, blurb: "", lat: 15.88, lng: 108.33, durationMin: 60, priority: 0.6, energy: 0.3, sources: [], ...o });
  const item = (id: string, start: string, end: string, lat = 15.88, lng = 108.33): DayPlan["items"][number] => ({ id: `i-${id}`, type: "activity", title: id, start, end, activityId: id, placeId: null, lat, lng, travelMinFromPrev: null, note: null, cost: null });
  const day = (index: number, items: DayPlan["items"]): DayPlan => ({ index, date: `2027-02-2${2 + index}`, baseId: "town", title: "", summary: "", items });
  const pool = [A("museum", "Museum of Cham Sculpture"), A("market", "Han Market"), A("pagoda", "Linh Ung Pagoda"), A("class", "Tra Que cooking class", { traitTags: { food_adventure: 0.9 } }), A("bridge", "Dragon Bridge")];
  const days = [day(0, [item("museum", "09:00", "10:00")]), day(1, [item("market", "08:00", "09:00"), item("pagoda", "20:00", "21:30", 15.886, 108.33)]), day(2, [])];

  it("reads swap, add, start later, earlier nights, walking, more food and more time from plain words", () => {
    expect(parseOps("swap the Cham museum for the Dragon Bridge")).toEqual([{ op: "swap", target: "Cham museum", with: "Dragon Bridge", dayIndex: null }]);
    expect(parseOps("The cooking class instead of Han Market on day 2")).toEqual([{ op: "swap", target: "Han Market", with: "cooking class", dayIndex: 1 }]);
    expect(parseOps("add the Precious Heritage museum to day 3")).toEqual([{ op: "add", target: null, with: "Precious Heritage museum", dayIndex: 2 }]);
    expect(parseOps("No early mornings please; earlier nights too").map((o) => o.op)).toEqual(["start_later", "earlier_nights"]);
    expect(parseOps("less walking").map((o) => o.op)).toEqual(["less_walking"]);
    expect(parseOps("I'd like more walking and more food").map((o) => o.op).sort()).toEqual(["more_food", "more_walking"].sort());
    expect(parseOps("more time at the Cham museum")).toEqual([{ op: "more_time", target: "Cham museum", with: null, dayIndex: null }]);
    expect(parseOps("make day 2 lighter")).toEqual([]);
    expect(parseOps("remove Han Market")).toEqual([]);
  });

  it("finds the stop a phrase names by its particular words", () => {
    expect(findByWords("the Cham museum", pool)?.id).toBe("museum");
    expect(findByWords("Han Market", pool)?.id).toBe("market");
    expect(findByWords("the museum", pool)).toBeNull(); // only the kind of place: not enough to say which
    expect(findByWords("a jazz club", pool)).toBeNull();
  });

  it("turns operations into solver hints, says what cannot be done, and lists what must be looked up", () => {
    const swap = requestedHints("swap the Cham museum for the Dragon Bridge", days, pool);
    expect(swap.drop).toEqual(["museum"]);
    expect(swap.pin).toEqual([{ activityId: "bridge", dayIndex: 0 }]);
    const add = requestedHints("add the Precious Heritage museum to day 3", days, pool);
    expect(add.find).toEqual([{ name: "Precious Heritage museum", dayIndex: 2 }]);
    expect(add.pin).toEqual([]);
    const known = requestedHints("add the cooking class", days, pool);
    expect(known.pin).toEqual([{ activityId: "class", dayIndex: 1 }]); // a middle day, never the day of leaving when another will do
    expect(requestedHints("add Han Market", days, pool).said?.[0]).toMatch(/already on day 2/);
    expect(requestedHints("swap the aquarium for the bridge", days, pool).said?.[0]).toMatch(/not on the plan/);
    const knobs = requestedHints("start later. earlier nights. less walking", days, pool);
    expect(knobs).toMatchObject({ dayStartMin: 600, dayEndMin: 1230, walkMaxKm: 0.6, expect: { walking: "less" } });
    const food = requestedHints("more food", days, pool);
    expect(food.pin.map((p) => p.activityId)).toEqual(["class"]);
    const longer = requestedHints("more time at the Cham museum", days, pool);
    expect(longer.durations).toEqual({ museum: 90 });
    expect(longer.expect?.longer).toEqual({ museum: 60 });
    // "less walking on day 2" is not also read as "make day 2 lighter".
    expect(requestedHints("less walking on day 2", days, pool).energyBudgetByDay).toEqual({});
  });

  it("checks the plan that comes back against what was asked and says honestly what did not happen", () => {
    const asked = requestedHints("start later. earlier nights. less walking. more time at the Cham museum", days, pool);
    const same = unmet(asked, days, days, pool);
    expect(same.some((x) => /day 2 still starts at 08:00 with market/.test(x))).toBe(true);
    expect(same.some((x) => /pagoda on day 2 still runs to 21:30/.test(x))).toBe(true);
    expect(unmet(requestedHints("less walking", days, pool), [day(0, [])], [day(0, [])], pool)[0]).toMatch(/no walking left to cut/);
    expect(same.some((x) => /could not be given more time/.test(x))).toBe(true);
    const done = [day(0, [item("museum", "10:00", "11:30")]), day(1, [item("market", "10:00", "11:00"), item("pagoda", "17:00", "18:30", 15.95, 108.4)]), day(2, [])];
    expect(unmet(asked, days, done, pool)).toEqual([]);
    expect(walkingMinutes(days)).toBeGreaterThan(walkingMinutes(done));
    const food = requestedHints("more food", [day(0, [item("class", "09:00", "10:00"), item("market", "11:00", "12:00")]), day(1, [])], pool);
    expect(unmet(food, days, days, pool)[0]).toMatch(/no food stop left/);
  });
});
