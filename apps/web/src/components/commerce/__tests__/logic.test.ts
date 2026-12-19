import type { GroupShare, GroupSplit, KooleeEventView, PriceLockState, PriceLockView } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import {
  announceBand, countdown, coverLeft, kooleeProgress, kooleeTime, lockScreen, shareActions, shareName, splitSummary, termsLines, tickEvery,
} from "../logic";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();
const H = 3_600_000;

describe("Price Lock countdown", () => {
  it("shows days and hours, then hours and minutes, then minutes and seconds", () => {
    expect(countdown(at(2 * 24 * H + 4 * H + 5 * 60_000), NOW).short).toBe("2d 4h");
    expect(countdown(at(5 * H + 12 * 60_000), NOW).short).toBe("5h 12m");
    expect(countdown(at(5 * H + 2 * 60_000), NOW).short).toBe("5h 02m");
    expect(countdown(at(42 * 60_000 + 10_000), NOW).short).toBe("42:10");
    expect(countdown(at(9_000), NOW).short).toBe("0:09");
  });

  it("says it in words for a screen reader, with the right plurals", () => {
    expect(countdown(at(24 * H + H), NOW).spoken).toBe("1 day 1 hour left");
    expect(countdown(at(3 * H + 60_000), NOW).spoken).toBe("3 hours 1 minute left");
    expect(countdown(at(5 * 60_000), NOW).spoken).toBe("5 minutes left");
    expect(countdown(at(30_000), NOW).spoken).toBe("Less than a minute left");
  });

  it("is done at the end time and never goes negative", () => {
    const c = countdown(at(-5_000), NOW);
    expect(c).toMatchObject({ ms: 0, done: true, short: "Ended" });
    expect(countdown(at(0), NOW).done).toBe(true);
    expect(countdown(null, NOW).done).toBe(true);
    expect(countdown("not a date", NOW).done).toBe(true);
  });

  it("turns urgent under twelve hours", () => {
    expect(countdown(at(12 * H + 1000), NOW).urgent).toBe(false);
    expect(countdown(at(11 * H), NOW).urgent).toBe(true);
  });

  it("redraws every second only in the last hour", () => {
    expect(tickEvery(30 * 60_000)).toBe(1000);
    expect(tickEvery(H)).toBe(1000);
    expect(tickEvery(H + 1)).toBe(15_000);
  });

  it("announces a change of band, not every tick", () => {
    expect(announceBand(3 * 24 * H)).toBeNull();
    expect(announceBand(20 * H)).toBe("Your Price Lock ends in under a day.");
    expect(announceBand(11 * H)).toBe("Your Price Lock ends in under 12 hours.");
    expect(announceBand(11 * H - 60_000)).toBe(announceBand(2 * H));
    expect(announceBand(40 * 60_000)).toBe("Your Price Lock ends in under an hour.");
    expect(announceBand(4 * 60_000)).toBe("Your Price Lock ends in under 10 minutes.");
    expect(announceBand(0)).toBe("Your Price Lock has ended.");
  });
});

describe("Price Lock terms", () => {
  it("splits into sentences without changing a word", () => {
    const terms = "Price Lock holds today's checkout prices for this trip's stays for 72 hours. The fee is 1% of their total: at least $5, at most $25. Only what you book through Trip Studio checkout is covered.";
    const lines = termsLines(terms);
    expect(lines).toHaveLength(3);
    expect(lines.join(" ")).toBe(terms);
  });
});

const money = (minor: number) => ({ minor, currency: "USD" });
const lockOf = (over: Partial<PriceLockView> = {}): PriceLockView => ({
  id: "l1", tripId: "t1", status: "active", mode: "mock", demo: true, total: money(10_000), fee: money(500), cover: money(1_500), covered: money(0),
  items: [], expiresAt: at(30 * H), paidAt: at(-H), usedAt: null, orderId: null, payment: null, termsVersion: "v1", ...over,
});
const stateOf = (over: Partial<PriceLockState> & { available?: boolean } = {}): PriceLockState => ({
  enabled: true,
  quote: { available: over.available ?? true, reason: null, currency: "USD", total: money(10_000), fee: money(500), cover: money(1_500), hours: 72, items: [], terms: "x", termsVersion: "v1" },
  lock: null,
  ...(over.enabled !== undefined ? { enabled: over.enabled } : {}),
  ...(over.lock !== undefined ? { lock: over.lock } : {}),
});

