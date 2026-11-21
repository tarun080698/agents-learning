import { describe, expect, it } from "vitest";
import {
  AIRPORTS, airportTransferMinutes, cleanPlaceName, detourRatio, findPlaceMentions, locatePlace, metroAirports, nearestAirport, reconcileOrigin, resolveOrigin, sameMetro,
} from "../src/index";

describe("cleanPlaceName", () => {
  it.each([
    ["Chicago. For", "Chicago"],
    ["Chicago for a weekend", "Chicago"],
    ["Lisbon, 5 nights in May", "Lisbon"],
    ["to Paris!", "Paris"],
    ["New York City next summer", "New York City"],
    ["central Vietnam for a week", "central Vietnam"],
    ["tokyo", "Tokyo"],
    ["Hoi An", "Hoi An"],
    ["hoi an", "Hoi An"],
    ["Ho Chi Minh City", "Ho Chi Minh City"],
    ["Rio de Janeiro", "Rio de Janeiro"],
    ["Isle of Skye", "Isle of Skye"],
    ["St. Petersburg", "St. Petersburg"],
    ["Bali, Indonesia", "Bali, Indonesia"],
    ["the Maldives", "the Maldives"],
    ["Côte d'Azur", "Côte d'Azur"],
    ["Cape May in June", "Cape May"],
    ["Paris in May", "Paris"],
    ["for a weekend", ""],
    ["   ", ""],
    ["12 nights", ""],
  ])("%s -> %s", (raw, clean) => {
    expect(cleanPlaceName(raw)).toBe(clean);
  });
});

describe("origins", () => {
  it("resolves codes, airport names, aliases and cities to one consistent city + airport", () => {
    expect(resolveOrigin("JFK")).toEqual({ city: "New York", airport: "JFK" });
    expect(resolveOrigin("jfk")).toEqual({ city: "New York", airport: "JFK" });
    expect(resolveOrigin("Boston Logan")).toEqual({ city: "Boston", airport: "BOS" });
    expect(resolveOrigin("Logan airport")).toEqual({ city: "Boston", airport: "BOS" });
    expect(resolveOrigin("London Heathrow")).toEqual({ city: "London", airport: "LHR" });
    expect(resolveOrigin("O'Hare")).toEqual({ city: "Chicago", airport: "ORD" });
    expect(resolveOrigin("nyc")).toEqual({ city: "New York", airport: "JFK" });
    expect(resolveOrigin("bangalore")).toEqual({ city: "Bengaluru", airport: "BLR" });
    expect(resolveOrigin("San Francisco (SFO)")).toEqual({ city: "San Francisco", airport: "SFO" });
    expect(resolveOrigin("Smallville")).toEqual({ city: "Smallville", airport: null });
    expect(resolveOrigin("QQQ")).toEqual({ city: null, airport: "QQQ" });
    expect(resolveOrigin("  ")).toEqual({ city: null, airport: null });
  });

  it("makes a city and an airport that disagree agree, the airport winning unless the traveler only named the city", () => {
    expect(reconcileOrigin({ city: "Logan airport", airport: "JFK" })).toEqual({ city: "New York", airport: "JFK" });
    expect(reconcileOrigin({ city: "Boston", airport: "JFK" })).toEqual({ city: "New York", airport: "JFK" });
    expect(reconcileOrigin({ city: "Boston", airport: "JFK" }, "from Boston to Lisbon")).toEqual({ city: "Boston", airport: "BOS" });
    expect(reconcileOrigin({ city: "Boston", airport: "JFK" }, "JFK to Lisbon, I live near Boston")).toEqual({ city: "New York", airport: "JFK" });
    expect(reconcileOrigin({ city: "New York", airport: "EWR" })).toEqual({ city: "New York", airport: "EWR" });
    expect(reconcileOrigin({ city: "Newark", airport: "EWR" })).toEqual({ city: "Newark", airport: "EWR" });
    expect(reconcileOrigin({ city: null, airport: "ord" })).toEqual({ city: "Chicago", airport: "ORD" });
    expect(reconcileOrigin({ city: "Pune", airport: null })).toEqual({ city: "Pune", airport: "PNQ" });
    expect(reconcileOrigin({ city: "Burlington", airport: "BTV" })).toEqual({ city: "Burlington", airport: "BTV" });
    expect(reconcileOrigin({ city: "", airport: "" })).toEqual({ city: null, airport: null });
  });
});

describe("places on the map", () => {
  it("locates cities at their centre with the airport a visitor flies into", () => {
    expect(locatePlace("Chicago")).toMatchObject({ name: "Chicago", airport: "ORD", country: "US" });
    expect(locatePlace("chicago")?.lat).toBeCloseTo(41.878, 2);
    expect(locatePlace("Kyoto")).toMatchObject({ airport: "KIX", country: "JP" });
    expect(locatePlace("Lisbon, Portugal")).toMatchObject({ name: "Lisbon", airport: "LIS" });
    expect(locatePlace("Saigon")).toMatchObject({ name: "Ho Chi Minh City", airport: "SGN" });
    expect(locatePlace("Narnia")).toBeNull();
    expect(nearestAirport({ lat: 41.8781, lng: -87.6298 })?.iata).toBe("MDW");
    expect(nearestAirport({ lat: 0, lng: -140 })).toBeNull();
  });

  it("finds places and airport codes in a sentence without reading everyday words as codes", () => {
    const names = (text: string) => findPlaceMentions(text).map((m) => `${m.place.name}/${m.viaAirport ?? m.place.airport}`);
    expect(names("JFK to Chicago for a weekend")).toEqual(["New York/JFK", "Chicago/ORD"]);
    expect(names("jfk to chicago")).toEqual(["New York/JFK", "Chicago/ORD"]);
    expect(names("from Boston Logan to Lisbon, 5 nights in May")).toEqual(["Boston/BOS", "Lisbon/LIS"]);
    expect(names("a nice trip for the two of us, can you plan it per day")).toEqual([]);
    expect(names("I had a nice time, now to Nice in May")).toEqual(["Nice/NCE"]);
    expect(names("Trip to San Jose and LA")).toEqual(["San Jose/SJC", "Los Angeles/LAX"]);
  });

  it("knows which airports are interchangeable and what is on the way", () => {
    expect(metroAirports("jfk")).toEqual(["JFK", "EWR", "LGA"]);
    expect(metroAirports("BOS")).toEqual(["BOS"]);
    expect(sameMetro("ORD", "MDW")).toBe(true);
    expect(sameMetro("LHR", "LGW")).toBe(true);
    expect(sameMetro("NRT", "HND")).toBe(true);
    expect(sameMetro("JFK", "BOS")).toBe(false);
    expect(sameMetro("JFK", null)).toBe(false);
    expect(detourRatio(AIRPORTS.JFK!, AIRPORTS.ICN!, AIRPORTS.DAD!)).toBeLessThan(1.1);
    expect(detourRatio(AIRPORTS.JFK!, AIRPORTS.ATL!, AIRPORTS.ORD!)).toBeGreaterThan(1.6);
    // Airport transfers by road: 35 km/h plus 15 minutes, never under 20.
    expect(airportTransferMinutes(AIRPORTS.ORD!, { lat: 41.8781, lng: -87.6298 })).toBe(58);
    expect(airportTransferMinutes(AIRPORTS.DAD!, { lat: 16.0605, lng: 108.2465 })).toBe(24);
    expect(airportTransferMinutes(AIRPORTS.ORD!, AIRPORTS.ORD!)).toBe(20);
  });
});
