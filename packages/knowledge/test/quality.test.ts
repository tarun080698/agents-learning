import { describe, expect, it } from "vitest";
import { budgetSteps, cleanWaypoints, describeStop, descriptionOk, fallbackDescription, isGenericStop, lacksWaypoints, levelForCap, needsWaypoints, nightlyBandForCap, tripCostEstimate } from "../src/index";
import { vietnam } from "../src/packs/vietnam";

describe("what a stop has to say for itself", () => {
  it("tells a generic walk from a named place", () => {
    for (const t of ["Old Quarter walk", "Explore the harbour", "Evening stroll", "Wander the lanes", "Hoi An Old Town on foot"]) expect(isGenericStop(t), t).toBe(true);
    for (const t of ["Museum of Cham Sculpture", "Marble Mountains", "Art Institute of Chicago"]) expect(isGenericStop(t), t).toBe(false);
  });

  it("asks for waypoints on walks and on anything over two and a half hours that is not a class, a tour or a show", () => {
    expect(needsWaypoints({ name: "Old Quarter walk", durationMin: 60 })).toBe(true);
    expect(needsWaypoints({ name: "An Bang Beach afternoon", durationMin: 180 })).toBe(true);
    expect(needsWaypoints({ name: "Marble Mountains", durationMin: 150 })).toBe(false);
    expect(needsWaypoints({ name: "Tra Que herb village cooking class", durationMin: 240 })).toBe(false);
    expect(lacksWaypoints({ title: "Old Quarter walk", minutes: 90 })).toBe(true);
    expect(lacksWaypoints({ title: "Old Quarter walk", minutes: 90, waypoints: [{ name: "Hang Ma Street", note: "Paper lanterns." }, { name: "Bach Ma Temple", note: "The oldest temple." }] })).toBe(false);
  });

  it("keeps only waypoints that name one particular thing, four at most", () => {
    const kept = cleanWaypoints([
      { name: "local shops", note: "Browse." }, { name: "Japanese Covered Bridge", note: "Start here." }, { name: "the beach", note: "Swim." }, { name: "Tan Ky Old House", note: "Ten minutes inside." },
      { name: "Japanese Covered Bridge", note: "Again." }, { name: "Old Town walk", note: "The stop itself." }, { name: "Bach Dang riverfront", note: "" },
    ], "Old Town walk");
    expect(kept.map((w) => w.name)).toEqual(["Japanese Covered Bridge", "Tan Ky Old House"]);
  });

  it("accepts a description that says what you do and rejects the name said again or empty praise", () => {
    expect(descriptionOk("Museum of Cham Sculpture", "See the sandstone Shiva and the My Son altar in the first two rooms; allow 75 minutes. Go at opening, before the tour buses.")).toBe(true);
    expect(descriptionOk("Museum of Cham Sculpture", "The Museum of Cham Sculpture is a museum of Cham sculpture.")).toBe(false);
    expect(descriptionOk("Navy Pier", "A popular attraction and a must-see, worth a visit.")).toBe(false);
    expect(descriptionOk("Navy Pier", "")).toBe(false);
  });

  it("builds a description from the listing when the written one is no good, with how long and a tip", () => {
    const d = fallbackDescription({ name: "Field Museum", summary: "Natural history museum with dinosaur skeletons and ancient artefacts.", types: ["museum"], durationMin: 120 });
    expect(d).toMatch(/^Natural history museum with dinosaur skeletons/);
    expect(d).toMatch(/allow about 2 h/);
    expect(descriptionOk("Field Museum", d)).toBe(true);
    expect(describeStop({ name: "Navy Pier", description: "A must-see.", blurb: "Rated 4.6 by 80,000 visitors.", types: ["tourist_attraction"], durationMin: 60 })).toMatch(/allow about 60 min/);
    const good = "Ride the Centennial Wheel for the skyline, then walk to the end of the pier for the lake; allow an hour. Go at dusk when the lights come on.";
    expect(describeStop({ name: "Navy Pier", description: good, durationMin: 60 })).toBe(good);
  });

  it("gives every walk and every long open-ended stop in the Vietnam pack its named waypoints", () => {
    const bare = vietnam.experiences.filter((e) => lacksWaypoints({ title: e.name, minutes: e.durationMin, waypoints: e.waypoints })).map((e) => e.id);
    expect(bare).toEqual([]);
  });
});

