import type { Card } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { buildDossierFixture } from "../src/fixtures/dossier";
import { buildFixture, withChanges, withDisplayCurrency } from "../src/fixtures/vietnam";
import { briefChange, draftFromBrief, previewBrief } from "../src/lib/brief";
import { dayPlanReopen, leaveNote, leavesDaysBefore, splitStayFacts } from "../src/lib/cards";
import { money } from "../src/lib/format";
import { activeDisplay, currencyChoices, dualMoney, dualText, formatMoney, localeFor, rateNote } from "../src/lib/money";

const AUD = { currency: "AUD", rate: 1.5, asOf: "2026-11-21T09:00:00.000Z" };
const INR = { currency: "INR", rate: 84.2, asOf: "2026-11-21T09:00:00.000Z" };

describe("money: formatting by currency", () => {
  it("writes US dollars the way the app always has", () => {
    expect(formatMoney(1800)).toBe("$1,800");
    expect(formatMoney(1859.6)).toBe("$1,860");
    expect(formatMoney(12.5, "USD", { cents: true })).toBe("$12.50");
    expect(money(1120, "USD")).toBe("$1,120"); // the older helper goes through the same formatter
  });
  it("keeps other dollars distinguishable from US dollars", () => {
    expect(formatMoney(2700, "AUD")).toBe("A$2,700");
    expect(formatMoney(2466, "CAD")).toBe("CA$2,466");
    expect(formatMoney(2970, "NZD")).toBe("NZ$2,970");
    expect(formatMoney(14040, "HKD")).toBe("HK$14,040");
  });
  it("groups Indian rupees in lakhs, as they are written at home", () => {
    expect(localeFor("INR")).toBe("en-IN");
    expect(formatMoney(151560, "INR")).toBe("₹1,51,560");
    expect(formatMoney(12345678, "INR")).toBe("₹1,23,45,678");
    expect(formatMoney(6567, "inr")).toBe("₹6,567");
    expect(localeFor("EUR")).toBe("en-US");
  });
  it("uses each currency's own symbol and no decimals for whole-trip amounts", () => {
    expect(formatMoney(1656, "EUR")).toBe("€1,656");
    expect(formatMoney(1422, "GBP")).toBe("£1,422");
    expect(formatMoney(270000, "JPY")).toBe("¥270,000");
    expect(formatMoney(1650.4, "CHF").replace(/\u00a0/g, " ")).toBe("CHF 1,650"); // Intl puts a no-break space after a code
  });
  it("never throws on a code it does not know, or on a bad number", () => {
    expect(formatMoney(100, "??")).toBe("?? 100");
    expect(formatMoney(Number.NaN, "USD")).toBe("$0");
  });
});

describe("money: home currency first, base amount beside it", () => {
  it("leads with the conversion and marks the base amount as approximate", () => {
    expect(dualMoney(1800, "USD", AUD)).toEqual({ primary: "A$2,700", secondary: "≈ $1,800", currency: "AUD" });
    expect(dualText(1800, "USD", AUD)).toBe("A$2,700 · ≈ $1,800");
    expect(dualText(1800, "USD", INR)).toBe("₹1,51,560 · ≈ $1,800");
    expect(dualMoney(78, "USD", AUD).primary).toBe("A$117");
  });
  it("shows the plain amount when there is no rate, the same currency, or a broken rate", () => {
    const plain = { primary: "$1,800", secondary: null, currency: "USD" };
    expect(dualMoney(1800, "USD", null)).toEqual(plain);
    expect(dualMoney(1800, "USD", undefined)).toEqual(plain);
    expect(dualMoney(1800, "USD", { currency: "USD", rate: 1, asOf: "" })).toEqual(plain);
    expect(dualMoney(1800, "USD", { currency: "usd", rate: 1, asOf: "" })).toEqual(plain);
    expect(dualMoney(1800, "USD", { currency: "AUD", rate: 0, asOf: "" })).toEqual(plain);
    expect(dualMoney(1800, "USD", { currency: "AUD", rate: Number.NaN, asOf: "" })).toEqual(plain);
    expect(dualMoney(1800, "USD", { currency: "Australian", rate: 1.5, asOf: "" })).toEqual(plain);
    expect(activeDisplay("USD", AUD)).toEqual(AUD);
    expect(activeDisplay("AUD", AUD)).toBeNull();
  });
  it("leaves an amount alone when it is not in the trip's base currency", () => {
    // the rate is USD -> AUD; a price quoted in EUR cannot be converted with it
    expect(dualMoney(500, "EUR", AUD, { tripBase: "USD" })).toEqual({ primary: "€500", secondary: null, currency: "EUR" });
    expect(dualMoney(500, "USD", AUD, { tripBase: "USD" }).primary).toBe("A$750");
  });
  it("describes the rate in one line", () => {
    expect(rateNote("USD", AUD)).toBe("1 USD = 1.50 AUD · rate of Nov 21");
    expect(rateNote("USD", INR)).toBe("1 USD = 84.2 INR · rate of Nov 21");
    expect(rateNote("USD", { currency: "JPY", rate: 150, asOf: "not a date" })).toBe("1 USD = 150 JPY");
    expect(rateNote("USD", { currency: "KWD", rate: 0.0307, asOf: "2026-11-21T09:00:00Z" })).toBe("1 USD = 0.0307 KWD · rate of Nov 21");
  });
  it("offers the trip's own currency first and never loses the one in use", () => {
    const list = currencyChoices("USD", "ISK");
    expect(list[0]?.code).toBe("USD");
    expect(list.map((c) => c.code)).toContain("ISK");
    expect(new Set(list.map((c) => c.code)).size).toBe(list.length);
    expect(currencyChoices("USD", null).map((c) => c.code).slice(0, 4)).toEqual(["USD", "EUR", "GBP", "INR"]);
  });
});

