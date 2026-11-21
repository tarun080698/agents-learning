import { Scores } from "@trip/protocol";
import type { OptionRole, TasteProfile } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import type { Ranked } from "../contracts";
import { beachVilla, brief, flightCandidates, flightViaIcn, gardenHomestay, HOI_AN_CENTER, hoiAnStayCandidates, riversideBoutique, routeCandidates } from "./fixtures";
import { fitScore, rankFlights, rankRoutes, rankStays, rankWeights, shrunkQuality } from "./rank";
import { applyTasteEvidence, initialTaste } from "./taste";

const neutral = initialTaste([]);
const walker = initialTaste([{ key: "stay.walkable", value: true }]);
const roleOf = (r: Ranked[], role: OptionRole): string | undefined => r.find((x) => x.role === role)?.id;
const scoreOf = (r: Ranked[], id: string) => r.find((x) => x.id === id)?.scores;

function expectWellFormed(r: Ranked[], inputIds: string[]): void {
  expect(r.map((x) => x.id).sort()).toEqual([...inputIds].sort());
  for (let i = 1; i < r.length; i++) expect(r[i - 1]?.scores.total ?? 0).toBeGreaterThanOrEqual(r[i]?.scores.total ?? 0); // best first
  for (const x of r) {
    expect(() => Scores.parse(x.scores)).not.toThrow();
    for (const k of ["fit", "value", "logistics", "quality", "risk"] as const) {
      expect(x.scores[k]).toBeGreaterThanOrEqual(0);
      expect(x.scores[k]).toBeLessThanOrEqual(1);
    }
  }
  const roles = r.filter((x) => x.role !== null);
  const expected: OptionRole[] = ["best_fit", "best_value", "wildcard"].slice(0, Math.min(3, r.length)) as OptionRole[];
  expect(roles.map((x) => x.role).sort()).toEqual([...expected].sort());
  expect(new Set(roles.map((x) => x.id)).size).toBe(roles.length); // distinct ids
  if (r.length > 0) expect(r[0]?.role).toBe("best_fit");
}

describe("fitScore and weights", () => {
  it("is neutral without tags or without knowledge, and moves with taste", () => {
    expect(fitScore(neutral, {})).toBe(0.5);
    expect(fitScore(neutral, { beach: 1 })).toBe(0.5);
    const beachLover = applyTasteEvidence(neutral, { trait: "beach", delta: 0.4, why: "picked the beach", seq: 1 });
    const beachAvoider = applyTasteEvidence(neutral, { trait: "beach", delta: -0.4, why: "skipped the beach", seq: 1 });
    expect(fitScore(beachLover, { beach: 0.9 })).toBeGreaterThan(0.5);
    expect(fitScore(beachLover, { beach: 0.1 })).toBeLessThan(0.5);
    expect(fitScore(beachAvoider, { beach: 0.9 })).toBeLessThan(0.5);
  });

  it("counts confident traits more than uncertain ones", () => {
    const unsure: TasteProfile = { traits: { ...neutral.traits, beach: { mean: 0.9, uncertainty: 0.9 } }, evidence: [] };
    const sure: TasteProfile = { traits: { ...neutral.traits, beach: { mean: 0.9, uncertainty: 0.1 } }, evidence: [] };
    expect(fitScore(sure, { beach: 1 })).toBeGreaterThan(fitScore(unsure, { beach: 1 }));
  });

  it("keeps positive weights summing to 1 and leans on value for frugal travellers", () => {
    const frugal = initialTaste([{ key: "budget.frugal", value: true }]);
    for (const kind of ["stay", "flight", "route"] as const) {
      const w = rankWeights(frugal, kind);
      expect(w.fit + w.value + w.logistics + w.quality).toBeCloseTo(1, 10);
    }
    expect(rankWeights(frugal, "stay").value).toBeGreaterThan(rankWeights(neutral, "stay").value);
  });

  it("shrinks ratings with few reviews toward the prior", () => {
    expect(shrunkQuality(4.9, 8)).toBeLessThan(shrunkQuality(4.7, 800));
    expect(shrunkQuality(null, null)).toBe(0.5);
    expect(shrunkQuality(9.4, 500)).toBeCloseTo(shrunkQuality(4.7, 500), 10); // 10-point scale
  });
});

