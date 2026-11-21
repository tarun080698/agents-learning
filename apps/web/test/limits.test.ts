import type { Action } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { readRefusal } from "../src/lib/apiError";
import { devRoutesEnabled, isDevRoute } from "../src/lib/devRoutes";
import { duration, funnel, median, percentile, timeToLock, type TripMilestones } from "../src/lib/insights";
import {
  actionRules, readLimits, researchKind, secondsUntilReset, spendLevel, spendVerdict, tripCreateRules, tripLimitMessage, waitText, windowStart,
} from "../src/lib/limits";

describe("limits: configuration", () => {
  it("has the documented defaults", () => {
    expect(readLimits({ NODE_ENV: "production" })).toEqual({ tripsPerHour: 10, tripsPerDay: 30, guestTripsPerHour: 3, actionsPerMinute: 120, tripCostCapUsd: 6, tripCostHardCapUsd: 12, enabled: true });
  });
  it("is looser outside production so one seeded test user is not throttled, but the spend cap is the same", () => {
    expect(readLimits({ NODE_ENV: "development" })).toMatchObject({ tripsPerHour: 200, tripsPerDay: 600, guestTripsPerHour: 60, actionsPerMinute: 2400, tripCostCapUsd: 6, tripCostHardCapUsd: 12 });
    expect(readLimits({ NODE_ENV: "development", RATE_TRIPS_PER_HOUR: "2" }).tripsPerHour).toBe(2); // an explicit value is never scaled
  });
  it("reads low limits from the environment and ignores nonsense", () => {
    const l = readLimits({ RATE_TRIPS_PER_HOUR: "2", RATE_TRIPS_PER_DAY: "5", RATE_GUEST_TRIPS_PER_HOUR: "1", RATE_ACTIONS_PER_MIN: "3", TRIP_COST_CAP_USD: "0.5" });
    expect(l).toMatchObject({ tripsPerHour: 2, tripsPerDay: 5, guestTripsPerHour: 1, actionsPerMinute: 3, tripCostCapUsd: 0.5, tripCostHardCapUsd: 1 });
    expect(readLimits({ NODE_ENV: "production", RATE_TRIPS_PER_HOUR: "lots", TRIP_COST_CAP_USD: "-4" })).toMatchObject({ tripsPerHour: 10, tripCostCapUsd: 6 });
    expect(readLimits({ RATE_LIMITS: "off" }).enabled).toBe(false);
    // a hard stop can never sit below the soft cap
    expect(readLimits({ TRIP_COST_CAP_USD: "6", TRIP_COST_HARD_CAP_USD: "2" }).tripCostHardCapUsd).toBe(6);
  });
  it("gives guests one stricter rule and accounts an hourly and a daily one", () => {
    const l = readLimits({ NODE_ENV: "production" });
    expect(tripCreateRules(l, true).map((r) => [r.bucket, r.limit])).toEqual([["trip_create:3600", 3]]);
    expect(tripCreateRules(l, false).map((r) => [r.bucket, r.limit])).toEqual([["trip_create:3600", 10], ["trip_create:86400", 30]]);
    expect(actionRules(l).map((r) => [r.bucket, r.limit, r.windowSec])).toEqual([["action:60", 120, 60]]);
  });
});

describe("limits: windows and wording", () => {
  it("uses fixed windows and says how long is left", () => {
    const t = Date.parse("2026-11-21T10:17:30.000Z");
    expect(new Date(windowStart(t, 3600)).toISOString()).toBe("2026-11-21T10:00:00.000Z");
    expect(secondsUntilReset(t, 3600)).toBe(42 * 60 + 30);
    expect(secondsUntilReset(t, 60)).toBe(30);
    expect(secondsUntilReset(Date.parse("2026-11-21T10:59:59.999Z"), 3600)).toBe(1);
  });
  it("rounds waits up, so the promise is kept", () => {
    expect(waitText(1)).toBe("1 second");
    expect(waitText(30)).toBe("30 seconds");
    expect(waitText(61)).toBe("2 minutes");
    expect(waitText(42 * 60 + 30)).toBe("43 minutes");
    expect(waitText(3 * 3600 + 1)).toBe("4 hours");
  });
  it("tells the traveler which limit and when to come back", () => {
    const [hour] = tripCreateRules(readLimits({ NODE_ENV: "production" }), false);
    expect(tripLimitMessage(hour!, 720, false)).toBe("You have started 10 trips this hour, which is the limit. You can start another in 12 minutes.");
    const [guest] = tripCreateRules(readLimits({}), true);
    expect(tripLimitMessage(guest!, 60, true)).toContain("Sign in with an account for a higher limit.");
  });
});

