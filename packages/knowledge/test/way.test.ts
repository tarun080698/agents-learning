import { describe, expect, it } from "vitest";
import { airWording, allowedModes, findStation, fitToWay, noCar, stationsNear, travelWish, travelWishOf, wayMismatches } from "../src/index";
import { distanceKm } from "../src/airports";

describe("what the traveler said about how they travel", () => {
  it("reads 'no flights' as a rule, and a wish about which flight as nothing of the kind", () => {
    expect(travelWishOf("Mumbai to Goa for 4 nights in January with our two kids, mid budget, we would rather not fly")).toEqual({ noFly: true, wanted: null });
    expect(travelWishOf("Mumbai to Goa by overnight train or bus, with no flight legs")).toEqual({ noFly: true, wanted: null });
    expect(travelWishOf("no flying please, we will take the train").noFly).toBe(true);
    expect(travelWishOf("we will take the train").wanted).toBe("train");
    expect(travelWishOf("a road trip, we'll drive")).toMatchObject({ noFly: false, wanted: "drive" });
    for (const s of ["I hate early flights and I only want carry-on", "nothing departing before 9am", "nonstop only", "no red-eye flights", "no flights before 9"]) expect(travelWishOf(s).noFly, s).toBe(false);
    expect(travelWish({ rawPrompt: "Goa in January", hard: { avoid: ["flying"] } }).noFly).toBe(true);
    expect(travelWish({ rawPrompt: "Goa in January", hard: { avoid: ["crowds"] } }).noFly).toBe(false);
    expect(noCar({ rawPrompt: "New York to Boston for a weekend, the two of us, no car" })).toBe(true);
  });

  it("takes out what was ruled out and keeps the order of what is left", () => {
    expect(allowedModes(["train", "coach", "drive", "flight"], { noFly: true, wanted: null })).toEqual(["train", "coach", "drive"]);
    expect(allowedModes(["train", "coach", "drive", "flight"], { noFly: false, wanted: null }, { noCar: true })).toEqual(["train", "coach", "flight"]);
    expect(allowedModes(["flight", "train"], { noFly: false, wanted: "train" })).toEqual(["train", "flight"]);
    // A pair the distance rules would only fly, for someone who will not: the ground ways are still researched.
    expect(allowedModes(["flight"], { noFly: true, wanted: null })).toEqual(["train", "coach", "drive"]);
  });
});

describe("stations are where they are", () => {
  it("finds the terminals of the trial trips by the names the scouts gave them", () => {
    const candolim = { lat: 15.5128, lng: 73.7689 };
    const thivim = findStation("Thivim railway station", candolim);
    expect(thivim?.name).toBe("Thivim railway station");
    expect(distanceKm(thivim as { lat: number; lng: number }, candolim)).toBeGreaterThan(12);
    expect(findStation("Madgaon Junction railway station, Goa")?.name).toBe("Madgaon Junction");
    expect(findStation("Boston South Station")?.name).toBe("Boston South Station");
    expect(findStation("New York Penn Station")?.name).toBe("New York Penn Station");
    expect(findStation("Chhatrapati Shivaji Maharaj Terminus")?.country).toBe("IN");
    expect(findStation("Goa drop point, varies by operator")).toBeNull();
    // Somebody else's "Central" a continent away is not taken.
    expect(findStation("Central Station", { lat: 15.5, lng: 73.8 })).toBeNull();
    expect(stationsNear(candolim, 30).map((s) => s.name)).toContain("Thivim railway station");
  });
});

describe("words that belong to a flight", () => {
  const train = { modes: ["train" as const], terminals: ["Boston South Station"], airports: ["BOS"] };
  it("catches them on a journey by train and leaves a flight trip alone", () => {
    const id = { title: "Photo ID for the flight · REAL ID or passport", detail: "Every adult needs a REAL ID-compliant licence or another TSA-accepted ID to clear the checkpoint." };
    const logan = { title: "Logan to downtown · free Silver Line SL1 · about 20–30 min", detail: "Ride the Silver Line SL1 bus from the arrivals level at any Logan terminal; it is free from the airport." };
    const around = { title: "Getting around Boston", detail: "Two adults can manage on foot and on the MBTA. Use a rideshare for the station run." };
    expect(wayMismatches(id, train).length).toBeGreaterThan(0);
    expect(wayMismatches(logan, train).length).toBeGreaterThan(0);
    expect(wayMismatches(around, train)).toEqual([]);
    expect(wayMismatches(id, { modes: ["flight"], terminals: [], airports: [] })).toEqual([]);
    const fit = fitToWay([id, logan, around], train);
    expect(fit.items).toEqual([around]);
    expect(fit.removed).toHaveLength(2);
    // "No flight needed" is true of a train trip and stays.
    expect(airWording("A direct train, with no flight needed.")).toEqual([]);
    expect(airWording("Check that your return flight from GOX is on the same day.")).toHaveLength(1);
  });
});
