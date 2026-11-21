import type { Card } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { buildFixture, withChanges, withDisplayCurrency } from "../src/fixtures/vietnam";
import { DISPLAY_FIELD, displayCurrencyPatch, withDisplayAssumption } from "../src/lib/brief";
import { reopenCause, reopenNote } from "../src/lib/reopened";

const card = (id: string, payload: Record<string, unknown>, state = "shown"): Card => ({ id, slotId: null, state, shownAt: null, payload } as unknown as Card);
const plan = (extra: Record<string, unknown> = {}) => card("days", { type: "day_plan", title: "Your 3 days", slotId: "days", optionId: "o", days: [], findings: [], accepted: false, ...extra });
const msg = (text: string) => card("m", { type: "message", text });
const chosen = (title: string) => card("opt", { type: "options", title, slotId: "stay:hoi-an", optionIds: [], chosenId: "x", delegated: false }, "answered");

describe("a day plan handed back: the card's own `reopened` field", () => {
  it("takes the days from the field, whatever the Concierge said above the card", () => {
    const feed = [msg("Here is your plan again."), plan()];
    expect(reopenNote({ days: [4, 5], reason: "changed_upstream" }, feed, "days")).toEqual({ days: [4, 5], why: "after something earlier in the trip changed" });
    // the sentence and the field disagree: the field wins
    const odd = [msg("Day 1 changed with what you just updated. Have a look."), plan()];
    expect(reopenNote({ days: [2], reason: "changed_upstream" }, odd, "days")?.days).toEqual([2]);
  });

  it("orders the days, drops repeats and anything that is not a day number", () => {
    expect(reopenNote({ days: [5, 2, 2, 0, 1.5, -1], reason: "changed_upstream" }, [plan()], "days")?.days).toEqual([2, 5]);
    expect(reopenNote({ days: [], reason: "changed_upstream" }, [plan()], "days")).toEqual({ days: [], why: "after something earlier in the trip changed" });
  });

  it("names the step answered just before the card as the cause, when the feed shows one", () => {
    const feed = [chosen("Stays · Da Nang · 2 nights"), msg("anything"), plan()];
    expect(reopenCause(feed, "days")).toBe("your choice for Stays · Da Nang");
    expect(reopenNote({ days: [4], reason: "changed_upstream" }, feed, "days")).toEqual({ days: [4], why: "after your choice for Stays · Da Nang" });
    const gate = card("g", { type: "gate", gate: "change_brief", accepted: true, pendingAction: { type: "edit_brief", patch: { dates: { start: "2027-03-01" } } } }, "answered");
    expect(reopenCause([gate, plan()], "days")).toBe("your new dates");
    const find = card("d", { type: "discovery", title: "the lantern boat", accepted: true }, "answered");
    expect(reopenCause([find, plan()], "days")).toBe("adding the lantern boat");
    // an earlier day plan ends the search: what happened before it belongs to that one
    expect(reopenCause([chosen("Stays · Hue"), card("old", { type: "day_plan", accepted: true }), plan()], "days")).toBeNull();
    expect(reopenCause([plan()], "missing")).toBeNull();
  });

  it("reads reason codes as words and shows a written reason as written", () => {
    expect(reopenNote({ days: [1], reason: "no_longer_holds" }, [plan()], "days")?.why).toBe("after a choice it was built on stopped holding");
    expect(reopenNote({ days: [1], reason: "some_new_code" }, [plan()], "days")?.why).toBe("after your last update");
    expect(reopenNote({ days: [1], reason: "Your Da Nang stay moved to the beach." }, [plan()], "days")?.why).toBe("(Your Da Nang stay moved to the beach)");
  });

  it("falls back to the Concierge's line for a card without the field, and is nothing for an ordinary plan", () => {
    const old = [msg("Day 2 and day 3 changed with what you just updated. Have a look before it goes back into the plan."), plan()];
    expect(reopenNote(undefined, old, "days")).toEqual({ days: [2, 3], why: "after your last update" });
    expect(reopenNote(null, [chosen("Stays · Hoi An"), old[0] as Card, plan()], "days")).toEqual({ days: [2, 3], why: "after your choice for Stays · Hoi An" });
    expect(reopenNote(undefined, [msg("Your 3 days, built around the lantern boat."), plan()], "days")).toBeNull();
    expect(reopenNote(null, [plan()], "days")).toBeNull();
  });

  it("the change scenario's day plan carries the field, and reads the same as before", () => {
    const view = withChanges(buildFixture("full"));
    const days = view.feed.find((c) => c.id === "c-days");
    const reopened = days?.payload.type === "day_plan" ? days.payload.reopened : undefined;
    expect(reopened).toEqual({ days: [4, 5], reason: "changed_upstream" });
    expect(reopenNote(reopened, view.feed, "c-days")).toEqual({ days: [4, 5], why: "after your choice for Stays · Da Nang" });
    const first = buildFixture("full").feed.find((c) => c.id === "c-days");
    expect(first?.payload.type === "day_plan" ? first.payload.reopened ?? null : "missing").toBeNull();
    expect(reopenNote(null, buildFixture("full").feed, "c-days")).toBeNull();
  });
});

describe("the display currency among the assumption chips", () => {
  const brief = buildFixture("full").trip.brief;
  const inAud = withDisplayCurrency(buildFixture("full"), "AUD").trip.brief;

  it("is not a chip while prices show in the trip's own currency", () => {
    expect(withDisplayAssumption(brief.assumptions, brief)).toBe(brief.assumptions);
    expect(withDisplayAssumption(brief.assumptions, { ...brief, budget: { ...brief.budget, displayCurrency: "usd" } })).toBe(brief.assumptions);
  });

  it("is added as a default when the engine picked a home currency without listing it", () => {
    const out = withDisplayAssumption(inAud.assumptions, inAud);
    expect(out).toHaveLength(inAud.assumptions.length + 1);
    expect(out.at(-1)).toEqual({ field: DISPLAY_FIELD, label: "Prices in AUD", confidence: 0.6, source: "default" });
    expect(out.slice(0, -1)).toEqual(inAud.assumptions);
  });

  it("leaves the engine's own entry alone once the traveler has chosen", () => {
    const stated = [...inAud.assumptions, { field: "displayCurrency", label: "Prices in EUR", confidence: 1, source: "stated" as const }];
    expect(withDisplayAssumption(stated, inAud)).toBe(stated);
    // "show it in the trip's currency" is a choice too: the engine says "Prices in USD" and the brief carries null
    const back = [...brief.assumptions, { field: "displayCurrency", label: "Prices in USD", confidence: 1, source: "stated" as const }];
    expect(withDisplayAssumption(back, brief).map((a) => a.label)).toContain("Prices in USD");
  });

  it("builds the same patch as Trip details: a code, or null for the trip's own currency", () => {
    expect(displayCurrencyPatch(brief, "eur")).toEqual({ budget: { displayCurrency: "EUR" } });
    expect(displayCurrencyPatch(inAud, "USD")).toEqual({ budget: { displayCurrency: null } });
    expect(displayCurrencyPatch(inAud, " inr ")).toEqual({ budget: { displayCurrency: "INR" } });
  });
});