describe("Price Lock screen", () => {
  it("offers a lock when it is on and priced", () => {
    expect(lockScreen(stateOf(), NOW).kind).toBe("offer");
  });
  it("hides when it is off, unavailable or not loaded", () => {
    expect(lockScreen(null, NOW).kind).toBe("hidden");
    expect(lockScreen(stateOf({ enabled: false }), NOW).kind).toBe("hidden");
    expect(lockScreen(stateOf({ available: false }), NOW).kind).toBe("hidden");
  });
  it("shows an active lock and no second offer", () => {
    const s = lockScreen(stateOf({ lock: lockOf(), available: false }), NOW);
    expect(s).toMatchObject({ kind: "active", canBuy: false });
  });
  it("reads an active lock past its time as ended before the server says so", () => {
    expect(lockScreen(stateOf({ lock: lockOf({ expiresAt: at(-1000) }), available: false }), NOW).kind).toBe("expired");
  });
  it("honours a paid lock even after Price Lock was switched off", () => {
    expect(lockScreen(stateOf({ enabled: false, lock: lockOf(), available: false }), NOW).kind).toBe("active");
  });
  it("shows used and expired locks, with a new offer when one is possible", () => {
    expect(lockScreen(stateOf({ lock: lockOf({ status: "used", usedAt: at(-60_000) }), available: false }), NOW)).toMatchObject({ kind: "used", canBuy: false });
    expect(lockScreen(stateOf({ lock: lockOf({ status: "expired" }) }), NOW)).toMatchObject({ kind: "expired", canBuy: true });
  });
  it("treats a pending lock as waiting for the fee, and a cancelled one as none", () => {
    expect(lockScreen(stateOf({ lock: lockOf({ status: "pending", expiresAt: null }), available: false }), NOW).kind).toBe("pending");
    expect(lockScreen(stateOf({ lock: lockOf({ status: "cancelled" }) }), NOW).kind).toBe("offer");
  });
  it("counts what a lock can still cover", () => {
    expect(coverLeft(lockOf({ covered: money(400) }))).toBe(1_100);
    expect(coverLeft(lockOf({ covered: money(9_999) }))).toBe(0);
  });
});

/* ---------------------------------------------------------------- Koolee */

let n = 0;
const ev = (type: KooleeEventView["type"], ms: number, over: Partial<KooleeEventView> = {}): KooleeEventView => ({
  id: `e${++n}`, type, text: `${type} text`, at: at(ms), bookingRef: "KOOLEE-1", ...over,
});
const newestFirst = (...e: KooleeEventView[]) => [...e].sort((a, b) => b.at.localeCompare(a.at));
const states = (p: ReturnType<typeof kooleeProgress>) => p.steps.map((s) => s.state).join(",");