describe("limits: per-trip spend guard", () => {
  const caps = { tripCostCapUsd: 6, tripCostHardCapUsd: 12 };
  const say: Action = { type: "say", text: "cheaper please" };
  const choose: Action = { type: "choose", slotId: "flights", optionId: "o1" };
  it("classifies every action", () => {
    const kinds: Record<Action["type"], Action> = {
      say, choose, answer: { type: "answer", cardId: "c", answers: {} }, edit_brief: { type: "edit_brief", patch: {}, confirmed: false },
      duel_pick: { type: "duel_pick", cardId: "c", choice: "a" }, reject: { type: "reject", slotId: "s", optionId: "o" }, refine: { type: "refine", slotId: "s", text: "t" },
      delegate: { type: "delegate", slotId: "s" }, express: { type: "express" }, accept: { type: "accept", cardId: "c" }, discovery: { type: "discovery", cardId: "c", accept: true },
      notice_choice: { type: "notice_choice", cardId: "c", choice: "keep" }, checklist_set: { type: "checklist_set", cardId: "c", itemId: "i", choice: "done" },
      memory_answer: { type: "memory_answer", cardId: "c", choice: "remember" }, gate: { type: "gate", cardId: "c", accept: true }, reopen: { type: "reopen", slotId: "s" },
      waive: { type: "waive", slotId: "s" }, bring_own: { type: "bring_own", slotId: "s", details: {} }, undo: { type: "undo" }, lock: { type: "lock" },
      amend: { type: "amend", text: "t" }, focus: { type: "focus", slotId: "s" }, explain: { type: "explain", slotId: "s" },
      booking_submit: { type: "booking_submit", text: "Booking reference: ZX8K2P" }, booking_mark: { type: "booking_mark", slotId: "flights" },
      booking_resolve: { type: "booking_resolve", bookingId: "b", choice: "attach" }, booking_remove: { type: "booking_remove", bookingId: "b" },
      archive: { type: "archive", archived: true }, debrief_start: { type: "debrief_start" },
      debrief_answer: { type: "debrief_answer", cardId: "c", bestId: null, issues: [], pace: "right" }, vibe_pick: { type: "vibe_pick", cardId: "c", picks: [] },
      hesitate: { type: "hesitate", cardId: "c" },
    };
    const by = (k: string) => Object.values(kinds).filter((a) => researchKind(a) === k).map((a) => a.type).sort();
    expect(by("elective")).toEqual(["amend", "discovery", "edit_brief", "gate", "refine", "reject", "reopen", "say"]);
    expect(by("none")).toEqual(["archive", "booking_mark", "booking_remove", "checklist_set", "debrief_start", "explain", "focus", "hesitate", "lock", "undo"]);
    expect(by("progress")).toEqual(["accept", "answer", "booking_resolve", "booking_submit", "bring_own", "choose", "debrief_answer", "delegate", "duel_pick", "express", "memory_answer", "notice_choice", "vibe_pick", "waive"]);
    // declining never costs anything
    expect(researchKind({ type: "gate", cardId: "c", accept: false })).toBe("none");
    expect(researchKind({ type: "discovery", cardId: "c", accept: false })).toBe("none");
  });
  it("lets everything through under the cap", () => {
    expect(spendVerdict(say, 5.99, caps)).toEqual({ allowed: true });
    expect(spendLevel(5.99, caps)).toBe("ok");
  });
  it("pauses elective research at the cap but lets the plan be finished", () => {
    const v = spendVerdict(say, 6, caps);
    expect(v.allowed).toBe(false);
    if (!v.allowed) { expect(v.level).toBe("soft"); expect(v.message).toMatch(/research budget/); }
    expect(spendVerdict(choose, 9, caps)).toEqual({ allowed: true });
    expect(spendVerdict({ type: "lock" }, 9, caps)).toEqual({ allowed: true });
    expect(spendLevel(6, caps)).toBe("soft");
  });
  it("stops everything that could start an agent at the hard stop, and still allows undo and lock", () => {
    expect(spendVerdict(choose, 12, caps)).toMatchObject({ allowed: false, level: "hard" });
    expect(spendVerdict({ type: "undo" }, 50, caps)).toEqual({ allowed: true });
    expect(spendVerdict({ type: "lock" }, 50, caps)).toEqual({ allowed: true });
    expect(spendLevel(12, caps)).toBe("hard");
  });
});