describe("trip details: display currency", () => {
  const brief = buildFixture("full").trip.brief;
  it("starts on the trip's own currency and sends only the change", () => {
    const d = draftFromBrief(brief);
    expect(d.displayCurrency).toBe("USD");
    expect(briefChange(brief, d).patch).toEqual({});
    const change = briefChange(brief, { ...d, displayCurrency: "AUD" });
    expect(change.patch).toEqual({ budget: { displayCurrency: "AUD" } });
    expect(change.summary).toEqual(["Prices in AUD"]);
    expect(change.problems).toEqual([]);
  });
  it("goes back to the trip's currency with null, and travels with other budget edits", () => {
    const inAud = previewBrief(brief, { budget: { displayCurrency: "AUD" } });
    expect(inAud.budget.displayCurrency).toBe("AUD");
    expect(draftFromBrief(inAud).displayCurrency).toBe("AUD");
    expect(briefChange(inAud, { ...draftFromBrief(inAud), displayCurrency: "USD" }).patch).toEqual({ budget: { displayCurrency: null } });
    expect(briefChange(brief, { ...draftFromBrief(brief), displayCurrency: "INR", cap: "2500" }).patch).toEqual({ budget: { cap: 2500, displayCurrency: "INR" } });
    expect(previewBrief(inAud, { budget: { displayCurrency: null } }).budget.displayCurrency).toBeNull();
  });
});

describe("fixtures: home currency and engine changes", () => {
  it("carries the rate on the view, the review card and the dossier", () => {
    const view = withDisplayCurrency(buildFixture("full"), "aud");
    expect(view.trip.brief.budget.displayCurrency).toBe("AUD");
    expect(view.budget.display).toMatchObject({ currency: "AUD", rate: 1.5 });
    const review = view.feed.find((c) => c.payload.type === "review");
    expect(review?.payload.type === "review" ? review.payload.budget.display?.currency : null).toBe("AUD");
    expect(withDisplayCurrency(buildFixture("full"), "XXX").budget.display ?? null).toBeNull(); // no sample rate: unchanged
    expect(buildDossierFixture("INR").budget.display).toMatchObject({ currency: "INR", rate: 84.2 });
    expect(buildDossierFixture().budget.display ?? null).toBeNull();
  });
  it("the change scenario adds a caution, a failed-dining notice and a reopened day plan", () => {
    const view = withChanges(buildFixture("full"));
    const ids = view.feed.map((c) => c.id);
    expect(ids.indexOf("c-caution")).toBe(ids.indexOf("c-msg-route") - 1);
    expect(ids).toContain("c-dining-failed");
    expect(ids).not.toContain("c-dining");
    const failed = view.feed.find((c) => c.id === "c-dining-failed");
    expect(failed?.payload.type === "notice" ? failed.payload.choices.map((c) => c.value) : []).toEqual(["retry", "skip"]);
    expect(dayPlanReopen(view.feed, "c-days")).toEqual({ days: [4, 5], cause: "your choice for Stays · Da Nang" });
    expect(dayPlanReopen(buildFixture("full").feed, "c-days")).toBeNull();
  });
});