describe("Koolee door-to-gate steps", () => {
  it("has nothing before Koolee reports", () => {
    const p = kooleeProgress([], "JFK");
    expect(p.phase).toBe("none");
    expect(p.live).toBe(false);
    expect(p.updatedAt).toBeNull();
  });

  it("booked: the first step is done and the pickup is next", () => {
    const p = kooleeProgress([ev("pickup_scheduled", 0)], "JFK");
    expect(p.phase).toBe("scheduled");
    expect(states(p)).toBe("done,current,upcoming,upcoming");
    expect(p.headline).toBe("Pickup booked");
    expect(p.live).toBe(true);
  });

  it("walks booked, picked up, at the airport, dropped, and stops polling when done", () => {
    const list = newestFirst(ev("pickup_scheduled", 0), ev("picked_up", 1000), ev("at_airport", 2000), ev("checked_in", 3000));
    expect(kooleeProgress(list.slice(3), "JFK").phase).toBe("scheduled");
    expect(kooleeProgress(list.slice(2), "JFK")).toMatchObject({ phase: "in_progress", headline: "Koolee has your bags" });
    const atAirport = kooleeProgress(list.slice(1), "LGA");
    expect(atAirport).toMatchObject({ phase: "in_progress", headline: "Your bags are at LaGuardia", live: true });
    expect(states(atAirport)).toBe("done,done,done,current");
    const done = kooleeProgress(list, "JFK");
    expect(done).toMatchObject({ phase: "done", headline: "Dropped at the airline counter", live: false });
    expect(states(done)).toBe("done,done,done,done");
    expect(done.steps.every((s) => s.at != null)).toBe(true);
    expect(done.detail).toBe("checked_in text");
  });

  it("marks earlier steps done when their events never came", () => {
    const p = kooleeProgress([ev("at_airport", 5000)], "EWR");
    expect(states(p)).toBe("done,done,done,current");
    expect(p.steps[0]!.at).toBeNull();
    expect(p.steps[2]!.at).toBe(at(5000));
    expect(p.headline).toBe("Your bags are at Newark");
  });

  it("is not thrown by events that arrive out of order", () => {
    const p = kooleeProgress([ev("pickup_scheduled", 0), ev("checked_in", 9000), ev("picked_up", 4000)], "JFK");
    expect(p.phase).toBe("done");
    expect(p.updatedAt).toBe(at(9000));
  });

  it("stops the line at a cancel, keeping what was reached", () => {
    const p = kooleeProgress(newestFirst(ev("pickup_scheduled", 0), ev("picked_up", 1000), ev("cancelled", 2000)), "JFK");
    expect(p).toMatchObject({ phase: "cancelled", headline: "Pickup cancelled", live: false });
    expect(states(p)).toBe("done,done,stopped,stopped");
  });

  it("shows a refund after a cancel as refunded", () => {
    const p = kooleeProgress(newestFirst(ev("pickup_scheduled", 0), ev("cancelled", 1000), ev("refunded", 2000)), "JFK");
    expect(p.phase).toBe("refunded");
    expect(p.headline).toBe("Pickup refunded");
    expect(states(p)).toBe("done,stopped,stopped,stopped");
  });

  it("starts a fresh line when the traveler books again after a cancel", () => {
    const p = kooleeProgress(newestFirst(ev("pickup_scheduled", 0), ev("picked_up", 500), ev("cancelled", 1000), ev("pickup_scheduled", 5000)), "JFK");
    expect(p.phase).toBe("scheduled");
    expect(states(p)).toBe("done,current,upcoming,upcoming");
    expect(p.steps[0]!.at).toBe(at(5000));
  });

  it("carries the booking ref and flags simulated events", () => {
    const p = kooleeProgress([ev("pickup_scheduled", 0, { id: "dev_abc", bookingRef: "KOOLEE-TEST-AB12" })], "JFK");
    expect(p.bookingRef).toBe("KOOLEE-TEST-AB12");
    expect(p.simulated).toBe(true);
    expect(kooleeProgress([ev("pickup_scheduled", 0)], "JFK").simulated).toBe(false);
  });

  it("formats a time in New York, with the zone", () => {
    expect(kooleeTime("2027-01-30T23:15:00.000Z")).toBe("Sat, Jan 30 · 6:15 PM ET");
    expect(kooleeTime(null)).toBeNull();
    expect(kooleeTime("nope")).toBeNull();
  });
});

/* ---------------------------------------------------------------- split */

const share = (userId: string, role: GroupShare["role"], status: GroupShare["status"], minor: number, name: string | null = userId): GroupShare => ({
  userId, name, handle: null, role, weight: 1, amount: money(minor), status, markedAt: null, confirmedAt: null,
});
const splitOf = (shares: GroupShare[], you: string, over: Partial<GroupSplit> = {}): GroupSplit => ({
  orderId: "o1", tripId: "t1", orderStatus: "confirmed", total: money(30_000), shares,
  you: { userId: you, role: you === "org" ? "organizer" : "member" },
  outstanding: money(shares.filter((s) => s.status === "owed" || s.status === "marked_paid").reduce((a, s) => a + s.amount.minor, 0)),
  note: "n", createdAt: at(0), ...over,
});

