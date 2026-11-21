import { TasteProfile, TRAITS } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import type { DuelSpec } from "../contracts";
import { applyTasteEvidence, initialTaste, MIN_DUEL_GAIN, pickDuel, traitSeparation } from "./taste";

const duel = (trait: DuelSpec["trait"], label: string = trait): DuelSpec => ({ trait, a: { label: `${label} A`, image: null, delta: -0.2 }, b: { label: `${label} B`, image: null, delta: 0.2 } });

describe("initialTaste", () => {
  it("starts all 12 traits at mean 0.5, uncertainty 0.6", () => {
    const t = initialTaste([]);
    expect(Object.keys(t.traits).sort()).toEqual([...TRAITS].sort());
    expect(TRAITS).toHaveLength(12);
    for (const trait of TRAITS) expect(t.traits[trait]).toEqual({ mean: 0.5, uncertainty: 0.6 });
    expect(t.evidence).toEqual([]);
    expect(() => TasteProfile.parse(t)).not.toThrow();
  });

  it("applies known memory keys and taste.<trait> keys, and ignores unrelated ones", () => {
    const t = initialTaste([
      { key: "stay.walkable", value: true },
      { key: "taste.beach", value: 0.9 },
      { key: "taste.pace", value: "relaxed" },
      { key: "taste.nightlife", value: { mean: 0.1, uncertainty: 0.2 } },
      { key: "diet", value: "vegetarian" },
      { key: "taste.not_a_trait", value: 1 },
      { key: "taste.culture", value: "who knows" },
      { key: "home.airport", value: "JFK" },
    ]);
    expect(t.traits.walkability.mean).toBe(0.85);
    expect(t.traits.walkability.uncertainty).toBeLessThan(0.6);
    expect(t.traits.beach.mean).toBe(0.9);
    expect(t.traits.pace.mean).toBeLessThan(0.5);
    expect(t.traits.nightlife).toEqual({ mean: 0.1, uncertainty: 0.2 });
    expect(t.traits.culture).toEqual({ mean: 0.5, uncertainty: 0.6 });
    expect(t.traits.food_adventure).toEqual({ mean: 0.5, uncertainty: 0.6 }); // "diet" does not move taste
    expect(() => TasteProfile.parse(t)).not.toThrow();
  });

  it("ignores a known key that was stored as false, clamps numbers, and is order-independent", () => {
    expect(initialTaste([{ key: "stay.walkable", value: false }]).traits.walkability).toEqual({ mean: 0.5, uncertainty: 0.6 });
    expect(initialTaste([{ key: "taste.budget", value: 7 }]).traits.budget.mean).toBe(1);
    const memories = [{ key: "stay.walkable", value: true }, { key: "stay.central", value: true }, { key: "taste.walkability", value: 0.6 }];
    const a = initialTaste(memories);
    expect(initialTaste([...memories].reverse())).toEqual(a);
    expect(a.traits.walkability.mean).toBeCloseTo((0.85 + 0.8 + 0.6) / 3, 5);
    expect(a.traits.walkability.uncertainty).toBeLessThan(0.3); // agreement tightens it further
  });
});

