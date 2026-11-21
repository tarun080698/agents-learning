import { BudgetSummary } from "@trip/protocol";
import type { OptionData } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { computeBudget, defaultBudgetCap, roomsFor, tripNights } from "./budget";
import { beachVilla, brief, decidedSlots, flightViaIcn, flightViaTpe, gardenHomestay, option, riversideBoutique, slot, solveArgs, walkthroughOptions } from "./fixtures";
import { solveDays } from "./solver";

const solved = solveDays(solveArgs());
const daysData: OptionData = { kind: "days", days: solved.days, unusedActivityIds: solved.unusedActivityIds };
const activityCost = solved.days.reduce((s, d) => s + d.items.reduce((t, i) => t + (i.cost ?? 0), 0), 0);

describe("defaultBudgetCap", () => {
  it("is per adult by level for trips up to 7 nights", () => {
    expect(defaultBudgetCap(brief({ budget: { level: "low" } }))).toBe(1200);
    expect(defaultBudgetCap(brief())).toBe(2000);
    expect(defaultBudgetCap(brief({ budget: { level: "high" } }))).toBe(4000);
    expect(defaultBudgetCap(brief({ nights: 7, travelers: { adults: 2 } }))).toBe(4000);
  });

  it("scales with nights beyond a week and falls back to the date span", () => {
    expect(defaultBudgetCap(brief({ nights: 14, budget: { level: "high" }, travelers: { adults: 2 } }))).toBe(16000);
    expect(defaultBudgetCap(brief({ nights: null, dates: { start: "2027-03-01", end: "2027-03-22" } }))).toBe(6000);
    expect(tripNights(brief({ nights: null }))).toBe(4);
    expect(tripNights(brief({ nights: null, dates: { start: null, end: null } }))).toBeNull();
  });

  it("books one room per two adults", () => {
    expect([1, 2, 3, 4, 5].map((adults) => roomsFor(brief({ travelers: { adults } })))).toEqual([1, 1, 2, 2, 3]);
  });
});