describe("group split summary", () => {
  const shares = [share("org", "organizer", "organizer", 10_000), share("a", "member", "owed", 10_000), share("b", "member", "marked_paid", 10_000)];
  it("counts who owes, who says paid and who is settled", () => {
    const s = splitSummary(splitOf([...shares, share("c", "member", "confirmed", 5_000), share("d", "member", "waived", 0)], "org"));
    expect(s).toMatchObject({ members: 4, owed: 1, waiting: 1, settled: 2, complete: false, cancelled: false, outstandingMinor: 20_000, confirmedMinor: 5_000 });
    expect(s.organizer?.userId).toBe("org");
  });
  it("is complete when nothing is owed or waiting", () => {
    const s = splitSummary(splitOf([share("org", "organizer", "organizer", 10_000), share("a", "member", "confirmed", 10_000)], "a"));
    expect(s.complete).toBe(true);
    expect(s.yourShare?.userId).toBe("a");
  });
  it("is cancelled when every share is void", () => {
    const s = splitSummary(splitOf([share("org", "organizer", "void", 0), share("a", "member", "void", 0)], "a"));
    expect(s).toMatchObject({ cancelled: true, members: 0, complete: false });
  });
});

describe("what each person may do to a share", () => {
  const org = share("org", "organizer", "organizer", 10_000);
  const split = (status: GroupShare["status"], you: string) => splitOf([org, share("a", "member", status, 10_000), share("b", "member", "owed", 10_000)], you);
  const acts = (status: GroupShare["status"], you: string, who: string) => {
    const sp = split(status, you);
    return shareActions(sp, sp.shares.find((s) => s.userId === who)!, "Test").map((a) => a.action);
  };

  it("lets a member mark their own share paid, and take it back", () => {
    expect(acts("owed", "a", "a")).toEqual(["paid"]);
    expect(acts("marked_paid", "a", "a")).toEqual(["unpaid"]);
    expect(shareActions(split("owed", "a"), split("owed", "a").shares[1]!, "Test")[0]!.label).toBe("I paid Test");
  });
  it("gives a member nothing on a settled share or on anyone else's", () => {
    expect(acts("confirmed", "a", "a")).toEqual([]);
    expect(acts("waived", "a", "a")).toEqual([]);
    expect(acts("owed", "a", "b")).toEqual([]);
    expect(acts("owed", "a", "org")).toEqual([]);
  });
  it("lets the organizer confirm or let go an owed share, and asks before letting go", () => {
    expect(acts("owed", "org", "a")).toEqual(["confirm", "waive"]);
    const sp = split("owed", "org");
    expect(shareActions(sp, sp.shares[1]!, "Test").find((a) => a.action === "waive")?.confirm).toBe(true);
  });
  it("lets the organizer confirm or reopen a share marked paid, and reopen a closed one", () => {
    expect(acts("marked_paid", "org", "a")).toEqual(["confirm", "reopen"]);
    expect(acts("confirmed", "org", "a")).toEqual(["reopen"]);
    expect(acts("waived", "org", "a")).toEqual(["reopen"]);
  });
  it("offers nothing on the organizer's own share or on a void one", () => {
    expect(acts("owed", "org", "org")).toEqual([]);
    expect(acts("void", "org", "a")).toEqual([]);
    expect(acts("void", "a", "a")).toEqual([]);
  });
  it("targets the share's member, so the organizer's action names who", () => {
    const sp = split("owed", "org");
    expect(shareActions(sp, sp.shares[1]!, "Test").every((a) => a.userId === "a")).toBe(true);
  });
});

describe("share names", () => {
  it("falls back from name to handle to a plain word", () => {
    expect(shareName({ name: "Ana Lopes", handle: "ana" })).toBe("Ana Lopes");
    expect(shareName({ name: "  ", handle: "ana" })).toBe("@ana");
    expect(shareName({ name: null, handle: null })).toBe("A traveler");
  });
});
