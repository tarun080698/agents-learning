import { ImpactPreview, SlotKind } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { decidedSlots, slot } from "./fixtures";
import { BRIEF_INPUT_FIELDS, previewImpact, SLOT_INPUT_FIELDS } from "./impact";

const slots = decidedSlots(); // everything decided except the review
const change = (fields?: string[]) => previewImpact({ slots, changed: { slotId: "brief", fields } });
const STAYS = ["Stay · Hoi An", "Stay · Da Nang"];

describe("SLOT_INPUT_FIELDS", () => {
  it("documents every slot kind", () => {
    expect(Object.keys(SLOT_INPUT_FIELDS).sort()).toEqual([...SlotKind.options].sort());
    expect(BRIEF_INPUT_FIELDS).toEqual(expect.arrayContaining(["destination", "dates", "travelers", "budget", "origin"]));
  });
});

describe("previewImpact: brief changes", () => {
  it("dates: flights and every stay reopen, days and checklist are re-checked, the route is kept", () => {
    const p = change(["dates"]);
    expect(() => ImpactPreview.parse(p)).not.toThrow();
    expect(p.reopens).toEqual(["Flights", ...STAYS]);
    expect(p.rechecks).toEqual(["Checklist", "Day plan", "Dining"]);
    expect(p.keeps).toEqual(["Route"]);
    expect(change(["dates.start", "dates.end"])).toEqual(p); // nested paths count as their top-level field
  });

  it("travelers: flights and stays reopen", () => {
    const p = change(["travelers"]);
    expect(p.reopens).toEqual(["Flights", ...STAYS]);
    expect(p.rechecks).toEqual(["Day plan", "Dining"]); // built on the stays
    expect(p.keeps).toEqual(["Route", "Checklist"]);
  });

  it("budget: nothing reopens, flights and stays are re-checked", () => {
    const p = change(["budget.cap"]);
    expect(p.reopens).toEqual([]);
    expect(p.rechecks).toEqual(["Flights", ...STAYS]);
    expect(p.keeps).toEqual(["Route", "Checklist", "Day plan", "Dining"]);
  });

  it("origin: only flights reopen", () => {
    const p = change(["origin"]);
    expect(p.reopens).toEqual(["Flights"]);
    expect(p.rechecks).toEqual([]);
    expect(p.keeps).toEqual(["Route", ...STAYS, "Checklist", "Day plan", "Dining"]);
  });

  it("destination: everything reopens", () => {
    const p = change(["destination"]);
    expect(p.reopens).toEqual(["Route", "Flights", ...STAYS, "Checklist", "Day plan", "Dining"]);
    expect(p.rechecks).toEqual([]);
    expect(p.keeps).toEqual([]);
    expect(change()).toEqual(p); // no field list = assume the worst
  });

  it("pace and interests only re-check the day plan; cosmetic fields keep everything", () => {
    expect(change(["pace"])).toEqual({ reopens: [], rechecks: ["Day plan"], keeps: ["Route", "Flights", ...STAYS, "Checklist", "Dining"] });
    expect(change(["interests"]).rechecks).toEqual(["Day plan"]);
    expect(change(["rawPrompt", "assumptions"])).toEqual({ reopens: [], rechecks: [], keeps: ["Route", "Flights", ...STAYS, "Checklist", "Day plan", "Dining"] });
  });

  it("lists only decided slots, each exactly once", () => {
    const partial = [
      slot("brief", "brief", "Brief", [], "decided"),
      slot("route", "route", "Route", ["brief"], "decided", "r"),
      slot("flights", "flights", "Flights", ["route"], "options_ready"),
      slot("stay:hoi-an", "stay", "Stay · Hoi An", ["route"], "locked", "s"),
      slot("days", "days", "Day plan", ["route", "stay:hoi-an"], "researching"),
      slot("dining", "dining", "Dining", ["days"], "waived"),
    ];
    const p = previewImpact({ slots: partial, changed: { slotId: "brief", fields: ["dates"] } });
    expect(p).toEqual({ reopens: ["Stay · Hoi An"], rechecks: [], keeps: ["Route"] });
    const all = change(["dates", "budget"]);
    const labels = [...all.reopens, ...all.rechecks, ...all.keeps];
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.sort()).toEqual(slots.filter((s) => s.kind !== "brief" && s.status === "decided").map((s) => s.label).sort());
  });
});

describe("previewImpact: decision changes", () => {
  it("a new route reopens everything built on it", () => {
    const p = previewImpact({ slots, changed: { slotId: "route" } });
    expect(p).toEqual({ reopens: ["Flights", ...STAYS, "Checklist", "Day plan", "Dining"], rechecks: [], keeps: [] });
  });

  it("a new stay only re-checks the plan that depends on it", () => {
    const p = previewImpact({ slots, changed: { slotId: "stay:hoi-an" } });
    expect(p).toEqual({ reopens: [], rechecks: ["Day plan", "Dining"], keeps: ["Route", "Flights", "Stay · Da Nang", "Checklist"] });
  });

  it("new flights touch nothing unless the day plan depends on them", () => {
    expect(previewImpact({ slots, changed: { slotId: "flights" } }).rechecks).toEqual([]);
    const soft = slots.map((s) => (s.slotId === "days" ? { ...s, dependsOn: [...s.dependsOn, "flights"] } : s));
    expect(previewImpact({ slots: soft, changed: { slotId: "flights" } }).rechecks).toEqual(["Day plan", "Dining"]);
  });

  it("tolerates unknown slots and dependency cycles", () => {
    expect(previewImpact({ slots, changed: { slotId: "nope" } }).reopens).toEqual([]);
    const cyclic = [slot("a", "days", "A", ["b"], "decided", "x"), slot("b", "dining", "B", ["a"], "decided", "y")];
    expect(previewImpact({ slots: cyclic, changed: { slotId: "a" } })).toEqual({ reopens: [], rechecks: ["B"], keeps: [] });
  });
});