describe("computeBudget", () => {
  it("adds up the decided walkthrough trip line by line", () => {
    expect(activityCost).toBeGreaterThan(0);
    const b = computeBudget({ brief: brief(), slots: decidedSlots(), options: walkthroughOptions(daysData) });
    expect(() => BudgetSummary.parse(b)).not.toThrow();
    expect(b.lines).toEqual([
      { slotId: "flights", label: "Flights", amount: 1120, freshness: "recent" },
      { slotId: "stay:hoi-an", label: "Stay · Hoi An", amount: 78 * 3, freshness: "recent" },
      { slotId: "stay:da-nang", label: "Stay · Da Nang", amount: 65, freshness: "recent" },
      { slotId: "logistics", label: "Checklist", amount: 25 + 12, freshness: "recent" }, // insurance was skipped
      { slotId: "days", label: "Day plan", amount: activityCost, freshness: "estimate" },
      { slotId: "dining", label: "Dining", amount: 14 + 3 + 22, freshness: "estimate" },
    ]);
    expect(b.total).toBe(1120 + 234 + 65 + 37 + activityCost + 39);
    expect(b.cap).toBe(2000);
    expect(b.currency).toBe("USD");
  });

  it("uses the stated cap, and rooms and per-person fares for a bigger party", () => {
    const trio = brief({ travelers: { adults: 3, children: 1 }, budget: { level: "mid", cap: 5500, currency: "USD" } });
    const perPerson = { ...flightViaIcn, price: { ...flightViaIcn.price, amount: 1000, basis: "per_person" as const } };
    const options = walkthroughOptions(daysData).map((o) => (o.id === "opt-flights" ? option("opt-flights", "flights", perPerson) : o));
    const b = computeBudget({ brief: trio, slots: decidedSlots(), options });
    expect(b.cap).toBe(5500);
    expect(b.lines.find((l) => l.slotId === "flights")?.amount).toBe(4000);
    expect(b.lines.find((l) => l.slotId === "stay:hoi-an")?.amount).toBe(78 * 3 * 2);
    expect(b.lines.find((l) => l.slotId === "stay:da-nang")?.amount).toBe(65 * 1 * 2);
  });

  it("falls back to the proposed best_fit for slots that are not decided yet", () => {
    const slots = [
      slot("brief", "brief", "Brief", [], "decided"),
      slot("route", "route", "Route", ["brief"], "decided", "opt-route"),
      slot("flights", "flights", "Flights", ["route"], "options_ready"),
      slot("stay:hoi-an", "stay", "Stay · Hoi An", ["route"], "options_ready"),
      slot("stay:da-nang", "stay", "Stay · Da Nang", ["route"], "researching"),
    ];
    const options = [
      walkthroughOptions(daysData)[0] ?? option("opt-route", "route", daysData),
      option("f1", "flights", flightViaTpe, "proposed", "best_value"),
      option("f2", "flights", flightViaIcn, "proposed", "best_fit"),
      option("s1", "stay:hoi-an", gardenHomestay, "proposed", "best_value"),
      option("s2", "stay:hoi-an", riversideBoutique, "proposed", "best_fit"),
      option("s3", "stay:hoi-an", beachVilla, "rejected", "wildcard"),
    ];
    const b = computeBudget({ brief: brief(), slots, options });
    expect(b.lines).toEqual([
      { slotId: "flights", label: "Flights", amount: 1120, freshness: "recent" },
      { slotId: "stay:hoi-an", label: "Stay · Hoi An", amount: 234, freshness: "recent" },
    ]);
    expect(b.total).toBe(1354);
  });

  it("prefers the decision over proposals, skips waived slots and counts bring-your-own bookings", () => {
    const slots = [
      slot("route", "route", "Route", [], "decided", "opt-route"),
      slot("flights", "flights", "Flights", ["route"], "decided", "f1"),
      { ...slot("stay:hoi-an", "stay", "Stay · Hoi An", ["route"], "decided"), decision: { optionId: null, by: "external" as const, reason: null, external: { name: "Friend's place", price: 0 }, at: "2026-11-20T10:00:00Z" } },
      { ...slot("stay:da-nang", "stay", "Stay · Da Nang", ["route"], "decided"), decision: { optionId: null, by: "external" as const, reason: null, external: { name: "Booked already", price: 120 }, at: "2026-11-20T10:00:00Z" } },
      slot("dining", "dining", "Dining", ["route"], "waived"),
    ];
    const options = [
      walkthroughOptions(daysData)[0] ?? option("opt-route", "route", daysData),
      option("f1", "flights", flightViaTpe, "chosen", "best_value"),
      option("f2", "flights", flightViaIcn, "proposed", "best_fit"),
      ...walkthroughOptions(daysData).filter((o) => o.slotId === "dining"),
    ];
    const b = computeBudget({ brief: brief(), slots, options });
    expect(b.lines).toEqual([
      { slotId: "flights", label: "Flights", amount: 980, freshness: "recent" },
      { slotId: "stay:da-nang", label: "Stay · Da Nang", amount: 120, freshness: "recent" },
    ]);
    expect(b.total).toBe(1100);
  });

  it("returns an empty budget for an empty trip and rounds to cents", () => {
    expect(computeBudget({ brief: brief(), slots: [], options: [] })).toEqual({ currency: "USD", cap: 2000, total: 0, lines: [] });
    const cents = { ...riversideBoutique, price: { ...riversideBoutique.price, amount: 33.333 } };
    const b = computeBudget({ brief: brief(), slots: [slot("stay:hoi-an", "stay", "Stay", [], "decided", "s")], options: [option("s", "stay:hoi-an", cents)] });
    expect(b.total).toBe(133.33); // no route yet: nights come from the brief (4)
  });
});
