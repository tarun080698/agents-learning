import { describe, expect, it } from "vitest";
import { mealGroups } from "../src/food_scout/run";
import { plain } from "../src/logistics_officer/run";
import { defaultCap } from "../src/shared/brief";

describe("default trip cap", () => {
  it("follows the distance flown and what the destination costs", () => {
    const chicago = defaultCap(2, 1, "mid", { km: 1190, country: "US" });
    const vietnam = defaultCap(4, 1, "mid", { km: 14_300, country: "VN" });
    const goa = defaultCap(3, 2, "low", { km: 430, country: "IN" });
    expect(chicago).toBeGreaterThanOrEqual(700);
    expect(chicago).toBeLessThanOrEqual(1000);
    expect(vietnam).toBe(2000);
    expect(goa).toBeLessThanOrEqual(800); // two friends on a budget, a short domestic hop
    expect(defaultCap(7, 2, "mid", { km: 4630, country: "ID", children: 2 })).toBeGreaterThan(defaultCap(7, 2, "mid", { km: 4630, country: "ID" }));
  });

  it("keeps the old assumption when nothing about the trip is known", () => {
    expect(defaultCap(4, 1, "mid")).toBe(2000);
  });
});

describe("long routes are researched in small pieces", () => {
  it("groups days by base and never asks for more than four days of meals in one call", () => {
    const day = (index: number, baseId: string) => ({ index, baseId });
    const days = [...[0, 1, 2, 3].map((i) => day(i, "tokyo")), ...[4, 5].map((i) => day(i, "kanazawa")), ...[6, 7].map((i) => day(i, "takayama")), ...[8, 9, 10, 11, 12].map((i) => day(i, "kyoto"))];
    const groups = mealGroups(days);
    expect(groups.map((g) => g.map((d) => d.index))).toEqual([[0, 1, 2, 3], [4, 5], [6, 7], [8, 9, 10], [11, 12]]);
    expect(groups.every((g) => g.length <= 4 && new Set(g.map((d) => d.baseId)).size === 1)).toBe(true);
    // A short single-base trip stays one call.
    expect(mealGroups([day(0, "loop"), day(1, "loop"), day(2, "loop")])).toHaveLength(1);
  });
});

describe("checklist wording", () => {
  it("drops sentences about the research itself and keeps the facts", () => {
    expect(plain("UK citizens need no visa for up to 90 days in any 180. I could not open the Spain page. The passport must have 3 months left."))
      .toBe("UK citizens need no visa for up to 90 days in any 180. The passport must have 3 months left.");
    expect(plain("Carry a photo ID.")).toBe("Carry a photo ID.");
  });
});