describe("applyTasteEvidence", () => {
  const base = initialTaste([]);

  it("moves the mean by delta, shrinks uncertainty and appends the evidence", () => {
    const next = applyTasteEvidence(base, { trait: "beach", delta: 0.2, why: "Chose the beach villa", seq: 7 });
    expect(next.traits.beach.mean).toBeCloseTo(0.7, 10);
    expect(next.traits.beach.uncertainty).toBeCloseTo(0.36, 10);
    expect(next.evidence).toEqual([{ seq: 7, trait: "beach", delta: 0.2, why: "Chose the beach villa" }]);
    expect(next.traits.culture).toEqual(base.traits.culture);
  });

  it("clamps to 0..1, keeps shrinking, never reaches zero uncertainty", () => {
    let t = base;
    for (let i = 0; i < 12; i++) t = applyTasteEvidence(t, { trait: "pace", delta: 0.3, why: "packed days", seq: i });
    expect(t.traits.pace.mean).toBe(1);
    expect(t.traits.pace.uncertainty).toBeGreaterThan(0);
    expect(t.traits.pace.uncertainty).toBeLessThan(0.06);
    expect(applyTasteEvidence(base, { trait: "pace", delta: -3, why: "", seq: 1 }).traits.pace.mean).toBe(0);
    expect(t.evidence).toHaveLength(12);
    expect(() => TasteProfile.parse(t)).not.toThrow();
  });

  it("does not mutate the profile it is given", () => {
    const snapshot = JSON.stringify(base);
    applyTasteEvidence(base, { trait: "beach", delta: 0.2, why: "x", seq: 1 });
    expect(JSON.stringify(base)).toBe(snapshot);
  });
});

describe("pickDuel", () => {
  const bank = [duel("beach"), duel("pace"), duel("culture"), duel("pace", "pace again")];

  it("asks about the most uncertain trait, in bank order on ties", () => {
    const fresh = initialTaste([]);
    expect(pickDuel({ taste: fresh, bank, asked: [] })).toMatchObject({ trait: "beach", infoGain: 0.6 });
    const knowsBeach = applyTasteEvidence(fresh, { trait: "beach", delta: 0.2, why: "x", seq: 1 });
    const next = pickDuel({ taste: knowsBeach, bank, asked: [] });
    expect(next?.trait).toBe("pace");
    expect(next?.a.label).toBe("pace A");
  });

  it("skips traits already asked", () => {
    const fresh = initialTaste([]);
    expect(pickDuel({ taste: fresh, bank, asked: ["beach", "pace"] })?.trait).toBe("culture");
    expect(pickDuel({ taste: fresh, bank, asked: ["beach", "pace", "culture"] })).toBeNull();
    expect(pickDuel({ taste: fresh, bank: [], asked: [] })).toBeNull();
  });

  it("weighs uncertainty by how much the trait separates the current candidates", () => {
    const fresh = initialTaste([]);
    const candidateTags = [{ beach: 0.5, culture: 0.1 }, { beach: 0.55, culture: 0.9 }, { beach: 0.5, culture: 0.5 }];
    const pick = pickDuel({ taste: fresh, bank, asked: [], candidateTags });
    expect(pick?.trait).toBe("culture"); // candidates barely differ on beach, a lot on culture
    expect(pick?.infoGain).toBeCloseTo(0.6 * traitSeparation("culture", candidateTags), 4);
    expect(traitSeparation("culture", candidateTags)).toBeGreaterThan(traitSeparation("beach", candidateTags));
    expect(traitSeparation("beach", [{ beach: 0 }, { beach: 1 }])).toBe(1);
    expect(traitSeparation("nature", candidateTags)).toBe(0); // nobody tags it
  });

  it("returns null when the best gain is under the threshold", () => {
    let t = initialTaste([]);
    for (const trait of ["beach", "pace", "culture"] as const) for (let i = 0; i < 5; i++) t = applyTasteEvidence(t, { trait, delta: 0, why: "x", seq: i });
    expect(t.traits.beach.uncertainty).toBeLessThan(MIN_DUEL_GAIN);
    expect(pickDuel({ taste: t, bank, asked: [] })).toBeNull();
    // Uncertain, but the candidates are identical on every trait in the bank: nothing to learn that would change the pick.
    const same = [{ beach: 0.7, pace: 0.4, culture: 0.6 }, { beach: 0.7, pace: 0.4, culture: 0.6 }];
    expect(pickDuel({ taste: initialTaste([]), bank, asked: [], candidateTags: same })).toBeNull();
    // An empty candidate list means "no candidates yet": fall back to pure uncertainty.
    expect(pickDuel({ taste: initialTaste([]), bank, asked: [], candidateTags: [] })?.trait).toBe("beach");
  });
});
