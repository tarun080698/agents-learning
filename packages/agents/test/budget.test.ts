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

describe("a room for the whole party", () => {
  it("counts a fact that says the place has one, and not a note to go and check", async () => {
    const { sleepsTheParty } = await import("../src/stay_scout/run");
    expect(sleepsTheParty(["Family room for four with a pool view"])).toBe(true);
    expect(sleepsTheParty(["Two connecting rooms on the garden side", "Pool"])).toBe(true);
    expect(sleepsTheParty(["Two-bedroom villa with a private pool"])).toBe(true);
    // The live Bali run: the caveat was read as the fact, so four people were priced into one double.
    expect(sleepsTheParty(["Pool", "Confirm family room or two connecting rooms before booking"])).toBe(false);
    expect(sleepsTheParty(["Ask whether a family room is available"])).toBe(false);
    expect(sleepsTheParty(["Pool and garden", "10-min walk to the beach"])).toBe(false);
  });
});

describe("paid Google lookups", () => {
  it("gives the model a fixed number of place searches per run and makes no request past it", async () => {
    const { placesSearchTool } = await import("../src/shared/tools");
    const tool = placesSearchTool({ add: () => {} } as never, { maxCalls: 0 });
    const out = (await tool.run({ query: "hotel in Hoi An" }, new AbortController().signal)) as { results: unknown[]; note?: string };
    expect(out.results).toEqual([]);
    expect(out.note).toContain("No searches left");
  });

  it("looks around a meal only where the base's own list has nothing close by, four lookups at most", async () => {
    const { needsLook } = await import("../src/food_scout/run");
    const centre = { lat: 41.8819, lng: -87.6278 };
    const known = [0, 1, 2, 3, 4].map((i) => ({ lat: centre.lat + i * 0.001, lng: centre.lng }));
    const far = (i: number): { lat: number; lng: number; name: string } => ({ lat: centre.lat + 0.1 + i * 0.05, lng: centre.lng, name: `far ${i}` });
    // A meal in the middle of the known restaurants needs no search; one ten kilometres out does.
    expect(needsLook([{ ...centre, name: "Loop" }, far(0)], known).map((p) => p.name)).toEqual(["far 0"]);
    expect(needsLook([far(0), far(1), far(2), far(3), far(4), far(5)], known)).toHaveLength(4);
    expect(needsLook([{ ...centre, name: "Loop" }], [])).toHaveLength(1);
  });

  it("asks the Curator for about two and a half activities a day, between 5 and 12 per base", async () => {
    const { poolTarget } = await import("../src/experience_curator/run");
    expect([0, 1, 2, 3, 4, 7, 11].map(poolTarget)).toEqual([5, 5, 8, 10, 12, 12, 12]);
  });
});

describe("a meal the model left without a table", () => {
  it("gets the best table within reach from what the run already found", async () => {
    const { tableFor } = await import("../src/food_scout/run");
    const place = (placeId: string, lat: number, lng: number, rating: number | null, o: { types?: string[]; businessStatus?: string } = {}) => ({ placeId, name: placeId, lat, lng, rating, types: o.types ?? ["restaurant"], businessStatus: o.businessStatus ?? "OPERATIONAL" });
    const oldTown = { name: "Hoi An Old Town", lat: 15.8775, lng: 108.3285 };
    const places = [
      place("far-and-famous", 15.95, 108.33, 4.9), // 8 km away
      place("round-the-corner", 15.878, 108.329, 4.5),
      place("next-door-closed", 15.8776, 108.3286, 4.8, { businessStatus: "CLOSED_TEMPORARILY" }),
      place("a-museum", 15.8777, 108.3287, 4.9, { types: ["museum"] }),
      place("also-near", 15.879, 108.33, 4.4),
    ];
    const slot = { dayIndex: 0, meal: "dinner" as const, near: oldTown, limits: [] };
    expect(tableFor(slot, places, new Set())?.placeId).toBe("round-the-corner");
    // Already used for another meal: the next best nearby.
    expect(tableFor(slot, places, new Set(["round-the-corner"]))?.placeId).toBe("also-near");
    // The plan's own times allow 300 m from the last stop: nothing further is offered.
    expect(tableFor({ ...slot, limits: [{ from: "Old Town", lat: oldTown.lat, lng: oldTown.lng, km: 0.1 }] }, places, new Set())?.placeId).toBe("round-the-corner");
    expect(tableFor({ ...slot, limits: [{ from: "Old Town", lat: 15.6, lng: 108.3285, km: 0.1 }] }, places, new Set())).toBeNull();
    // The caller's own test (open at that hour, has a Maps page) is respected.
    expect(tableFor(slot, places, new Set(), (p) => p.placeId !== "round-the-corner")?.placeId).toBe("also-near");
    expect(tableFor(slot, [], new Set())).toBeNull();
  });
});

describe("filler words", () => {
  it("are recognised so they never reach a traveler as a reason or a dish", async () => {
    const { FILLER } = await import("../src/food_scout/run");
    for (const t of ["Placeholder", "placeholder", "N/A", "n/a", "TBD", "none", "-", "", "..."]) expect(FILLER.test(t), t).toBe(true);
    for (const t of ["Cao lau", "Grilled fish of the day", "None of the usual tourist traps"]) expect(FILLER.test(t), t).toBe(false);
  });
});

describe("dinner after a day out of town", () => {
  it("is back near the stay when the plan leaves time for the ride, and near the last stop when it does not", async () => {
    const { backToTheStay } = await import("../src/food_scout/run");
    expect(backToTheStay(17, 45)).toBe(true); // Tanah Lot to Sanur with 45 minutes in hand
    expect(backToTheStay(17, 15)).toBe(false); // dinner straight after the stop: eat there
    expect(backToTheStay(40, 60)).toBe(false);
    expect(backToTheStay(1.5, 15)).toBe(false); // in town anyway: the usual rule decides
    expect(backToTheStay(null, 45)).toBe(false);
  });
});

describe("how many are travelling", () => {
  it("is at least two when the request says we, us or our, whatever the model counted", async () => {
    const { partyOf } = await import("../src/intake/run");
    expect(partyOf("12 days in Japan in April from San Francisco: Tokyo, Kyoto and somewhere quieter, we like trains and onsens", 1)).toBe(2);
    expect(partyOf("5 nights in Lisbon in May from Boston, we're a couple who love food and slow mornings", 1)).toBe(2);
    expect(partyOf("A week in Rome for our anniversary", 1)).toBe(2);
    expect(partyOf("My wife and I want a beach week", 1)).toBe(2);
    // A count the model did make is kept, and one person is one person.
    expect(partyOf("We are four friends going to Goa", 4)).toBe(4);
    expect(partyOf("JFK to Chicago for a weekend in March", 1)).toBe(1);
    expect(partyOf("Solo trip, just me, though we used to go together", 1)).toBe(1);
    expect(partyOf("Plan a trip for me to Vietnam", 1)).toBe(1);
  });
});