describe("API refusals", () => {
  it("uses the server's words and its retry time", () => {
    expect(readRefusal(429, { ok: false, code: "rate_limited", error: "Slow down.", retryAfterSec: 12 }, "30", "fallback")).toEqual({ message: "Slow down.", code: "rate_limited", retryAfterSec: 12, level: null });
  });
  it("builds a message with when to retry from a bare 429", () => {
    expect(readRefusal(429, null, "90", "fallback")).toEqual({ message: "Too many requests just now. Try again in 2 minutes.", code: "rate_limited", retryAfterSec: 90, level: null });
    expect(readRefusal(429, null, null, "fallback").retryAfterSec).toBe(60);
  });
  it("reads the cost cap level and leaves ordinary errors alone", () => {
    expect(readRefusal(402, { ok: false, code: "cost_cap", error: "Paused.", level: "soft" }, null, "fallback")).toMatchObject({ code: "cost_cap", level: "soft", retryAfterSec: null });
    expect(readRefusal(409, { ok: false, error: "That option is gone." }, null, "fallback")).toEqual({ message: "That option is gone.", code: null, retryAfterSec: null, level: null });
    expect(readRefusal(500, "<html>", null, "fallback").message).toBe("fallback");
  });
});

describe("dev routes", () => {
  it("are on outside production and off in production unless switched on", () => {
    expect(devRoutesEnabled({ NODE_ENV: "development" })).toBe(true);
    expect(devRoutesEnabled({ NODE_ENV: "test" })).toBe(true);
    expect(devRoutesEnabled({ NODE_ENV: "production" })).toBe(false);
    expect(devRoutesEnabled({ NODE_ENV: "production", ENABLE_DEV_ROUTES: "1" })).toBe(true);
    expect(devRoutesEnabled({ NODE_ENV: "production", ENABLE_DEV_ROUTES: "true" })).toBe(false);
  });
  it("cover /dev and /api/dev and nothing that merely starts the same way", () => {
    for (const p of ["/dev", "/dev/studio", "/dev/share", "/api/dev", "/api/dev/actions"]) expect(isDevRoute(p), p).toBe(true);
    for (const p of ["/", "/developers", "/api/devices", "/trips/dev", "/api/trips"]) expect(isDevRoute(p), p).toBe(false);
  });
});

