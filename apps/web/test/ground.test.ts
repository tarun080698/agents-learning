import type { Card, FlightData } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { buildBostonDossier, buildBostonFixture, buildGoaFixture } from "../src/fixtures/boston";
import { buildFixture } from "../src/fixtures/vietnam";
import { budgetCapPatch, budgetChoices, capOfChoice, isOptionalQuestion, looksLikeAmount, readAmount, readBudgetPrompt } from "../src/lib/brief";
import { flightHeadline, optionSummary, refineMiss } from "../src/lib/cards";
import { readDossier } from "../src/lib/dossier";
import { groundModeOf, withJourney } from "../src/lib/map";
import { doorToDoor, groundInPlay, journeyMode, journeyOption, legEnds, mapJourney, modeOf, operatorOf, priceUnit, roadKm } from "../src/lib/travel";

const flights = (view: ReturnType<typeof buildBostonFixture>, id: string): FlightData => {
  const d = view.options[id]?.data;
  if (!d || d.kind !== "flights") throw new Error(`no flights option ${id}`);
  return d;
};

describe("getting there by more than air", () => {
  const boston = buildBostonFixture("plan");
  const goa = buildGoaFixture();
  const vietnam = buildFixture("full");

  it("a leg without a mode is a flight: trips planned before modes existed read exactly as before", () => {
    const old = flights(vietnam, "fl-icn");
    expect(modeOf(old.outbound)).toBe("flight");
    expect(journeyMode(old)).toBe("flight");
    expect(legEnds(old.outbound)).toEqual({ from: "JFK", to: "DAD" });
    expect(operatorOf(old.outbound)).toBe("Korean Air");
    expect(doorToDoor(old)).toBeNull();
    expect(priceUnit(old, 1)).toBe("total");
    expect(groundInPlay(vietnam)).toBe(false);
    expect(mapJourney(vietnam)).toBeNull();
    expect(optionSummary(vietnam.options["fl-icn"]!)).toBe("JFK ⇄ DAD · 1 stop via ICN");
  });

  it("a train names its stations and operator; a drive has neither, and is priced once for the car", () => {
    const train = flights(boston, "go-train");
    expect(journeyMode(train)).toBe("train");
    expect(legEnds(train.outbound)).toEqual({ from: "New York Penn Station (Moynihan Train Hall)", to: "Boston South Station" });
    expect(operatorOf(train.outbound)).toBe("Amtrak Northeast Regional");
    expect(doorToDoor(train)).toBe("5h 30m door to door");
    expect(priceUnit(train, 4)).toBe("total for 4");
    const drive = flights(boston, "go-drive");
    expect(legEnds(drive.outbound)).toEqual({ from: "New York", to: "Boston" });
    expect(operatorOf(drive.outbound)).toBeNull();
    expect(priceUnit(drive, 4)).toBe("one car for 4");
    expect(priceUnit(drive, 1)).toBe("for the car");
  });

  it("names a ground option by what it is, never by stops", () => {
    const train = flights(goa, "goa-train");
    expect(flightHeadline({ ...train, summary: "A long paragraph about the journey. It goes on." })).toBe("Train, overnight · Indian Railways · Konkan Kanya Express (20111)");
    expect(flightHeadline({ ...flights(boston, "go-drive"), summary: "" })).toBe("Drive");
    expect(optionSummary(boston.options["go-train"]!)).toBe("New York ⇄ Boston · Train · Northeast Regional");
    for (const id of ["go-train", "go-drive", "go-coach"]) expect(flightHeadline(flights(boston, id)).toLowerCase()).not.toContain("nonstop");
  });

  it("the slot label and the pick decide how the way in is drawn", () => {
    expect(groundInPlay(boston)).toBe(true);
    expect(journeyOption(boston)?.outbound.mode).toBe("train");
    expect(mapJourney(boston)).toEqual({ mode: "train", arrives: "Boston South Station" });
    expect(mapJourney(goa)).toEqual({ mode: "train", arrives: "Madgaon Junction" });
    // once decided, the decision wins over the card's pick
    const drove = { ...boston, slots: boston.slots.map((s) => (s.slotId === "flights" ? { ...s, decision: { optionId: "go-drive", by: "user" as const, reason: null, external: null, at: "2026-11-21T15:02:00.000Z" } } : s)) };
    expect(mapJourney(drove)?.mode).toBe("drive");
  });

  it("the map re-reads the engine's flight path and airport pin for a ground journey; a drive has no terminal", () => {
    const byTrain = withJourney(boston.map, { mode: "train", arrives: "Boston South Station" });
    const path = byTrain.find((f) => f.kind === "path" && f.role === "flight");
    expect(groundModeOf(path!.id)).toBe("train");
    const pin = byTrain.find((f) => f.kind === "pin" && f.role === "airport");
    expect(pin && pin.kind === "pin" ? pin.label : null).toBe("Boston South Station");
    const byCar = withJourney(boston.map, { mode: "drive", arrives: "Boston" });
    expect(byCar.some((f) => f.kind === "pin" && f.role === "airport")).toBe(false);
    expect(groundModeOf(byCar.find((f) => f.kind === "path" && f.role === "flight")!.id)).toBe("drive");
    expect(withJourney(boston.map, null)).toBe(boston.map);
    expect(groundModeOf("flight:outbound")).toBeNull();
    // roughly how far the drive is: the line on the map times the road factor, rounded
    const km = roadKm(boston.map);
    expect(km).toBeGreaterThan(330);
    expect(km).toBeLessThan(420);
    expect((km ?? 0) % 10).toBe(0);
    expect(roadKm([])).toBeNull();
  });
});

