import { describe, expect, it } from "vitest";
import { brief, centralRoute } from "./fixtures";
import { defaultTravelMinutes, haversineKm } from "./geo";
import { inputsHash, stableStringify } from "./hash";
import { algos } from "./index";
import { addDays, diffDays, fmtMin, parseLocal, toMin, weekdayOf } from "./time";

describe("inputsHash", () => {
  it("ignores key order and undefined, but not values or array order", () => {
    const a = { brief: { dates: { start: "2027-02-22", end: "2027-02-26" }, travelers: { adults: 1 } }, base: "hoi-an", extra: undefined };
    const b = { base: "hoi-an", brief: { travelers: { adults: 1 }, dates: { end: "2027-02-26", start: "2027-02-22" } } };
    expect(stableStringify(a)).toBe(stableStringify(b));
    expect(inputsHash(a)).toBe(inputsHash(b));
    expect(inputsHash(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(inputsHash({ ...b, base: "da-nang" })).not.toBe(inputsHash(b));
    expect(inputsHash([1, 2, 3])).not.toBe(inputsHash([3, 2, 1]));
    expect(inputsHash({ a: null })).not.toBe(inputsHash({}));
  });

  it("is stable across calls and handles primitives, dates and non-finite numbers", () => {
    const input = { brief: brief(), route: centralRoute };
    expect(inputsHash(input)).toBe(inputsHash(JSON.parse(JSON.stringify(input))));
    expect(stableStringify({ d: new Date("2027-02-22T00:00:00Z"), n: Number.NaN, s: "x", t: true, z: null })).toBe('{"d":"2027-02-22T00:00:00.000Z","n":null,"s":"x","t":true,"z":null}');
    expect(inputsHash(undefined)).toBe(inputsHash(null));
    expect(inputsHash("")).toMatch(/^[0-9a-f]{16}$/);
    expect(inputsHash({ brief: brief() })).not.toBe(inputsHash({ brief: brief({ nights: 5 }) }));
  });
});

describe("geo and time helpers", () => {
  it("measures distance and travel time by mode: on foot under 1.2 km, then by road (1.4 times the straight line in town, 1.6 beyond 8 km), plus 10 min", () => {
    const hoiAn = { lat: 15.8801, lng: 108.338 };
    const daNang = { lat: 16.0544, lng: 108.2022 };
    expect(haversineKm(hoiAn, daNang)).toBeGreaterThan(22);
    expect(haversineKm(hoiAn, daNang)).toBeLessThan(26);
    expect(haversineKm(hoiAn, hoiAn)).toBe(0);
    expect(defaultTravelMinutes(hoiAn, hoiAn)).toBe(3);
    expect(defaultTravelMinutes(hoiAn, daNang)).toBe(Math.round(((haversineKm(hoiAn, daNang) * 1.6) / 50) * 60 + 10));
    // 600 m is a seven-minute walk; 4 km across town is a ride of about twenty minutes.
    expect(defaultTravelMinutes(hoiAn, { lat: hoiAn.lat + 0.0054, lng: hoiAn.lng })).toBe(7);
    expect(defaultTravelMinutes(hoiAn, { lat: hoiAn.lat + 0.036, lng: hoiAn.lng })).toBe(21);
    expect(defaultTravelMinutes(hoiAn, daNang)).toBe(defaultTravelMinutes(daNang, hoiAn));
  });

  it("handles clock strings and calendar dates without time zones", () => {
    expect(toMin("08:30")).toBe(510);
    expect(fmtMin(510)).toBe("08:30");
    expect(fmtMin(5000)).toBe("23:59");
    expect(parseLocal("2027-02-22T10:40")).toEqual({ date: "2027-02-22", min: 640 });
    expect(parseLocal("2027-02-22T10:40:00+07:00")).toEqual({ date: "2027-02-22", min: 640 });
    expect(parseLocal("2027-02-22")).toEqual({ date: "2027-02-22", min: null });
    expect(parseLocal("soon")).toBeNull();
    expect(addDays("2027-02-26", 3)).toBe("2027-03-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(diffDays("2027-02-22", "2027-02-26")).toBe(4);
    expect(weekdayOf("2027-02-22")).toBe(1); // Monday
    expect(weekdayOf("2027-02-27")).toBe(6);
  });
});

describe("algos export", () => {
  it("implements every function of the Algos contract", () => {
    expect(Object.keys(algos).sort()).toEqual([
      "applyTasteEvidence", "buildDossier", "computeBudget", "initialTaste", "pickDuel", "previewImpact", "rankFlights", "rankRoutes", "rankStays", "solveDays",
    ]);
    for (const fn of Object.values(algos)) expect(typeof fn).toBe("function");
  });
});