describe("insights", () => {
  const at = (min: number) => new Date(Date.parse("2026-11-21T10:00:00Z") + min * 60_000).toISOString();
  const trip = (id: string, mode: TripMilestones["mode"], steps: Partial<Record<"brief" | "route" | "flights" | "stays" | "days" | "locked", number>>): TripMilestones => ({
    id, mode, created: at(0), brief: steps.brief != null ? at(steps.brief) : null, route: steps.route != null ? at(steps.route) : null, flights: steps.flights != null ? at(steps.flights) : null,
    stays: steps.stays != null ? at(steps.stays) : null, days: steps.days != null ? at(steps.days) : null, locked: steps.locked != null ? at(steps.locked) : null,
  });
  const trips = [
    trip("a", "real", { brief: 0.5, route: 1, flights: 2, stays: 3, days: 4, locked: 5 }),
    trip("b", "real", { brief: 0.5, route: 2, flights: 4, stays: 5, days: 7, locked: 9 }),
    trip("c", "real", { brief: 1, route: 3 }),
    trip("d", "mock", { brief: 0.1, route: 0.2, flights: 0.3, stays: 0.4, days: 0.5, locked: 0.6 }),
    trip("e", "mock", {}),
  ];
  it("computes medians and percentiles", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(percentile([1, 2, 3, 4, 5], 0.9)).toBeCloseTo(4.6);
  });
  it("builds a monotonic funnel with conversion and median step time", () => {
    const f = funnel(trips);
    expect(f.map((r) => r.count)).toEqual([5, 4, 4, 3, 3, 3, 3]);
    expect(f[0]).toMatchObject({ step: "created", fromPrev: null, fromStart: 1, medianSec: null });
    expect(f[1]?.fromPrev).toBeCloseTo(0.8);
    expect(f[3]).toMatchObject({ step: "flights", count: 3 });
    expect(f[3]?.fromPrev).toBeCloseTo(0.75);
    expect(f[2]?.medianSec).toBe(60); // brief -> route gaps: 30, 90, 120, 6 seconds -> median of (6, 30, 90, 120) = 60
    expect(f[6]?.fromStart).toBeCloseTo(0.6);
  });
  it("still counts a trip that skipped ahead (flights delegated after stays)", () => {
    const f = funnel([trip("x", "real", { brief: 1, route: 2, stays: 3, days: 4, locked: 5 })]);
    expect(f.map((r) => r.count)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(f[3]?.medianSec).toBeNull(); // no flights timestamp: nothing to time
  });
  it("summarises time to lock per mode against the five-minute target", () => {
    const real = timeToLock(trips, "real");
    expect(real).toMatchObject({ locked: 2, medianSec: 420, withinTarget: 0.5 });
    expect(real.buckets.find((b) => b.label === "3–5 min")?.count).toBe(0);
    expect(real.buckets.find((b) => b.label === "5–8 min")?.count).toBe(1); // exactly 5:00 is the first second of 5–8
    expect(real.buckets.find((b) => b.label === "8–15 min")?.count).toBe(1);
    expect(timeToLock(trips, "mock")).toMatchObject({ locked: 1, medianSec: 36 });
    expect(timeToLock([], "real")).toMatchObject({ locked: 0, medianSec: null, withinTarget: null });
  });
  it("formats durations", () => {
    expect(duration(38)).toBe("38 s");
    expect(duration(204)).toBe("3:24");
    expect(duration(3725)).toBe("1:02:05");
    expect(duration(null)).toBe("–");
  });
});

describe("view identity", () => {
  it("keeps untouched cards, options and sections by reference across views and optimistic patches", async () => {
    const { buildFixture } = await import("../src/fixtures/vietnam");
    const { applyOptimistic, shareStructure } = await import("../src/lib/optimistic");
    const a = buildFixture("full");
    const b = structuredClone(a);
    const crew0 = b.crew[0];
    if (crew0) crew0.note = "Something new";
    const shared = shareStructure(a, b);
    expect(shared.feed).toBe(a.feed); // nothing in the feed changed: the same array
    expect(shared.options).toBe(a.options);
    expect(shared.map).toBe(a.map);
    expect(shared.crew).not.toBe(a.crew);
    expect(shared.crew[0]?.note).toBe("Something new");
    expect(shareStructure(null, b)).toBe(b);

    // an optimistic duel pick changes that card only
    const picked = applyOptimistic(a, [{ id: 1, action: { type: "duel_pick", cardId: "c-duel", choice: "a" }, at: "2026-11-21T00:00:00.000Z" }]);
    const changed = picked.feed.filter((c, i) => c !== a.feed[i]).map((c) => c.id);
    expect(changed).toEqual(["c-duel"]);
    expect(picked.options).toBe(a.options);
  });
});
