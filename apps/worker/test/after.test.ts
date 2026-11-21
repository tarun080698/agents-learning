import { describe, expect, it, vi } from "vitest";
import { monitorPass, startMonitorScheduler, warmHandler } from "../src/after";

const quiet = () => {};

describe("trip monitor scheduler", () => {
  it("checks every due trip once and keeps going when one fails", async () => {
    const ran: string[] = [];
    const logs: string[] = [];
    const out = await monitorPass({
      db: null, isMock: () => false, log: (event) => logs.push(event), enabled: async () => true,
      dueTrips: async (_db, args) => { expect(args).toEqual({ mock: false, limit: 25 }); return ["a", "b", "c"]; },
      run: async (_db, { tripId }) => {
        ran.push(tripId);
        if (tripId === "b") throw new Error("boom");
        return tripId === "a" ? { ran: true, added: 2 } : { ran: false, added: 0, reason: "not_due" };
      },
    });
    expect(ran).toEqual(["a", "b", "c"]);
    expect(out).toEqual({ due: 3, checked: 1, added: 2 });
    expect(logs).toEqual(["monitor.trip_failed", "monitor.pass"]);
  });

  it("does nothing while the monitor flag is off, and a demo worker asks only for demo trips", async () => {
    const dueTrips = vi.fn(async () => [] as string[]);
    expect(await monitorPass({ db: null, isMock: () => true, log: quiet, enabled: async () => false, dueTrips, run: async () => ({ ran: true, added: 0 }) })).toEqual({ due: 0, checked: 0, added: 0 });
    expect(dueTrips).not.toHaveBeenCalled();
    await monitorPass({ db: null, isMock: () => true, log: quiet, enabled: async () => true, dueTrips, run: async () => ({ ran: true, added: 0 }), batch: 5 });
    expect(dueTrips).toHaveBeenCalledWith(null, { mock: true, limit: 5 });
  });

  it("runs on an interval, never two passes at once, and stops with the signal", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      let passes = 0;
      let release: (() => void) | null = null;
      startMonitorScheduler({
        db: null, isMock: () => false, log: quiet, enabled: async () => true, run: async () => ({ ran: true, added: 0 }),
        dueTrips: async () => { passes += 1; await new Promise<void>((r) => { release = r; }); return []; },
      }, { everyMs: 60_000, signal: controller.signal });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(passes).toBe(1);
      await vi.advanceTimersByTimeAsync(180_000); // the first pass is still running: no second one starts
      expect(passes).toBe(1);
      (release as (() => void) | null)?.();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(passes).toBe(2);
      controller.abort();
      (release as (() => void) | null)?.();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(passes).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("warm-up signal", () => {
  it("calls the free keep-alive, at most once per gap, and never in demo mode", () => {
    let t = 1_000_000;
    const keepAlive = vi.fn(async () => {});
    const on = warmHandler({ isMock: () => false, keepAlive, minGapMs: 20_000, now: () => t });
    expect(on("warm")).toBe(true);
    expect(on("warm")).toBe(false);
    t += 19_000;
    expect(on("warm")).toBe(false);
    t += 2_000;
    expect(on("warm")).toBe(true);
    expect(on("something-else")).toBe(false);
    expect(keepAlive).toHaveBeenCalledTimes(2);

    const demo = warmHandler({ isMock: () => true, keepAlive });
    expect(demo("warm")).toBe(false);
    expect(keepAlive).toHaveBeenCalledTimes(2);
  });
});