describe("the optional budget question", () => {
  it("only the budget is optional", () => {
    expect(isOptionalQuestion("budget")).toBe(true);
    for (const id of ["dates", "origin", "destination", "nights", "pace"]) expect(isOptionalQuestion(id)).toBe(false);
  });

  it("reads the prompt apart from its tail", () => {
    expect(readBudgetPrompt("Roughly what should the whole trip cost, all 4 travelers? (optional, in USD)")).toEqual({ question: "Roughly what should the whole trip cost, all 4 travelers?", currency: "USD" });
    expect(readBudgetPrompt("Roughly what should the whole trip cost, everything included? (optional, in eur)")).toEqual({ question: "Roughly what should the whole trip cost, everything included?", currency: "EUR" });
    expect(readBudgetPrompt("What is your budget?")).toEqual({ question: "What is your budget?", currency: null });
  });

  it("a chip is a ceiling; skip is none; anything else is not a chip", () => {
    expect(capOfChoice("under:1100")).toBe(1100);
    expect(capOfChoice("range:1100-1900")).toBe(1900);
    expect(capOfChoice("skip")).toBeNull();
    expect(capOfChoice("$2,400")).toBeUndefined();
  });

  it("reads a typed amount in the currency prices are shown in, or says it cannot", () => {
    expect(readAmount("$2,400", "USD", null)).toBe(2400);
    expect(readAmount("2.5k", "USD", null)).toBe(2500);
    expect(readAmount("1800", "USD", { currency: "EUR", rate: 0.9 })).toBe(2000);
    expect(readAmount("€1,800", "USD", { currency: "EUR", rate: 0.9 })).toBe(2000);
    expect(readAmount("$1,800", "USD", { currency: "EUR", rate: 0.9 })).toBe(1800);
    expect(readAmount("€1,800", "USD", null)).toBeUndefined(); // no rate for it: the Concierge reads it instead
    expect(readAmount("a lot", "USD", null)).toBeUndefined();
    expect(readAmount("12", "USD", null)).toBeUndefined();
    expect(looksLikeAmount("2.5k")).toBe(true);
    expect(looksLikeAmount("no limit")).toBe(true);
    expect(looksLikeAmount("cheap")).toBe(false);
  });

  it("a new cap travels with its chip; clearing it goes back to the assumed level", () => {
    const brief = buildBostonFixture("ask").trip.brief;
    const set = budgetCapPatch(brief, 2400);
    expect(set.label).toBe("Under $2,400");
    expect(set.patch.budget).toEqual({ cap: 2400 });
    const chips = set.patch.assumptions as { field: string; label: string; source: string }[];
    expect(chips.filter((a) => a.field === "budget")).toEqual([{ field: "budget", label: "Under $2,400", confidence: 1, source: "stated" }]);
    expect(chips.filter((a) => a.field !== "budget")).toHaveLength(brief.assumptions.length - 1);
    expect(budgetCapPatch(brief, null).label).toBe("Mid budget (assumed)");
  });

  it("finds the ranges the engine worked out, wherever the feed still has them", () => {
    expect(budgetChoices(buildBostonFixture("ask").feed).map((c) => c.value)).toEqual(["under:1100", "range:1100-1900", "range:1900-3200", "skip"]);
    expect(budgetChoices(buildBostonFixture("plan").feed)).toHaveLength(4); // answered, and still there for a later change
    expect(budgetChoices(buildFixture("full").feed)).toEqual([]);
  });
});

describe("a refine that could only partly be done", () => {
  const view = buildBostonFixture("refined");
  it("is found beside the day plan it answers, and nowhere else", () => {
    expect(refineMiss(view.feed, "b-days")).toMatchObject({ where: "above" });
    expect(refineMiss(view.feed, "b-days")?.text).toMatch(/^the Boston Tea Party Ships are closed/);
    expect(refineMiss(buildBostonFixture("plan").feed, "b-days")).toBeNull();
    expect(refineMiss(view.feed, "nope")).toBeNull();
    // a plan reworked in place gets the line after it
    const at = view.feed.findIndex((c) => c.id === "b-days");
    const miss = view.feed.find((c) => c.id === "b-miss") as Card;
    const moved = [...view.feed.filter((c) => c.id !== "b-miss").slice(0, at), miss, ...view.feed.filter((c) => c.id !== "b-miss").slice(at)];
    expect(refineMiss(moved, "b-days")?.where).toBe("below");
  });
});

describe("the dossier of a trip by train", () => {
  it("carries the mode, the dishes to try and the getting-around advice", () => {
    const model = readDossier(buildBostonDossier());
    expect(model.flights?.outbound.mode).toBe("train");
    expect(model.dishes.map((d) => d.dish)).toEqual(["Lobster roll", "Cannoli", "New England clam chowder", "Boston cream pie"]);
    expect(model.dining).toHaveLength(6);
    expect(model.dining.filter((p) => p.dish == null)).toHaveLength(3);
    expect(model.logistics.some((i) => i.id === "getting-around-boston" && i.choices.length === 0)).toBe(true);
    const walk = model.days[0]?.items.find((i) => i.waypoints && i.waypoints.length > 0);
    expect(walk?.description).toContain("red-brick line");
    expect(walk?.waypoints).toHaveLength(7);
    expect(walk?.travelMode).toBe("walk");
  });
});
