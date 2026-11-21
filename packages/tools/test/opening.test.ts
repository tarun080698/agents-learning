import { describe, expect, it } from "vitest";
import { isOpenAt, summarizeOpening } from "../src/places";

const hours = (periods: { day: number; open: string; close: string | null }[]) => ({ regularOpeningHours: { weekdayDescriptions: [], periods } });

describe("opening hours from Google's periods", () => {
  it("finds the closing day and the window that holds on every open day", () => {
    // Open 11:00-17:00 except Tuesday; Thursday until 20:00.
    const museum = hours([0, 1, 3, 4, 5, 6].map((day) => ({ day, open: "11:00", close: day === 4 ? "20:00" : "17:00" })));
    const s = summarizeOpening(museum);
    expect(s?.openDays).toEqual([0, 1, 3, 4, 5, 6]);
    expect(s?.openHours).toEqual({ open: "11:00", close: "17:00" });
    expect(isOpenAt(museum, 2, 12 * 60, 13 * 60)).toBe(false); // Tuesday
    expect(isOpenAt(museum, 3, 10 * 60, 11 * 60)).toBe(false); // before opening
    expect(isOpenAt(museum, 4, 18 * 60, 19 * 60)).toBe(true); // late Thursday
  });

  it("knows a kitchen that closes between lunch and dinner, and one that runs past midnight", () => {
    const bistro = hours([1, 2, 3, 4, 5, 6].flatMap((day) => [{ day, open: "12:00", close: "15:00" }, { day, open: "18:30", close: "23:00" }]));
    expect(isOpenAt(bistro, 3, 12 * 60, 13 * 60)).toBe(true);
    expect(isOpenAt(bistro, 3, 16 * 60, 17 * 60)).toBe(false);
    expect(isOpenAt(bistro, 0, 19 * 60, 20 * 60)).toBe(false); // closed Sunday
    const bar = hours([5, 6].map((day) => ({ day, open: "18:00", close: "02:00" })));
    expect(isOpenAt(bar, 5, 23 * 60, 24 * 60 - 1)).toBe(true);
    expect(isOpenAt(bar, 6, 60, 90)).toBe(true); // 01:00 on Saturday is still Friday's night
    expect(isOpenAt(bar, 0, 3 * 60, 4 * 60)).toBe(false); // 03:00 on Sunday: closed an hour ago
    expect(isOpenAt(bar, 2, 20 * 60, 21 * 60)).toBe(false); // Tuesday
  });

  it("treats always-open places as unrestricted and places with no listed hours as unknown", () => {
    const park = hours([{ day: 0, open: "00:00", close: null }]);
    expect(summarizeOpening(park)).toEqual({ openDays: null, openHours: null, byDay: {} });
    expect(isOpenAt(park, 2, 3 * 60, 4 * 60)).toBe(true);
    expect(summarizeOpening({})).toBeNull();
    expect(isOpenAt({}, 2, 600, 660)).toBeNull();
  });
});