describe("what a trip costs before anything is researched", () => {
  it("scales with distance, nights, party and the destination's cost level", () => {
    const chicago = { km: 1180, country: "US" };
    expect(budgetSteps(2, 1, chicago)).toEqual({ lean: 800, mid: 1500, top: 2500 });
    expect(tripCostEstimate(2, 1, "mid", chicago)).toBe(1000);
    expect(tripCostEstimate(7, 2, "mid", chicago)).toBeGreaterThan(tripCostEstimate(2, 1, "mid", chicago) * 3);
    expect(tripCostEstimate(4, 1, "mid", { km: 600, country: "VN" })).toBeLessThan(tripCostEstimate(4, 1, "mid", { km: 600, country: "US" }));
    // A short hop that a train or a coach covers is not priced like a flight.
    expect(tripCostEstimate(2, 1, "mid", { km: 300, country: "US" })).toBeLessThan(tripCostEstimate(2, 1, "mid", chicago));
    expect(levelForCap(700, 2, 1, chicago)).toBe("low");
    expect(levelForCap(1500, 2, 1, chicago)).toBe("mid");
    expect(levelForCap(1501, 2, 1, chicago)).toBe("high");
  });

  it("leaves for the rooms what the fare and the days do not take, inside what the destination allows", () => {
    const tight = nightlyBandForCap(900, 2, "mid", { adults: 1, children: 0 }, { km: 1180, country: "US" });
    const roomy = nightlyBandForCap(2500, 2, "high", { adults: 1, children: 0 }, { km: 1180, country: "US" });
    expect(tight.max).toBeGreaterThanOrEqual(90);
    expect(tight.max).toBeLessThan(330);
    expect(roomy.max).toBeGreaterThan(330);
    expect(tight.min).toBeLessThan(tight.max);
  });
});

import { coverSignatures, matchMeals, mealSlotsOf, reasonAgrees, type Table } from "../src/index";

describe("dining: signature dishes and written reasons", () => {
  const t = (id: string, name: string, lat: number, lng: number, o: Partial<Table> = {}): Table => ({ placeId: id, name, lat, lng, rating: 4.5, reviewCount: 800, priceLevel: 2, tags: ["vietnamese"], hours: null, mapsUrl: null, photo: null, ...o });
  const days = [{ index: 0, date: "2027-02-22", items: [
    { type: "transfer", title: "Transfer to Riverside", start: "11:00", end: "11:40", lat: 15.877, lng: 108.326 },
    { type: "meal", title: "Lunch", start: "12:00", end: "13:00", lat: null, lng: null },
    { type: "activity", title: "Old Town", start: "14:00", end: "16:00", lat: 15.878, lng: 108.327 },
    { type: "meal", title: "Dinner", start: "18:30", end: "19:30", lat: null, lng: null },
    { type: "meal", title: "Lunch · Already Named", start: "12:00", end: "13:00", lat: 15.87, lng: 108.32, placeId: "x" },
  ] }];
  const pool = [t("a", "Pho Corner", 15.8771, 108.3261, { rating: 4.8 }), t("b", "Noodle House", 15.8781, 108.3271, { rating: 4.7 }), t("c", "Cao Lau Thanh", 15.879, 108.328, { rating: 4.2 }), t("far", "Cao Lau Far", 16.5, 108.9)];

  it("reads every open lunch and dinner off the day plan as a slot, coming from the stay when nothing precedes it", () => {
    const slots = mealSlotsOf(days);
    expect(slots.map((s) => `${s.meal}@${s.startMin}`)).toEqual(["lunch@720", "dinner@1110"]);
    expect(slots[0]?.from).toEqual({ lat: 15.877, lng: 108.326 });
    expect(slots[1]?.gapBefore).toBe(150);
  });

  it("puts each signature dish on the plan at least once, at a place in reach, and prefers must-try places", () => {
    const slots = mealSlotsOf(days);
    const o = { budget: "mid" as const, dietary: [] };
    const plain = matchMeals(slots, pool, o);
    expect(plain.map((m) => m.table.placeId).sort()).toEqual(["a", "b"]);
    const covered = coverSignatures(plain, pool, [{ dish: "Cao lau", placeIds: ["far", "c"], note: "" }, { dish: "Pho", placeIds: ["a"], note: "" }], o);
    expect(covered.matches.map((m) => m.table.placeId)).toContain("c");
    expect(covered.matches.map((m) => m.table.placeId)).toContain("a");
    expect(covered.matches.map((m) => m.table.placeId)).not.toContain("far");
    expect(covered.dishOf).toEqual({ c: "Cao lau", a: "Pho" });
    expect(matchMeals(slots, pool, { ...o, prefer: { c: 30 } }).map((m) => m.table.placeId)).toContain("c");
  });

  it("throws out a written reason that contradicts the listing and keeps one that agrees with it", () => {
    const table = t("a", "Pho Corner", 0, 0, { rating: 4.6, reviewCount: 2100, priceLevel: 1 });
    expect(reasonAgrees("A reliable bowl of pho rated 4.6, five minutes from the Old Town gate.", table, { minutesFrom: 5 })).toBe(true);
    expect(reasonAgrees("Rated 4.9 and loved by locals for its broth.", table)).toBe(false);
    expect(reasonAgrees("Fine dining with a tasting menu worth dressing up for.", table)).toBe(false);
    expect(reasonAgrees("A budget-friendly cheap bowl after the museum.", { ...table, priceLevel: 4 })).toBe(false);
    expect(reasonAgrees("Just a 3-minute walk from your last stop.", table, { minutesFrom: 25 })).toBe(false);
    expect(reasonAgrees("The best Italian pasta in town, made fresh daily.", table)).toBe(false);
    expect(reasonAgrees("Better than Noodle House across the road for breakfast.", table, { otherNames: ["Noodle House", "Pho Corner"] })).toBe(false);
    expect(reasonAgrees("A fully vegetarian kitchen cooking the local classics.", table)).toBe(false);
    expect(reasonAgrees("Good.", table)).toBe(false);
  });
});
