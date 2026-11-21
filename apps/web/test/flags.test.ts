import { FLAG_DEFAULTS, FLAG_SPECS, JOURNEY_FLAGS } from "@trip/engine";
import { describe, expect, it, vi } from "vitest";
import { wireEngine } from "../src/lib/server/engine";
import { flagSettings } from "../src/lib/server/flags";

describe("flag settings for /admin (pure)", () => {
  it("with no rows, everything is at its default and nothing is overridden", () => {
    const s = flagSettings([]);
    expect(s.specs).toHaveLength(11);
    expect(s.specs.map((x) => x.key)).toEqual(FLAG_SPECS.map((x) => x.key));
    expect(s.values).toEqual(FLAG_DEFAULTS);
    expect(s.defaults).toEqual(FLAG_DEFAULTS);
    expect(s.overridden).toEqual([]);
    expect(s.updatedAt).toEqual({});
    expect(s.journey).toEqual(JOURNEY_FLAGS);
    expect([...new Set(s.specs.map((x) => x.group))]).toEqual(["Engagement", "Speed and cost", "After the plan"]);
  });

  it("a row overrides its flag and carries when it was written", () => {
    const s = flagSettings([
      { key: "duels.max", value: 3, updated_at: new Date("2026-11-21T12:00:00.000Z") },
      { key: "duels.style", value: "vibe_board", updated_at: "2026-11-21T12:05:00.000Z" },
    ]);
    expect(s.values["duels.max"]).toBe(3);
    expect(s.values["duels.style"]).toBe("vibe_board");
    expect(s.overridden).toEqual(["duels.max", "duels.style"]);
    expect(s.updatedAt).toEqual({ "duels.max": "2026-11-21T12:00:00.000Z", "duels.style": "2026-11-21T12:05:00.000Z" });
    expect(s.values["monitor.price_recheck"]).toBe(false); // untouched flags keep their defaults
  });

  it("ignores unknown keys, malformed values and rows that only restate the default; clamps numbers", () => {
    const s = flagSettings([
      { key: "not.a.flag", value: true, updated_at: null },
      { key: "duels.enabled", value: "maybe", updated_at: null },
      { key: "speculation.enabled", value: true, updated_at: new Date("2026-11-21T12:00:00.000Z") }, // the default
      { key: "duels.max", value: 99, updated_at: null },
    ]);
    expect(s.values["duels.enabled"]).toBe(true);
    expect(s.values["duels.max"]).toBe(5);
    expect(s.overridden).toEqual(["duels.max"]);
    expect(s.updatedAt).toEqual({});
  });

  it("the flags that cost money are marked; the monitor's price re-checks are off by default", () => {
    const costly = FLAG_SPECS.filter((x) => x.kind === "boolean" && x.costs);
    expect(costly.map((x) => x.key)).toEqual(["days.measured_travel", "monitor.price_recheck"]);
    expect(FLAG_DEFAULTS["monitor.price_recheck"]).toBe(false);
    // The budget question and measured travel times are part of the journey by default.
    expect(FLAG_DEFAULTS["ask.budget"]).toBe(true);
    expect(s_keys()).toContain("ask.budget");
  });
});

const s_keys = (): string[] => flagSettings([]).specs.map((x) => x.key);

describe("engine wiring in the web process", () => {
  const tools = () => ({
    fx: { rate: vi.fn(async () => ({ rate: 1.5 })) },
    weather: { forecast: vi.fn(async () => ({ days: [{ date: "2027-02-22", highC: 30, precipProbability: 10, precipMm: 0, summary: "clear" }] })) },
  });

  it("gives the engine an exchange-rate lookup exactly once per engine module", async () => {
    const configure = vi.fn();
    const slot: { __tripWired?: unknown } = {};
    const t = tools();
    expect(wireEngine({ configureEngine: configure, isMock: () => true }, t, slot)).toBe(true);
    expect(wireEngine({ configureEngine: configure, isMock: () => true }, t, slot)).toBe(false);
    expect(wireEngine({ configureEngine: configure, isMock: () => true }, t, slot)).toBe(false);
    expect(configure).toHaveBeenCalledTimes(1);
    const given = configure.mock.calls[0]?.[0] as { fxRate?: (from: string, to: string) => Promise<number | null>; forecast?: unknown };
    expect(given.forecast).toBeUndefined(); // demo mode: the monitor makes no network call
    expect(await given.fxRate?.("USD", "AUD")).toBe(1.5);
    expect(t.fx.rate).toHaveBeenCalledWith("USD", "AUD");
  });

  it("adds the forecast outside demo mode", async () => {
    const configure = vi.fn();
    const t = tools();
    wireEngine({ configureEngine: configure, isMock: () => false }, t, {});
    expect(configure).toHaveBeenCalledTimes(2);
    const forecast = (configure.mock.calls[1]?.[0] as { forecast: (lat: number, lng: number, s: string, e: string) => Promise<unknown[] | null> }).forecast;
    expect(await forecast(16.05, 108.2, "2027-02-22", "2027-02-26")).toHaveLength(1);
    t.weather.forecast.mockResolvedValueOnce(null as never);
    expect(await forecast(16.05, 108.2, "2027-02-22", "2027-02-26")).toBeNull();
  });

  it("wires again when the engine module itself was reloaded, and does nothing when there is nothing to wire", () => {
    const slot: { __tripWired?: unknown } = {};
    const first = vi.fn();
    const reloaded = vi.fn();
    wireEngine({ configureEngine: first, isMock: () => true }, tools(), slot);
    expect(wireEngine({ configureEngine: reloaded, isMock: () => true }, tools(), slot)).toBe(true);
    expect(reloaded).toHaveBeenCalledTimes(1);
    expect(wireEngine({}, tools(), {})).toBe(false);
  });
});
