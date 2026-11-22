import { AGENT_IO, type AgentOutput } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { applyMusts, checkMusts, mustHaves } from "../src/stay_scout/musts";
import { sleepsTheParty } from "../src/stay_scout/run";
import stored from "./fixtures/stays.json";
import { briefFrom } from "./fixtures";

type Candidate = AgentOutput<"stay_scout">["candidates"][number];
type Run = { brief: Record<string, unknown>; constraints: string[]; candidates: Candidate[] };
const [first, refined] = (stored as unknown as { bali: Run[] }).bali as [Run, Run];
const inputOf = (r: Run) => ({ brief: briefFrom(r.brief), constraints: r.constraints });
const named = (cs: Candidate[], name: string) => cs.find((c) => c.title === name)!;

describe("stay scout: must-haves are confirmed, never assumed", () => {
  it("reads the refine: a pool, and a family room or two connecting rooms", () => {
    expect(refined.constraints[0]).toMatch(/^must have a pool and a family room or two connecting rooms \(compared with/);
    expect(mustHaves(inputOf(refined)).map((m) => m.label)).toEqual(["family room or connecting rooms", "pool"]);
    // With no refine, the party itself (two adults, two children) still needs a room that sleeps four.
    expect(mustHaves(inputOf(first)).map((m) => m.label)).toEqual(["family room or connecting rooms for 4"]);
    expect(mustHaves({ brief: briefFrom({ travelers: { adults: 2, children: 0 } }), constraints: ["cheaper (compared with X: $45 a night)", "no pool needed"] })).toEqual([]);
  });

  it("Bali, the refined search: neither stored option confirms the room, and both now say so in data", () => {
    const out = applyMusts(refined.candidates, mustHaves(inputOf(refined)));
    const sari = named(out, "Sari Villa Sanur Beach");
    expect(sari.data.facts).toContain("Family room or connecting rooms not confirmed; check before booking");
    expect(sari.data.confirmed).toEqual(["pool"]);
    expect(sari.data.unconfirmed).toEqual(["family room or connecting rooms"]);
    expect(named(out, "Sanur House").data).toMatchObject({ confirmed: ["pool"], unconfirmed: ["family room or connecting rooms"] });
    // Already said once in the model's own words: not said twice.
    expect(sari.data.facts.filter((f) => /not confirmed/i.test(f))).toHaveLength(1);
    for (const c of out) expect(() => AGENT_IO.stay_scout.out.shape.candidates.element.parse(c)).not.toThrow();
  });

  it("Bali: Mercure Resort Sanur confirms connecting rooms and a pool, and goes first", () => {
    const musts = mustHaves(inputOf(refined));
    const pool = [...first.candidates, ...refined.candidates];
    const out = applyMusts(pool, musts);
    expect(out[0]!.title).toBe("Mercure Resort Sanur");
    expect(out[0]!.data).toMatchObject({ confirmed: ["family room or connecting rooms", "pool"], unconfirmed: [] });
    // Everyone else is missing the room, in the order they came.
    expect(out.slice(1).map((c) => c.title)).toEqual(pool.filter((c) => c.title !== "Mercure Resort Sanur").map((c) => c.title));
    expect(out.slice(1).every((c) => c.data.unconfirmed!.includes("family room or connecting rooms"))).toBe(true);
    expect(named(out, "Prama Sanur Beach Hotel Bali").data.confirmed).toEqual(["pool"]);
  });

  it("the first search: only Mercure is marked as sleeping the family", () => {
    const out = applyMusts(first.candidates, mustHaves(inputOf(first)));
    expect(out.map((c) => [c.title, c.data.confirmed!.length])).toEqual([["Mercure Resort Sanur", 1], ["Prama Sanur Beach Hotel Bali", 0], ["Sanur Resort Watujimbar", 0]]);
  });

  it("a question is not a yes, a denial is a no, and check-in is not a doubt", () => {
    const musts = mustHaves({ brief: briefFrom({ travelers: { adults: 2, children: 2 } }), constraints: ["must have a pool"] });
    expect(checkMusts(musts, ["Ask at booking for a family room or two adjoining rooms", "No pool on site"])).toEqual({ confirmed: [], unconfirmed: ["pool", "family room or connecting rooms for 4"] });
    expect(checkMusts(musts, ["Family rooms for four; check-in from 2 PM", "Rooftop pool"])).toEqual({ confirmed: ["pool", "family room or connecting rooms for 4"], unconfirmed: [] });
    expect(checkMusts(musts, ["A pool may be available"]).confirmed).toEqual([]);
    // Places' own summary counts as a source.
    const [c] = applyMusts([{ ...refined.candidates[0]!, data: { ...refined.candidates[0]!.data, facts: ["Quiet street"] } }], musts, () => ["Laid-back hotel with an outdoor pool and family rooms."]);
    expect(c!.data).toMatchObject({ confirmed: ["pool", "family room or connecting rooms for 4"], unconfirmed: [] });
    expect(sleepsTheParty(["Family room for four; check-in 2 PM"])).toBe(true);
    expect(sleepsTheParty(["Confirm a family room before booking"])).toBe(false);
  });

  it("adds a plain line when nothing in the facts mentions an unconfirmed must-have, before the rate line", () => {
    const musts = mustHaves({ brief: briefFrom({ travelers: { adults: 2, children: 0 } }), constraints: ["must have a pool"] });
    const [c] = applyMusts([{ ...refined.candidates[0]!, data: { ...refined.candidates[0]!.data, facts: ["Quiet street", "Estimated $100-$140 a night; check the live rate before booking"] } }], musts);
    expect(c!.data.facts).toEqual(["Quiet street", "Pool not confirmed by the sources; check before booking", "Estimated $100-$140 a night; check the live rate before booking"]);
    expect(c!.data.unconfirmed).toEqual(["pool"]);
  });
});
