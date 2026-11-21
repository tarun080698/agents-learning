import { describe, expect, it } from "vitest";
import { costTier, currencyOf, nightlyBand } from "../src/costs";

describe("destination cost tiers", () => {
  it("puts well-known destinations in the tier a traveler would expect", () => {
    for (const c of ["US", "JP", "GB", "AU", "IT"]) expect(costTier(c), c).toBe("high");
    for (const c of ["VN", "ID", "IN", "TH"]) expect(costTier(c), c).toBe("low");
    for (const c of ["PT", "ES", "MX", "GR"]) expect(costTier(c), c).toBe("medium");
    expect(costTier(null)).toBe("medium");
  });

  it("gives a mid-range search in Chicago a different ceiling from one in Hoi An, and families a wider one", () => {
    const chicago = nightlyBand("US", "mid");
    const hoiAn = nightlyBand("VN", "mid");
    expect(chicago.min).toBeGreaterThan(hoiAn.min * 2);
    expect(chicago.max).toBeGreaterThan(hoiAn.max * 2);
    expect(nightlyBand("ID", "mid", { adults: 2, children: 2 }).max).toBeGreaterThan(nightlyBand("ID", "mid").max);
    expect(nightlyBand("IN", "low").max).toBeLessThan(nightlyBand("IN", "mid").max);
  });
});

describe("home currency", () => {
  it("knows what travelers from the trial origins think in", () => {
    expect(currencyOf("IN")).toBe("INR");
    expect(currencyOf("AU")).toBe("AUD");
    expect(currencyOf("GB")).toBe("GBP");
    expect(currencyOf("US")).toBe("USD");
    expect(currencyOf("PT")).toBe("EUR");
    expect(currencyOf("ZZ")).toBeNull();
    expect(currencyOf(null)).toBeNull();
  });
});
