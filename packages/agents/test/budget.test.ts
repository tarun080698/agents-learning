import { describe, expect, it } from "vitest";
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
