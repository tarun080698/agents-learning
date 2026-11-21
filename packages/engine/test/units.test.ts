import { describe, expect, it } from "vitest";
import { Brief } from "@trip/protocol";
import { AIRPORTS, distanceKm, resolveOrigin } from "../src/airports";
import { computeBlockers, deepMerge, mergeBrief } from "../src/brief";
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
