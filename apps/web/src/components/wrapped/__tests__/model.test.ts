import { describe, expect, it } from "vitest";
import { EMPTY_WRAPPED, RICH_WRAPPED, SMALL_WRAPPED } from "../../../app/dev/wrapped/fixture";
import { daysInYear, defaultYear, isEmptyYear, kmComparison, listOf, outroStats, parseWrapped, slideAlt, slidesFor, yearsWithTrips, type Wrapped } from "../model";

describe("slidesFor", () => {
  it("tells a full year in order", () => {
    expect(slidesFor(RICH_WRAPPED)).toEqual(["intro", "trips", "distance", "places", "records", "copies", "mostCopied", "outro"]);
  });

  it("leaves out the social slides when nobody copied or starred anything", () => {
    expect(slidesFor(SMALL_WRAPPED)).toEqual(["intro", "trips", "distance", "places", "records", "outro"]);
  });

  it("has nothing to say about an empty year", () => {
    expect(isEmptyYear(EMPTY_WRAPPED)).toBe(true);
    expect(slidesFor(EMPTY_WRAPPED)).toEqual([]);
  });

  it("still wraps a year of copies without trips, and only shows what is not zero", () => {
    const w: Wrapped = { ...EMPTY_WRAPPED, stars: 4 };
    expect(isEmptyYear(w)).toBe(false);
    expect(slidesFor(w)).toEqual(["intro", "copies", "outro"]);
    expect(slideAlt("copies", w)).toBe("You earned 4 stars.");
  });

  it("skips a most-copied trip with no copies", () => {
    const w: Wrapped = { ...RICH_WRAPPED, mostCopied: { title: "X", copies: 0, shareToken: null } };
    expect(slidesFor(w)).not.toContain("mostCopied");
  });
});

describe("kmComparison", () => {
  it("goes around the Earth when the distance is big enough", () => {
    expect(kmComparison(49_240)).toBe("That's 1.2 times around the Earth.");
    expect(kmComparison(40_100)).toBe("That's once around the Earth.");
    expect(kmComparison(24_000)).toBe("That's 60% of the way around the Earth.");
  });

  it("falls back to coast to coast, then to nothing", () => {
    expect(kmComparison(9_000)).toBe("That's 2.3 times across the US, coast to coast.");
    expect(kmComparison(4_000)).toBe("That's about the width of the US, coast to coast.");
    expect(kmComparison(3_210)).toBeNull();
    expect(kmComparison(0)).toBeNull();
  });
});

describe("words", () => {
  it("lists with a serial-free and, and counts the rest", () => {
    expect(listOf([])).toBe("");
    expect(listOf(["Lisbon"])).toBe("Lisbon");
    expect(listOf(["Lisbon", "Porto", "Kyoto"])).toBe("Lisbon, Porto and Kyoto");
    expect(listOf(["a", "b", "c", "d"], 2)).toBe("a, b and 2 more");
  });

  it("knows leap years", () => {
    expect(daysInYear(2024)).toBe(366);
    expect(daysInYear(2026)).toBe(365);
    expect(daysInYear(2100)).toBe(365);
  });

  it("describes every slide in words", () => {
    expect(slideAlt("trips", RICH_WRAPPED)).toBe("5 trips and 37 nights away in 2026, out of 365. It started with A long weekend in Hudson.");
    expect(slideAlt("distance", RICH_WRAPPED)).toBe("You traveled 49,240 kilometers. That's 1.2 times around the Earth.");
    expect(slideAlt("distance", SMALL_WRAPPED)).toBe("You traveled 3,210 kilometers.");
    expect(slideAlt("records", SMALL_WRAPPED)).toBe("Your longest and furthest trip: Montréal for the jazz festival, 3 nights and 3,210 kilometers.");
    expect(slideAlt("copies", RICH_WRAPPED)).toBe("Travelers copied your trips 27 times. 6 copies went on to be booked. You earned 48 stars.");
    expect(slideAlt("mostCopied", RICH_WRAPPED)).toBe("Your most copied trip: Lisbon, Porto and the Douro, copied 19 times.");
    expect(slideAlt("outro", SMALL_WRAPPED)).toBe("2025, wrapped: 1 trip, 3 nights, 3,210 km, 1 country. See you in 2026.");
    for (const key of slidesFor(RICH_WRAPPED)) expect(slideAlt(key, RICH_WRAPPED).length).toBeGreaterThan(10);
  });

  it("puts only real numbers on the summary", () => {
    expect(outroStats(SMALL_WRAPPED).map((s) => s.label)).toEqual(["Trip", "Nights away", "Km traveled", "Country", "Place"]);
    expect(outroStats(RICH_WRAPPED)).toHaveLength(6);
    expect(outroStats(RICH_WRAPPED).every((s) => s.value !== "0")).toBe(true);
  });
});

describe("yearsWithTrips", () => {
  const trip = (status: string, start: string | null) => ({ status, dates: { start } });
  it("counts taken trips by start year, newest first, nothing from the future", () => {
    const trips = [
      trip("completed", "2024-05-01"), trip("booked", "2026-11-20"), trip("draft", "2023-01-01"), trip("completed", "2024-09-09"),
      trip("traveling", "2025-03-03"), trip("booked", "2027-04-12"), trip("completed", null),
    ];
    expect(yearsWithTrips(trips, 2026)).toEqual([2026, 2025, 2024]);
  });
});

describe("parseWrapped", () => {
  it("passes a good body through and zeroes what is malformed", () => {
    expect(parseWrapped(RICH_WRAPPED)).toEqual(RICH_WRAPPED);
    const odd = parseWrapped({ ...SMALL_WRAPPED, stars: "lots", countries: null, mostCopied: { title: 3 } });
    expect(odd).toMatchObject({ stars: 0, countries: [], mostCopied: null, trips: 1 });
    expect(parseWrapped({ trips: 2 })).toBeNull();
    expect(parseWrapped(null)).toBeNull();
  });
});

describe("defaultYear", () => {
  it("keeps an asked year when it is a real one", () => {
    expect(defaultYear(2024, 2027, [2026, 2025])).toBe(2024);
    expect(defaultYear(2027, 2027, [2026])).toBe(2027);
  });

  it("opens this year when it has trips", () => {
    expect(defaultYear(null, 2026, [2026, 2025])).toBe(2026);
  });

  it("opens the latest earlier year with trips when this one has none (the January case)", () => {
    expect(defaultYear(null, 2027, [2026, 2024])).toBe(2026);
    expect(defaultYear(null, 2027, [2024, 2026])).toBe(2026);
  });

  it("stays on this year when no year has trips, and ignores years that are not real", () => {
    expect(defaultYear(null, 2027, [])).toBe(2027);
    expect(defaultYear(2019, 2027, [2026])).toBe(2026);
    expect(defaultYear(2030, 2027, [])).toBe(2027);
    expect(defaultYear(2025.5, 2027, [2025])).toBe(2025);
  });
});