describe("day plans handed back", () => {
  const card = (id: string, payload: Record<string, unknown>, state = "shown"): Card => ({ id, slotId: null, state, shownAt: null, payload } as unknown as Card);
  const plan = (accepted = false) => card("days", { type: "day_plan", title: "Your 3 days", slotId: "days", optionId: "o", days: [], findings: [], accepted });
  const msg = (text: string) => card("m", { type: "message", text });
  it("reads which days changed from the line the engine says before the card", () => {
    expect(dayPlanReopen([msg("Day 2 changed with what you just updated. Have a look before it goes back into the plan."), plan()], "days")).toEqual({ days: [2], cause: null });
    expect(dayPlanReopen([msg("Day 1 and day 2 and day 3 changed with what you just updated. Have a look."), plan()], "days")?.days).toEqual([1, 2, 3]);
    expect(dayPlanReopen([msg("5 days changed with what you just updated. Have a look."), plan()], "days")).toEqual({ days: [], cause: null });
    expect(dayPlanReopen([msg("The day plan changed with what you just updated. Have a look."), plan()], "days")).toEqual({ days: [], cause: null });
  });
  it("is not a reopen for a first plan, an accepted plan, or an unrelated message", () => {
    expect(dayPlanReopen([msg("Your 3 days, built around the lantern boat."), plan()], "days")).toBeNull();
    expect(dayPlanReopen([msg("Day 2 changed with what you just updated."), plan(true)], "days")).toBeNull();
    expect(dayPlanReopen([plan()], "days")).toBeNull();
    expect(dayPlanReopen([], "nope")).toBeNull();
  });
  it("names the cause when the step answered just before shows it", () => {
    const gate = card("g", { type: "gate", gate: "change_brief", title: "Move the trip to Mar 1–5?", detail: "", impact: { reopens: [], rechecks: [], keeps: [] }, pendingAction: { type: "edit_brief", patch: { dates: { start: "2027-03-01", end: "2027-03-05" } }, confirmed: true }, confirmLabel: "Move dates", cancelLabel: "Cancel", accepted: true }, "answered");
    const line = msg("Day 1 changed with what you just updated. Have a look.");
    expect(dayPlanReopen([gate, msg("Dates moved."), line, plan()], "days")?.cause).toBe("your new dates");
    const declined = card("g", { ...(gate.payload as object), accepted: false }, "answered");
    expect(dayPlanReopen([declined, line, plan()], "days")?.cause).toBeNull();
    const added = card("d", { type: "discovery", discoveryId: "x", title: "Lantern boats on the river", detail: "", image: null, addLabel: "Add", accepted: true, sources: [] }, "answered");
    expect(dayPlanReopen([added, line, plan()], "days")?.cause).toBe("adding Lantern boats on the river");
  });
});

describe("flights that leave before the trip starts", () => {
  it("counts the days between leaving home and the first day there", () => {
    expect(leavesDaysBefore("2027-02-21T01:05", "2027-02-22")).toBe(1);
    expect(leavesDaysBefore("2027-02-20T02:10", "2027-02-22")).toBe(2);
    expect(leavesDaysBefore("2027-02-22T07:30", "2027-02-22")).toBe(0);
    expect(leavesDaysBefore("2027-02-23T07:30", "2027-02-22")).toBe(0); // leaves after the start: nothing to say here
    expect(leavesDaysBefore(null, "2027-02-22")).toBe(0);
    expect(leavesDaysBefore("2027-02-21T01:05", null)).toBe(0);
    expect(leavesDaysBefore("2026-12-01T01:05", "2027-02-22")).toBe(0); // far apart: a mismatch, not an early departure
    expect(leavesDaysBefore("soon", "2027-02-22")).toBe(0);
  });
  it("says it in the engine's words", () => {
    expect(leaveNote(1)).toBe("Leaves the day before");
    expect(leaveNote(2)).toBe("Leaves 2 days before");
    expect(leaveNote(0)).toBeNull();
  });
});

describe("stay rate estimates", () => {
  it("pulls the range out of the facts and keeps what it rests on", () => {
    const { facts, range } = splitStayFacts(["24/7 gym", "Estimated $120-$180 a night, typical for this kind of place in River North on these dates; check the live rate before booking", "Lobby bar"]);
    expect(facts).toEqual(["24/7 gym", "Lobby bar"]);
    expect(range).toEqual({ low: 120, high: 180, basis: "Typical for this kind of place in River North on these dates" });
  });
  it("reads thousands, an en dash, and the family-room wording", () => {
    expect(splitStayFacts(["Estimated $1,200–$1,850 a night, from a rate listed for this property; check the live rate before booking"]).range).toEqual({ low: 1200, high: 1850, basis: "From a rate listed for this property" });
    const family = splitStayFacts(["Estimated $192-$288 a night for a family room or two rooms for your party (about 1.6 times the double rate, worked out from its price level and rating); ask for connecting rooms and check the live rate when booking"]);
    expect(family.range?.low).toBe(192);
    expect(family.range?.high).toBe(288);
    expect(family.range?.basis).toMatch(/^For a family room or two rooms for your party/);
    expect(family.range?.basis).not.toMatch(/check the live rate/);
  });
  it("leaves ordinary facts alone, and nonsense ranges as plain facts", () => {
    expect(splitStayFacts(["River-view balcony", "Breakfast included"])).toEqual({ facts: ["River-view balcony", "Breakfast included"], range: null });
    expect(splitStayFacts(["Estimated $200-$90 a night, odd"]).range).toBeNull();
    expect(splitStayFacts([]).range).toBeNull();
  });
});
