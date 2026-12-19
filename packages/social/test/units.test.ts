import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { Dossier } from "@trip/protocol";
import { airportGroup, cleanTitle, spentOf, describe as describeNotification, haversineKm, inYear, pathKm, splitCost, wrappedFrom } from "../src/index";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/dossier.json", import.meta.url), "utf8")) as Dossier;

describe("splitting a group's cost", () => {
  it("splits by weight in whole cents and gives the rounding to the organizer", () => {
    const parts = splitCost(100_00, [
      { userId: "org", weight: 1, organizer: true },
      { userId: "b", weight: 1 },
      { userId: "c", weight: 1 },
    ]);
    expect(parts.map((p) => p.amountMinor)).toEqual([33_34, 33_33, 33_33]);
    expect(parts.reduce((a, p) => a + p.amountMinor, 0)).toBe(100_00);
  });

  it("lets a member be covered (weight 0) and handles uneven weights", () => {
    const parts = splitCost(90_00, [
      { userId: "org", weight: 2, organizer: true },
      { userId: "kid", weight: 0 },
      { userId: "b", weight: 1 },
    ]);
    expect(parts).toEqual([{ userId: "org", amountMinor: 60_00 }, { userId: "kid", amountMinor: 0 }, { userId: "b", amountMinor: 30_00 }]);
  });

  it("never divides by zero", () => {
    expect(splitCost(50_00, [{ userId: "a", weight: 0 }])).toEqual([{ userId: "a", amountMinor: 0 }]);
  });
});

describe("Trip Wrapped", () => {
  it("measures distance along the route", () => {
    expect(Math.round(haversineKm({ lat: 40.6413, lng: -73.7781 }, { lat: 38.7742, lng: -9.1342 }))).toBeGreaterThan(5300); // JFK to Lisbon
    expect(pathKm([{ lat: 0, lng: 0 }])).toBe(0);
  });

  it("counts only trips taken in that year", () => {
    const done = { ...fixture, status: "completed" as const };
    expect(inYear(done, 2027)).toBe(true);
    expect(inYear(done, 2026)).toBe(false);
    expect(inYear({ ...fixture, status: "ready" as const }, 2027)).toBe(false);
    const w = wrappedFrom(2027, [done, { ...fixture, status: "ready" as const }], { copies: 3, bookedCopies: 1, stars: 3, mostCopied: null });
    expect(w.trips).toBe(1);
    expect(w.nights).toBe(4);
    expect(w.km).toBeGreaterThan(20_000); // New York to Vietnam and back
    expect(w.places.length).toBeGreaterThanOrEqual(1);
    expect(w.copies).toBe(3);
    expect(w.firstTrip).toBe("Central Vietnam"); // the date suffix is dropped from card titles
  });
});

describe("notifications", () => {
  it("say who did what, and link to the trip", () => {
    const base = { data: {}, title: "Central Vietnam", share_token: "tok", own_handle: "ana" };
    expect(describeNotification({ ...base, kind: "copied", actorName: "Maya" })).toEqual({ text: "Maya copied Central Vietnam.", href: "/share/tok" });
    expect(describeNotification({ ...base, kind: "question", actorName: null, data: { body: "Is February warm?" } }).text).toBe("Someone asked about Central Vietnam: “Is February warm?”");
    expect(describeNotification({ ...base, kind: "tick", actorName: null, data: { level: "trusted_guide" } })).toEqual({ text: "You earned the Trusted guide tick.", href: "/u/ana" });
    expect(describeNotification({ ...base, kind: "credit", actorName: null, data: { text: "You earned $4.20 in travel credit." } }).href).toBe("/wallet");
  });
});

describe("your airport", () => {
  it("includes the other airports of the same city", () => {
    expect(airportGroup("jfk").sort()).toEqual(["EWR", "JFK", "LGA"]);
    expect(airportGroup("LIS")).toEqual(["LIS"]);
    expect(airportGroup("nope")).toEqual([]);
  });
});

describe("card text", () => {
  it("drops the date the engine appends to a title", () => {
    expect(cleanTitle("Central Vietnam · Dec 10–15")).toBe("Central Vietnam");
    expect(cleanTitle("Lisbon and Porto · Apr 28–May 3")).toBe("Lisbon and Porto");
    expect(cleanTitle("Tokyo · Mar 3, 2027")).toBe("Tokyo");
    expect(cleanTitle("Bar · Dec")).toBe("Bar · Dec");
    expect(cleanTitle("Trip")).toBe("Trip");
  });

  it("says where the spent figure comes from", () => {
    const base = { budget: { ...fixture.budget, currency: "USD" }, bookings: [] };
    expect(spentOf(base)).toEqual({ total: null, basis: null });
    expect(spentOf(base, [{ label: "Food", amount: 230 }])).toEqual({ total: 230, basis: "log" });
  });
});