describe("rankStays", () => {
  const ctx = { taste: walker, brief: brief(), center: HOI_AN_CENTER };
  const r = rankStays(hoiAnStayCandidates, ctx);

  it("returns every candidate best-first with three distinct roles", () => {
    expectWellFormed(r, hoiAnStayCandidates.map((c) => c.id));
  });

  it("matches the walkthrough: riverside boutique fits, garden homestay is the value pick, beach villa the wildcard", () => {
    expect(roleOf(r, "best_fit")).toBe("stay-riverside");
    expect(roleOf(r, "best_value")).toBe("stay-garden");
    expect(roleOf(r, "wildcard")).toBe("stay-villa");
  });

  it("does not let the cheapest option be best_value when its quality is far below the best", () => {
    const hostel = scoreOf(r, "stay-hostel");
    const garden = scoreOf(r, "stay-garden");
    expect(hostel?.value ?? 0).toBeGreaterThan(garden?.value ?? 1); // cheaper...
    expect(hostel?.quality ?? 1).toBeLessThan(0.85 * Math.max(...r.map((x) => x.scores.quality))); // ...but under the floor
    expect(r.find((x) => x.id === "stay-hostel")?.role).toBeNull();
  });

  it("scores logistics from the walk to the centre, falling back to distance", () => {
    expect(scoreOf(r, "stay-riverside")?.logistics ?? 0).toBeGreaterThan(scoreOf(r, "stay-garden")?.logistics ?? 1);
    expect(scoreOf(r, "stay-villa")?.logistics ?? 1).toBeLessThan(0.2); // ~3.7 km from Old Town, no walk time given
  });

  it("treats estimates and missing data as riskier", () => {
    expect(scoreOf(r, "stay-hostel")?.risk ?? 0).toBeGreaterThan(scoreOf(r, "stay-riverside")?.risk ?? 1);
    const live = rankStays([{ id: "a", title: "a", data: { ...riversideBoutique, price: { ...riversideBoutique.price, freshness: "live" } } }], ctx);
    const estimate = rankStays([{ id: "a", title: "a", data: { ...riversideBoutique, price: { ...riversideBoutique.price, freshness: "estimate" } } }], ctx);
    expect(estimate[0]?.scores.risk ?? 0).toBeGreaterThan(scoreOf(r, "stay-riverside")?.risk ?? 1);
    expect(scoreOf(r, "stay-riverside")?.risk ?? 0).toBeGreaterThan(live[0]?.scores.risk ?? 1);
  });

  it("follows taste: a beach lover who does not need to walk gets the villa first", () => {
    let taste = initialTaste([{ key: "taste.walkability", value: 0.1 }, { key: "taste.beach", value: 0.95 }, { key: "taste.comfort", value: 0.9 }, { key: "taste.budget", value: 0.9 }]);
    taste = applyTasteEvidence(taste, { trait: "beach", delta: 0.05, why: "picked sand over lanterns", seq: 3 });
    const beachy = rankStays(hoiAnStayCandidates, { ...ctx, taste });
    expectWellFormed(beachy, hoiAnStayCandidates.map((c) => c.id));
    expect(scoreOf(beachy, "stay-villa")?.fit ?? 0).toBeGreaterThan(scoreOf(beachy, "stay-riverside")?.fit ?? 1);
    expect(scoreOf(beachy, "stay-villa")?.total ?? 0).toBeGreaterThan(scoreOf(r, "stay-villa")?.total ?? 1);
  });

  it("hands out fewer roles for fewer candidates", () => {
    expect(rankStays([], ctx)).toEqual([]);
    const one = rankStays(hoiAnStayCandidates.slice(0, 1), ctx);
    expect(one.map((x) => x.role)).toEqual(["best_fit"]);
    const two = rankStays([{ id: "b", title: "b", data: gardenHomestay }, { id: "a", title: "a", data: riversideBoutique }], ctx);
    expect(two.map((x) => x.role).sort()).toEqual(["best_fit", "best_value"]);
    expectWellFormed(two, ["a", "b"]);
  });

  it("is deterministic, order-independent and breaks ties by id", () => {
    expect(rankStays(hoiAnStayCandidates, ctx)).toEqual(r);
    expect(rankStays([...hoiAnStayCandidates].reverse(), ctx)).toEqual(r);
    const twins = rankStays(["c", "a", "b"].map((id) => ({ id, title: id, data: beachVilla })), ctx);
    expect(twins.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(twins.map((x) => x.role)).toEqual(["best_fit", "best_value", "wildcard"]);
  });

  it("values the same room less when the budget is tighter", () => {
    const tight = rankStays(hoiAnStayCandidates, { ...ctx, brief: brief({ budget: { level: "low", cap: 600, currency: "USD" } }) });
    expect(scoreOf(tight, "stay-villa")?.value ?? 1).toBeLessThan(scoreOf(r, "stay-villa")?.value ?? 0);
  });
});

describe("rankFlights", () => {
  const ctx = { taste: neutral, brief: brief() };
  const r = rankFlights(flightCandidates, ctx);

  it("returns every candidate best-first with three distinct roles", () => {
    expectWellFormed(r, flightCandidates.map((c) => c.id));
  });

  it("picks the one-stop that lands mid-morning over cheaper flights that lose day 1", () => {
    expect(roleOf(r, "best_fit")).toBe("fl-icn");
    expect(roleOf(r, "best_value")).toBe("fl-tpe");
    expect(scoreOf(r, "fl-icn")?.logistics ?? 0).toBeGreaterThan(scoreOf(r, "fl-tpe")?.logistics ?? 1); // 10:40 vs 21:30 arrival
    expect(scoreOf(r, "fl-tpe")?.value ?? 0).toBeGreaterThan(scoreOf(r, "fl-icn")?.value ?? 1);
  });

  it("penalizes extra stops, red-eyes and unknowns", () => {
    const two = scoreOf(r, "fl-2stop");
    expect(two?.logistics ?? 1).toBeLessThan(scoreOf(r, "fl-tpe")?.logistics ?? 0);
    expect(two?.risk ?? 0).toBeGreaterThan(scoreOf(r, "fl-icn")?.risk ?? 1); // estimate fare, missing times, tight connections
    expect(scoreOf(r, "fl-nrt")?.risk ?? 1).toBeLessThan(scoreOf(r, "fl-icn")?.risk ?? 0); // live fare
  });

  it("drops the arrival score when the outbound lands after 14:00", () => {
    const at = (arriveLocal: string) => rankFlights([{ id: "x", title: "x", data: { ...flightViaIcn, outbound: { ...flightViaIcn.outbound, arriveLocal } } }], ctx)[0]?.scores.logistics ?? 0;
    expect(at("2027-02-22T13:55")).toBe(at("2027-02-22T09:00"));
    expect(at("2027-02-22T18:00")).toBeLessThan(at("2027-02-22T13:55"));
    expect(at("2027-02-22T22:30")).toBeLessThan(at("2027-02-22T18:00"));
  });

  it("multiplies per-person fares by the party size", () => {
    const perPerson = { ...flightViaIcn, price: { ...flightViaIcn.price, amount: 560, basis: "per_person" as const } };
    const pair = brief({ travelers: { adults: 2, children: 0 } });
    const a = rankFlights([{ id: "x", title: "x", data: perPerson }], { taste: neutral, brief: pair });
    const b = rankFlights([{ id: "x", title: "x", data: flightViaIcn }], { taste: neutral, brief: pair });
    expect(a).toEqual(b);
  });

  it("is deterministic and order-independent", () => {
    expect(rankFlights([...flightCandidates].reverse(), ctx)).toEqual(r);
  });
});

describe("rankRoutes", () => {
  const ctx = { taste: neutral, brief: brief() };
  const r = rankRoutes(routeCandidates, ctx);

  it("returns every candidate best-first with three distinct roles", () => {
    expectWellFormed(r, routeCandidates.map((c) => c.id));
  });

  it("recommends the central route for four nights in late February", () => {
    expect(roleOf(r, "best_fit")).toBe("route-central");
    const north = scoreOf(r, "route-north");
    expect(north?.logistics ?? 1).toBeLessThan(scoreOf(r, "route-central")?.logistics ?? 0); // three moves in four nights
    expect(north?.risk ?? 0).toBeGreaterThan(scoreOf(r, "route-central")?.risk ?? 1); // "misty", "cold"
  });

  it("penalizes routes whose nights do not match the brief", () => {
    const week = rankRoutes(routeCandidates, { taste: neutral, brief: brief({ nights: 8, dates: { start: null, end: null, hint: null } }) });
    expect(scoreOf(week, "route-central")?.logistics ?? 1).toBeLessThan(scoreOf(r, "route-central")?.logistics ?? 0);
  });

  it("follows taste: a nightlife-and-crowds traveller scores the south higher on fit", () => {
    const taste = initialTaste([{ key: "taste.nightlife", value: 0.95 }, { key: "taste.crowds", value: 0.9 }, { key: "taste.beach", value: 0.05 }]);
    const city = rankRoutes(routeCandidates, { taste, brief: brief() });
    expect(scoreOf(city, "route-south")?.fit ?? 0).toBeGreaterThan(scoreOf(city, "route-central")?.fit ?? 1);
  });

  it("is deterministic and order-independent", () => {
    expect(rankRoutes([...routeCandidates].reverse(), ctx)).toEqual(r);
  });
});
