import { describe, expect, it } from "vitest";
import { avgRunText, avgSecondsText, avgUsdText, byFlags, flagValueLabel, type FlaggedTrip } from "../src/lib/insights";

const T0 = Date.parse("2026-11-21T10:00:00.000Z");
const at = (sec: number): string => new Date(T0 + sec * 1000).toISOString();
let n = 0;
/** A trip created at T0 that reached `steps` of the funnel, locking `lockSec` seconds in when given. */
function trip(flags: Record<string, unknown> | null, o: { mode?: "real" | "mock"; lockSec?: number; brief?: boolean } = {}): FlaggedTrip {
  n += 1;
  const locked = o.lockSec != null;
  const reached = locked || o.brief === true;
  return {
    id: `t${n}`, mode: o.mode ?? "real", created: at(0), flags,
    brief: reached ? at(10) : null, route: locked ? at(40) : null, flights: locked ? at(80) : null, stays: locked ? at(120) : null, days: locked ? at(160) : null,
    locked: locked ? at(o.lockSec as number) : null,
  };
}

describe("insights by flag", () => {
  const KEYS = ["duels.enabled", "duels.max", "duels.style"];

  it("is empty when every trip ran with the same flags", () => {
    const same = { "duels.enabled": true, "duels.max": 4, "duels.style": "duel" };
    expect(byFlags([trip(same, { lockSec: 200 }), trip(same), trip({ ...same })], KEYS)).toEqual([]);
    expect(byFlags([], KEYS)).toEqual([]);
  });

  it("trips from before flags do not make a flag look varied", () => {
    const same = { "duels.enabled": true, "duels.max": 4, "duels.style": "duel" };
    expect(byFlags([trip(null, { lockSec: 100 }), trip(null), trip(same, { lockSec: 300 })], KEYS)).toEqual([]);
  });

  it("groups a varied flag by value: trips, locked, funnel and median time to lock", () => {
    const three = { "duels.enabled": true, "duels.max": 3, "duels.style": "duel" };
    const four = { "duels.enabled": true, "duels.max": 4, "duels.style": "duel" };
    const out = byFlags([
      trip(four, { lockSec: 200 }), trip(four, { lockSec: 400 }), trip(four, { brief: true }), trip(four),
      trip(three, { lockSec: 150 }), trip(three, { mode: "mock", lockSec: 50 }),
      trip(null, { lockSec: 600 }), trip(null),
    ], KEYS);
    expect(out.map((f) => f.key)).toEqual(["duels.max"]); // the two flags that never varied are left out
    const groups = out[0]?.groups ?? [];
    expect(groups.map((g) => g.value)).toEqual([3, 4, null]); // numbers in order, "before flags" last

    const [g3, g4, before] = groups;
    expect(g4).toMatchObject({ trips: 4, locked: 2 });
    expect(g4?.timeToLock).toMatchObject({ mode: "all", locked: 2, medianSec: 300 });
    expect(g4?.funnel.map((r) => r.count)).toEqual([4, 3, 2, 2, 2, 2, 2]);
    expect(g4?.funnel.at(-1)).toMatchObject({ step: "locked", fromStart: 0.5 });

    expect(g3).toMatchObject({ trips: 2, locked: 2 });
    expect(g3?.timeToLock.medianSec).toBe(100); // (150 + 50) / 2, real and mock together
    expect(g3?.timeToLockReal).toMatchObject({ mode: "real", locked: 1, medianSec: 150 });

    expect(before).toMatchObject({ value: null, trips: 2, locked: 1 });
    expect(before?.timeToLock.medianSec).toBe(600);
  });

  it("splits booleans and choices too, ignores keys it was not asked about and values that are not flag values", () => {
    const out = byFlags([
      trip({ "duels.enabled": true, "duels.style": "duel", "monitor.enabled": true }),
      trip({ "duels.enabled": false, "duels.style": "vibe_board", "monitor.enabled": false }, { lockSec: 90 }),
      trip({ "duels.enabled": { nested: true }, "duels.style": "duel" }),
    ], KEYS);
    expect(out.map((f) => f.key)).toEqual(["duels.enabled", "duels.style"]);
    expect(out[0]?.groups.map((g) => [g.value, g.trips])).toEqual([[false, 1], [true, 1], [null, 1]]);
    expect(out[1]?.groups.map((g) => [g.value, g.trips, g.locked])).toEqual([["duel", 2, 0], ["vibe_board", 1, 1]]);
  });

  it("labels values the way the table shows them", () => {
    expect(flagValueLabel(true)).toBe("On");
    expect(flagValueLabel(false)).toBe("Off");
    expect(flagValueLabel(3)).toBe("3");
    expect(flagValueLabel(0)).toBe("0");
    expect(flagValueLabel("vibe_board", [{ value: "duel", label: "Duels" }, { value: "vibe_board", label: "Vibe board" }])).toBe("Vibe board");
    expect(flagValueLabel("unknown")).toBe("unknown");
    expect(flagValueLabel(null)).toBe("Before flags");
  });
});

describe("agent runs: averages", () => {
  it("reads as one short line", () => {
    expect(avgRunText({ runs: 12, avgSeconds: 6.21, avgUsd: 0.0041 })).toBe("avg 6.2 s · $0.004/run");
    expect(avgRunText({ runs: 3, avgSeconds: 48, avgUsd: 0.0312 })).toBe("avg 48.0 s · $0.031/run");
    expect(avgRunText({ runs: 2, avgSeconds: 72.4, avgUsd: 0.12 })).toBe("avg 1:12 · $0.120/run");
  });
  it("is an em dash when the agent has not run", () => {
    expect(avgRunText({ runs: 0, avgSeconds: null, avgUsd: null })).toBe("—");
    expect(avgRunText({ runs: 0, avgSeconds: 5, avgUsd: 0.01 })).toBe("—");
  });
  it("leaves out the half it does not know", () => {
    expect(avgRunText({ runs: 4, avgSeconds: null, avgUsd: 0.002 })).toBe("avg $0.002/run"); // runs with no finished task on record
    expect(avgRunText({ runs: 4, avgSeconds: 3, avgUsd: null })).toBe("avg 3.0 s");
    expect(avgRunText({ runs: 4, avgSeconds: null, avgUsd: null })).toBe("—");
  });
  it("never shows a real cost as free, or nonsense as a number", () => {
    expect(avgUsdText(0)).toBe("$0.000/run");
    expect(avgUsdText(0.0002)).toBe("<$0.001/run");
    expect(avgUsdText(0.0005)).toBe("$0.001/run");
    expect(avgUsdText(null)).toBe("–");
    expect(avgUsdText(Number.NaN)).toBe("–");
    expect(avgSecondsText(0.04)).toBe("0.0 s");
    expect(avgSecondsText(59.94)).toBe("59.9 s");
    expect(avgSecondsText(3725)).toBe("1:02:05");
    expect(avgSecondsText(-1)).toBe("–");
    expect(avgSecondsText(null)).toBe("–");
  });
});
