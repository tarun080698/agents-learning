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

  it("shares the Food Scout's searches between the bases, most meals first, and keeps two for far-off meals", async () => {
    const { MAX_LOOKUPS, searchPlan } = await import("../src/food_scout/run");
    const plan = (...meals: number[]): number[] => [...searchPlan(meals.map((m, i) => ({ id: `b${i}`, meals: m }))).values()];
    expect(plan(6)).toEqual([4]);
    expect(plan(2, 5)).toEqual([4, 4]);
    expect(plan(6, 8, 8)).toEqual([2, 3, 3]);
    expect(plan(1, 1, 4, 1, 3, 1)).toEqual([1, 1, 2, 1, 2, 1]);
    for (const n of [1, 2, 3, 4, 5, 6]) expect(plan(...Array.from({ length: n }, () => 3)).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(MAX_LOOKUPS - 2);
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

describe("a fee for the whole party", () => {
  it("spells out the arithmetic so the sum is never read as one person's price", async () => {
    const { perHead } = await import("../src/logistics_officer/run");
    expect(perHead("Apply for the e-VOA online before you fly.", "entry", 140, 4)).toBe("Apply for the e-VOA online before you fly. The $140 is for your party: 4 × $35.");
    expect(perHead("Apply for the e-VOA online before you fly.", "entry", 35, 1)).toBe("Apply for the e-VOA online before you fly.");
    expect(perHead("IDR 500,000 each: 4 x $35.", "entry", 140, 4)).toBe("IDR 500,000 each: 4 x $35.");
    expect(perHead("A local SIM costs about $10.", "connectivity", 20, 2)).toBe("A local SIM costs about $10.");
    expect(perHead("No fee.", "entry", 0, 4)).toBe("No fee.");
  });

  it("measures how far a table may be by the way people move", async () => {
    const { reachKm } = await import("../src/food_scout/run");
    expect(reachKm(10)).toBeCloseTo(0.83, 1); // ten minutes is a walk
    expect(reachKm(20)).toBeCloseTo(3.67, 1); // twenty is a short ride across town
    expect(reachKm(60)).toBeGreaterThan(25); // an hour reaches the next town
    expect(reachKm(0)).toBe(0.4);
  });
});

describe("a base the Curator passed over", () => {
  it("is filled in code from the sights Google returned for it, best first, never a hotel or a restaurant", async () => {
    const { coverTarget, rankSights, sightActivity } = await import("../src/experience_curator/run");
    expect([1, 2, 3, 4, 7].map(coverTarget)).toEqual([5, 8, 11, 14, 18]);
    const place = (placeId: string, name: string, types: string[], rating: number, reviewCount: number, extra: Record<string, unknown> = {}) => ({
      placeId, name, address: "", lat: 35.0 + reviewCount / 1e7, lng: 135.77, rating, reviewCount, priceLevel: null, types, businessStatus: "OPERATIONAL", photoRefs: [], editorialSummary: null,
      googleMapsUri: `https://maps.google.com/?cid=${placeId}`, ...extra,
    });
    const found = [
      place("a", "Kiyomizu-dera", ["tourist_attraction", "place_of_worship"], 4.6, 60000),
      place("b", "Hotel Granvia", ["lodging"], 4.5, 9000),
      place("c", "Ichiran Ramen", ["restaurant"], 4.4, 12000),
      place("d", "Nishiki Market", ["market", "tourist_attraction"], 4.3, 40000),
      place("e", "Kyoto National Museum", ["museum"], 4.4, 9000),
      place("f", "A closed garden", ["park"], 4.7, 5000, { businessStatus: "CLOSED_TEMPORARILY" }),
      place("g", "Poorly rated tower", ["tourist_attraction"], 3.6, 20000),
    ] as never[];
    expect(rankSights(found).map((p: { name: string }) => p.name)).toEqual(["Kiyomizu-dera", "Nishiki Market", "Kyoto National Museum"]);
    const base = { id: "kyoto", lat: 35.0116, lng: 135.7681 };
    const made = sightActivity(found[4] as never, base, "2026-11-21T00:00:00.000Z");
    expect(made).toMatchObject({ id: "kyoto-kyoto-national-museum", baseId: "kyoto", name: "Kyoto National Museum", durationMin: 120, indoor: true, price: null, bestTime: "any" });
    expect(made?.priority).toBeGreaterThanOrEqual(0.4);
    expect(made?.priority).toBeLessThanOrEqual(0.7);
    expect(made?.sources[0]?.url).toContain("maps.google.com");
    // A ticket counter or a transfer desk is not something to visit, however well rated.
    const { NOT_A_VISIT } = await import("../src/experience_curator/run");
    for (const n of ["Tiket Penida Fastboat", "Fast Boat to Gili island- Nusa penida -Lembongan", "Bali Airport Transfer", "Sanur Car Rental"]) expect(NOT_A_VISIT.test(n), n).toBe(true);
    for (const n of ["Sanur Beach", "Taman Safari", "Turtle Conservation And Education Center", "Kyoto Railway Museum"]) expect(NOT_A_VISIT.test(n), n).toBe(false);
    expect(rankSights([place("z", "Tiket Penida Fastboat", ["tourist_attraction"], 4.9, 5000)] as never[])).toEqual([]);
    // Something two hours away is not a stop in this base.
    expect(sightActivity({ ...(found[0] as unknown as object), lat: 36.2 } as never, base, "2026-11-21T00:00:00.000Z")).toBeNull();
  });
});

describe("what a meal costs", () => {
  it("is held under what that price level costs a head where the trip is, and under a mid-priced meal on a budget trip", async () => {
    const { mealCost } = await import("../src/food_scout/run");
    // Goa, live: a "$$$" dinner for two friends on a budget came back at $140.
    expect(mealCost(140, "$$$", 2, "GOX", "low")).toBeLessThanOrEqual(45);
    expect(mealCost(140, "$$$", 2, "GOX", "high")).toBeLessThanOrEqual(100);
    // A believable estimate is left alone.
    expect(mealCost(24, "$$", 2, "GOX", "low")).toBe(24);
    expect(mealCost(180, "$$$", 2, "JFK", "mid")).toBe(180);
    expect(mealCost(900, "$$$", 2, "JFK", "mid")).toBeLessThanOrEqual(320);
    expect(mealCost(0.2, "$", 1, "DAD", "mid")).toBe(1);
  });
});

describe("the carrier and the airport a flight really uses", () => {
  it("keeps the airline a plain name and moves the leg to the airport the remark names", async () => {
    const { readCarrier } = await import("../src/flight_scout/run");
    // Goa, live: the leg said GOI while the airline field said the flight leaves from Mopa.
    expect(readCarrier("IndiGo (nonstop from Mopa GOX, not GOI)", "GOI", "BOM")).toEqual({ airline: "IndiGo", from: "GOX", to: "BOM" });
    expect(readCarrier("IndiGo (from GOX, not GOI)", "BOM", "GOI")).toEqual({ airline: "IndiGo", from: "BOM", to: "GOX" });
    expect(readCarrier("IndiGo 6E-261 (nonstop)", "BOM", "GOI")).toEqual({ airline: "IndiGo", from: "BOM", to: "GOI" });
    expect(readCarrier("Air India Express IX-1238 (nonstop)", "BOM", "GOI").airline).toBe("Air India Express");
    expect(readCarrier("Korean Air", "JFK", "DAD")).toEqual({ airline: "Korean Air", from: "JFK", to: "DAD" });
    // Remarks without brackets are remarks all the same.
    expect(readCarrier("Air India Express nonstop BOM-GOI", "BOM", "GOI").airline).toBe("Air India Express");
    expect(readCarrier("ANA , nonstop SFO to NRT", "SFO", "NRT").airline).toBe("ANA");
    expect(readCarrier("United, nonstop KIX to SFO", "KIX", "SFO").airline).toBe("United");
    expect(readCarrier("Delta Air Lines", "JFK", "ORD").airline).toBe("Delta Air Lines");
    // A hub named in a remark is not a sibling of either end: nothing moves.
    expect(readCarrier("Philippine Airlines (via MNL)", "JFK", "DAD")).toEqual({ airline: "Philippine Airlines", from: "JFK", to: "DAD" });
  });

  it("says what a bill comes to a head, and lands the Goa dinner in a sane band", async () => {
    const { eachNote, mealCost } = await import("../src/food_scout/run");
    const bill = mealCost(140, "$$$", 2, "GOX", "low");
    expect(bill / 2).toBeGreaterThanOrEqual(8);
    expect(bill / 2).toBeLessThanOrEqual(25);
    expect(eachNote("Goan fish thali by the river", bill, 2)).toBe(`Goan fish thali by the river. ≈ $${Math.round(bill / 2)} each.`);
    expect(eachNote("", 24, 2)).toBe("≈ $12 each.");
    expect(eachNote("Great for one", 12, 1)).toBe("Great for one");
  });
});

describe("the restaurant pool and the matcher", () => {
  it("turns a Google place into a candidate table and matches meals from the pool in code", async () => {
    const { toCandidate } = await import("../src/food_scout/run");
    const { matchMeals, shutAt, suitsDiet } = await import("@trip/knowledge");
    const place = (placeId: string, name: string, types: string[], lat: number, rating: number, priceLevel: number | null, periods: { day: number; open: string; close: string | null }[] = []) => ({
      placeId, name, address: null, lat, lng: 108.3285, rating, reviewCount: 800, priceLevel, types, photoRefs: [], businessStatus: "OPERATIONAL", googleMapsUri: `https://maps.google.com/?cid=${placeId}`,
      ...(periods.length ? { regularOpeningHours: { weekdayDescriptions: [], periods } } : {}),
    });
    const everyDay = (open: string, close: string) => [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open, close }));
    const raw = [
      place("a", "Morning Glory Vietnamese Kitchen", ["vietnamese_restaurant", "restaurant"], 15.8776, 4.6, 2, everyDay("10:00", "22:00")),
      place("b", "Hoi An Roastery", ["cafe", "coffee_shop"], 15.8777, 4.7, 1, everyDay("07:00", "18:00")),
      place("c", "Seafood Grill Far Away", ["seafood_restaurant", "restaurant"], 16.05, 4.9, 3, everyDay("11:00", "23:00")),
      place("d", "Minh Hien Vegetarian", ["vegetarian_restaurant", "restaurant"], 15.8779, 4.5, 1, everyDay("09:00", "21:00")),
      place("e", "Closed On Mondays Bistro", ["restaurant"], 15.8775, 4.8, 2, [2, 3, 4, 5, 6, 0].map((day) => ({ day, open: "11:00", close: "22:00" }))),
      place("f", "Japanese Bridge", ["tourist_attraction"], 15.8771, 4.5, null),
    ];
    const pool = raw.map((x) => toCandidate(x as never)).filter((x): x is NonNullable<typeof x> => x !== null);
    expect(pool.map((c) => c.placeId)).toEqual(["a", "b", "c", "d", "e"]); // a bridge is not a table
    expect(pool[0]).toMatchObject({ tags: expect.arrayContaining(["vietnamese"]), hours: expect.arrayContaining([{ day: 1, open: 600, close: 1320 }]) });
    expect(shutAt(pool[4]!, 1, 12 * 60)).toBe(true);
    expect(suitsDiet(pool[2]!, ["vegetarian"])).toBe(false);

    const oldTown = { lat: 15.8775, lng: 108.3285 };
    const slot = (dayIndex: number, meal: "lunch" | "dinner", startMin: number) => ({ dayIndex, meal, weekday: 1, startMin, from: oldTown, to: null, gapBefore: 30, gapAfter: null });
    const got = matchMeals([slot(0, "lunch", 12 * 60), slot(0, "dinner", 18 * 60 + 30), slot(1, "lunch", 12 * 60)], pool, { budget: "mid", dietary: [] });
    // Three meals, three different tables, all a walk away; the far seafood grill and the bistro shut on Mondays are never used.
    expect(got).toHaveLength(3);
    expect(new Set(got.map((m) => m.table.placeId)).size).toBe(3);
    expect(got.every((m) => m.minutesFrom <= 20)).toBe(true);
    expect(got.map((m) => m.table.placeId)).not.toContain("c");
    expect(got.map((m) => m.table.placeId)).not.toContain("e");
    expect(got.find((m) => m.slot.meal === "dinner")?.table.tags).not.toContain("cafe"); // a cafe is not dinner
    // A vegetarian gets the vegetarian kitchen, never the grill.
    expect(matchMeals([slot(0, "dinner", 18 * 60 + 30)], pool, { budget: "low", dietary: ["vegetarian"] })[0]?.table.placeId).toBe("d");
    // Nothing within twenty minutes: the slot is left open rather than sent across the province.
    expect(matchMeals([{ ...slot(0, "lunch", 12 * 60), from: { lat: 15.3, lng: 108.9 } }], pool, { budget: "mid", dietary: [] })).toEqual([]);
  });
});
