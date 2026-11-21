import { Brief, type Action } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { buildDossierFixture } from "../src/fixtures/dossier";
import { buildFixture } from "../src/fixtures/vietnam";
import { airportSuggestions, originPatch, searchAirports } from "../src/lib/airports";
import { briefChange, draftFromBrief, parseCap, previewBrief, withNights, withRange } from "../src/lib/brief";
import { activeCardId, flightHeadline, flightNote, isAnswered, isPassive, optionSummary } from "../src/lib/cards";
import { dossierMap, readDossier } from "../src/lib/dossier";
import { addDays, clock, dateRange, dayOffset, diffDays, hours, localTime, minutes, money, slugify } from "../src/lib/format";
import { boundsOf, focusPoints, layoutLabels, pinsOf } from "../src/lib/map";
import { applyOptimistic, type PendingAction } from "../src/lib/optimistic";

const pending = (action: Action, id = 1): PendingAction => ({ id, action, at: "2026-11-20T14:10:00.000Z" });

describe("format", () => {
  it("prints date ranges the way the trip bar needs them", () => {
    expect(dateRange("2027-02-22", "2027-02-26")).toBe("Feb 22–26");
    expect(dateRange("2027-02-27", "2027-03-03")).toBe("Feb 27 – Mar 3");
    expect(dateRange("2027-02-22", null)).toBe("Feb 22");
    expect(dateRange(null, null)).toBe("");
  });
  it("does date arithmetic on calendar days, independent of the local zone", () => {
    expect(addDays("2027-02-26", 4)).toBe("2027-03-02");
    expect(diffDays("2027-02-22", "2027-02-26")).toBe(4);
    expect(dayOffset("2027-02-20T13:05", "2027-02-22T10:40")).toBe(2);
    expect(localTime("2027-02-21T09:15")).toBe("09:15");
  });
  it("formats time, money and slugs", () => {
    expect(clock(232)).toBe("3:52");
    expect(clock(3725)).toBe("1:02:05");
    expect(hours(21.6)).toBe("21h 36m");
    expect(minutes(69)).toBe("1 h 9");
    expect(money(1860)).toBe("$1,860");
    expect(slugify("Central Vietnam · Feb 1–5")).toBe("central-vietnam-feb-1-5");
  });
});

describe("cards", () => {
  it("knows which card owns the keyboard", () => {
    const full = buildFixture("full");
    expect(activeCardId(full.feed)).toBe("c-review"); // the reveal after it is passive
    expect(activeCardId(buildFixture("early").feed)).toBe("c-ask");
    expect(activeCardId(buildFixture("done").feed)).toBeNull();
  });
  it("treats every card in the locked fixture as answered or passive", () => {
    for (const c of buildFixture("done").feed) expect(isPassive(c.payload) || isAnswered(c), c.id).toBe(true);
  });
});

describe("optimistic updates", () => {
  it("choose: answers the card, decides the slot, moves the budget and the map, without touching the server view", () => {
    const server = buildFixture("full");
    const before = JSON.stringify(server);
    const next = applyOptimistic(server, [pending({ type: "choose", slotId: "stay:hoi-an", optionId: "st-riverside" })]);
    expect(JSON.stringify(server)).toBe(before);

    const card = next.feed.find((c) => c.id === "c-stay");
    expect(card?.state).toBe("answered");
    expect(card?.payload.type === "options" && card.payload.chosenId).toBe("st-riverside");
    expect(next.slots.find((s) => s.slotId === "stay:hoi-an")?.status).toBe("decided");
    expect(next.progress.decided).toBe(server.progress.decided + 1);
    expect(next.budget.total).toBe(server.budget.total); // this slot already has a budget line in the fixture
    const pins = pinsOf(next.map);
    expect(pins.find((p) => p.optionId === "st-riverside")?.role).toBe("stay");
    expect(pins.some((p) => p.optionId === "st-villa")).toBe(false);
  });
  it("choose adds a budget line when the slot had none (3 nights at the nightly rate)", () => {
    const server = buildFixture("full");
    server.budget = { ...server.budget, total: 1120, lines: server.budget.lines.filter((l) => l.slotId === "flights") };
    server.options["route-central"]!.status = "chosen";
    const next = applyOptimistic(server, [pending({ type: "choose", slotId: "stay:hoi-an", optionId: "st-riverside" })]);
    expect(next.budget.total).toBe(1120 + 78 * 3);
  });
  it("delegate takes the recommended option and marks it as picked for you", () => {
    const next = applyOptimistic(buildFixture("full"), [pending({ type: "delegate", slotId: "flights" })]);
    const card = next.feed.find((c) => c.id === "c-flights");
    expect(card?.payload.type === "options" && card.payload).toMatchObject({ chosenId: "fl-icn", delegated: true });
    expect(next.slots.find((s) => s.slotId === "flights")?.decision?.by).toBe("delegated");
  });
  it("replays several in-flight actions in order", () => {
    const next = applyOptimistic(buildFixture("full"), [
      pending({ type: "say", text: "Make day 3 slower" }, 1),
      pending({ type: "duel_pick", cardId: "c-duel", choice: "b" }, 2),
      pending({ type: "checklist_set", cardId: "c-checklist", itemId: "esim", choice: "add" }, 3),
      pending({ type: "reject", slotId: "route", optionId: "route-north", reason: "too cold" }, 4),
      pending({ type: "lock" }, 5),
    ]);
    expect(next.feed.at(-1)?.payload).toEqual({ type: "user_message", text: "Make day 3 slower" });
    const duel = next.feed.find((c) => c.id === "c-duel");
    expect(duel?.payload.type === "duel" && duel.payload.picked).toBe("b");
    const list = next.feed.find((c) => c.id === "c-checklist");
    expect(list?.payload.type === "checklist" && list.payload.items.find((i) => i.id === "esim")?.choice).toBe("add");
    expect(list?.state).toBe("shown"); // setting an item does not close the card
    expect(next.options["route-north"]).toMatchObject({ status: "rejected", rejection: "too cold" });
    const review = next.feed.find((c) => c.id === "c-review");
    expect(review?.payload.type === "review" && review.payload.locked).toBe(true);
  });
  it("ignores actions about cards that are not there", () => {
    const server = buildFixture("early");
    const next = applyOptimistic(server, [pending({ type: "accept", cardId: "nope" }), pending({ type: "gate", cardId: "nope", accept: true }, 2)]);
    expect(next.feed.map((c) => c.state)).toEqual(server.feed.map((c) => c.state));
  });
});

describe("map", () => {
  it("frames the destination: the home airport and the long-haul arc are left out", () => {
    const view = buildFixture("full");
    const b = boundsOf(focusPoints(view.map));
    expect(b.minLng).toBeGreaterThan(100); // nothing near JFK
    expect(b.maxLat).toBeLessThan(17);
    expect(focusPoints(view.map).some((p) => Math.abs(p.lat - 16.0439) < 1e-6)).toBe(true); // the arrival airport stays in frame
  });
  it("never places two labels on top of each other", () => {
    const pins = [
      { pin: { kind: "pin" as const, id: "a", role: "base" as const, label: "Da Nang", lat: 0, lng: 0, dayIndex: null, optionId: null }, x: 100, y: 100 },
      { pin: { kind: "pin" as const, id: "b", role: "stay" as const, label: "My Khe Beachfront", lat: 0, lng: 0, dayIndex: null, optionId: null }, x: 118, y: 96 },
      { pin: { kind: "pin" as const, id: "c", role: "airport" as const, label: "DAD", lat: 0, lng: 0, dayIndex: null, optionId: null }, x: 96, y: 112 },
    ];
    const sides = layoutLabels(pins, { w: 400, h: 300 });
    expect(sides.b).toBe("right"); // the stay goes first
    expect(new Set([sides.a, sides.b, sides.c]).size).toBeGreaterThan(1);
  });
});

describe("dossier", () => {
  it("reads bare option data and whole options alike", () => {
    const d = buildDossierFixture();
    const model = readDossier(d);
    expect(model.route?.name).toBe("Central");
    expect(model.flights?.outbound.to).toBe("DAD");
    expect(model.stays.map((s) => s.baseId)).toEqual(["hoi-an", "da-nang"]);
    expect(model.days).toHaveLength(5);
    expect(model.dining).toHaveLength(6);

    const wrapped = readDossier({ ...d, route: { id: "r", data: d.route }, days: [{ kind: "days", days: d.days }], dining: [{ kind: "dining", picks: d.dining }], logistics: [{ kind: "logistics", items: d.logistics }], stays: d.stays.map((s) => ({ id: "s", data: s })) });
    expect(wrapped.route?.name).toBe("Central");
    expect(wrapped.days).toHaveLength(5);
    expect(wrapped.dining).toHaveLength(6);
    expect(wrapped.logistics).toHaveLength(4);
    expect(wrapped.stays).toHaveLength(2);
  });
  it("survives a dossier with nothing in it", () => {
    const d = buildDossierFixture();
    const empty = readDossier({ ...d, route: null, flights: null, stays: [], days: [], dining: [{ nonsense: true }], logistics: [] });
    expect(empty).toMatchObject({ route: null, flights: null, stays: [], days: [], dining: [], logistics: [] });
    expect(dossierMap(empty)).toEqual([]);
  });
  it("draws a path per day and a pin per stop", () => {
    const features = dossierMap(readDossier(buildDossierFixture()));
    expect(features.filter((f) => f.kind === "path")).toHaveLength(5);
    expect(pinsOf(features).filter((p) => p.role === "stay")).toHaveLength(2);
  });
});

describe("trip details: brief edits", () => {
  const brief = Brief.parse({
    destination: { query: "Vietnam", country: "VN", packId: "vn" }, origin: { city: "New York", airport: "JFK" },
    dates: { start: "2027-02-22", end: "2027-02-26", hint: null }, nights: 4, budget: { level: "mid", cap: 2000, currency: "USD" }, pace: "relaxed",
  });
  const draft = () => draftFromBrief(brief);

  it("sends nothing when nothing changed", () => {
    expect(briefChange(brief, draft())).toEqual({ patch: {}, summary: [], assumptions: [], problems: [] });
  });
  it("a new airport carries its own city, so the old city is never left attached", () => {
    expect(briefChange(brief, { ...draft(), originAirport: "bos" }).patch).toEqual({ origin: { airport: "BOS", city: "Boston" } });
    // an airport we do not know: the city is cleared for the engine to fill in
    expect(briefChange(brief, { ...draft(), originAirport: "XQZ" }).patch).toEqual({ origin: { airport: "XQZ", city: null } });
  });
  it("a new city alone clears the airport for the engine to resolve", () => {
    expect(briefChange(brief, { ...draft(), originCity: "Pune" }).patch).toEqual({ origin: { airport: null, city: "Pune" } });
    expect(briefChange(brief, { ...draft(), originCity: "Pune", originAirport: "PNQ" }).patch).toEqual({ origin: { airport: "PNQ", city: "Pune" } });
  });
  it("dates and nights tell one story", () => {
    const longer = withNights(draft(), 6);
    expect(longer.end).toBe("2027-02-28");
    const c = briefChange(brief, longer);
    expect(c.patch).toEqual({ dates: { start: "2027-02-22", end: "2027-02-28", hint: null } });
    expect(c.summary).toEqual(["Feb 22–28", "6 nights"]);
    expect(withRange(draft(), "2027-03-01", "2027-03-04").nights).toBe(3);
    // no dates yet: the night count is the change
    const undated = Brief.parse({ ...brief, dates: { start: null, end: null, hint: "February" } });
    expect(briefChange(undated, withNights(draftFromBrief(undated), 7)).patch).toEqual({ nights: 7 });
  });
  it("travelers, budget and pace patch only the keys that moved", () => {
    const c = briefChange(brief, { ...draft(), adults: 2, children: 1, cap: "3,500", pace: "packed" });
    expect(c.patch).toEqual({ travelers: { adults: 2, children: 1 }, budget: { cap: 3500 }, pace: "packed" });
    expect(c.assumptions.map((a) => a.field)).toEqual(["travelers", "budget", "pace"]);
    expect(briefChange(brief, { ...draft(), cap: "" }).patch).toEqual({ budget: { cap: null } });
    expect(briefChange(brief, { ...draft(), level: "high" }).patch).toEqual({ budget: { level: "high" } });
  });
  it("refuses what cannot be a brief", () => {
    expect(briefChange(brief, { ...draft(), originAirport: "JF" }).problems).toHaveLength(1);
    expect(briefChange(brief, { ...draft(), destination: " " }).problems).toHaveLength(1);
    expect(briefChange(brief, { ...draft(), cap: "lots" }).problems).toHaveLength(1);
    expect(parseCap("$2,000")).toBe(2000);
  });
  it("previews an edit on the brief the way the engine will merge it", () => {
    const next = previewBrief(brief, { origin: { airport: "BOS", city: "Boston" }, nights: 6, budget: { cap: null } });
    expect(next.origin).toEqual({ airport: "BOS", city: "Boston" });
    expect(next.dates.end).toBe("2027-02-28");
    expect(next.budget).toEqual({ level: "mid", cap: null, currency: "USD" });
    expect(brief.nights).toBe(4); // input untouched
  });
  it("reads a typed origin as a code or a city", () => {
    expect(originPatch("bos")).toEqual({ airport: "BOS", city: "Boston", label: "From BOS" });
    expect(originPatch("Chicago")).toMatchObject({ airport: "ORD", city: "Chicago" });
    expect(originPatch("Pune")).toEqual({ airport: null, city: "Pune", label: "From Pune" });
    expect(originPatch("  ")).toBeNull();
    expect(searchAirports("san").map((a) => a.code).slice(0, 2)).toEqual(expect.arrayContaining(["SFO"]));
    expect(airportSuggestions({ airport: "JFK", city: "New York" }).map((a) => a.code).slice(0, 3)).toEqual(["JFK", "EWR", "LGA"]);
  });
  it("an optimistic brief edit shows on the trip and on every matching assumption chip", () => {
    const view = buildFixture("early");
    const p: PendingAction = { id: 1, action: { type: "edit_brief", patch: { travelers: { adults: 2, children: 0 }, origin: { airport: "BOS", city: "Boston" } }, confirmed: false }, at: "2026-11-20T14:10:00.000Z", meta: { assumptions: [{ field: "travelers", label: "Two of us" }, { field: "origin", label: "From BOS" }] } };
    const next = applyOptimistic(view, [p]);
    expect(next.trip.brief.travelers.adults).toBe(2);
    expect(next.trip.brief.origin?.airport).toBe("BOS");
    const ask = next.feed.find((c) => c.payload.type === "ask");
    expect(ask?.payload.type === "ask" && ask.payload.assumptions.map((a) => a.label)).toEqual(expect.arrayContaining(["Two of us", "From BOS"]));
    expect(view.trip.brief.travelers.adults).toBe(1);
  });
});

describe("flight titles", () => {
  const leg = { from: "JFK", to: "DAD", stops: 1, via: ["ICN"], departLocal: null, arriveLocal: null, durationHours: 21.5, airline: "Korean Air" };
  const flight = (summary: string, over: Partial<typeof leg> = {}) => ({ kind: "flights" as const, summary, outbound: { ...leg, ...over }, inbound: { ...leg, from: "DAD", to: "JFK", ...over }, price: { amount: 1150, currency: "USD", basis: "total" as const, freshness: "estimate" as const, checkedAt: "2026-11-21T06:10:22.818Z" }, baggageNote: null });
  const long = "1 stop via ICN · about 21.5 h each way · lowest-fare route found. Korean Air lists February 2027 round trips from about $996, so $1,150 is a mid-range estimate. Times vary.";

  it("keeps a short summary as the title", () => {
    expect(flightHeadline(flight("1 stop via ICN"))).toBe("1 stop via ICN");
    expect(flightNote(flight("1 stop via ICN"))).toBeNull();
  });
  it("rebuilds the title from the legs when research returns a paragraph, and keeps the rest as a note", () => {
    const f = flight(long);
    expect(flightHeadline(f)).toBe("1 stop via ICN");
    expect(flightNote(f)).toBe("About 21.5 h each way · lowest-fare route found. Korean Air lists February 2027 round trips from about $996, so $1,150 is a mid-range estimate. Times vary.");
    expect(flightHeadline(flight(long, { stops: 0, via: [] }))).toBe("Nonstop");
    expect(flightHeadline(flight(long, { stops: 2, via: ["DOH", "BKK"] }))).toBe("2 stops via DOH, BKK");
    // the option's own short label beats a guess from the legs (which research sometimes leaves at "0 stops")
    expect(flightHeadline(flight(long, { stops: 0, via: [] }), "Cheapest: 1+ stop, mixed airlines")).toBe("Cheapest: 1+ stop, mixed airlines");
    expect(flightHeadline(flight(long), long)).toBe("1 stop via ICN");
    expect(flightHeadline(flight("1 stop via ICN"), "1 stop via Seoul")).toBe("1 stop via ICN");
    expect(optionSummary({ id: "f", slotId: "flights", role: "best_fit", title: long, because: null, data: f, scores: null, sources: [{ url: "https://example.com", title: "e", retrievedAt: "2026-11-21T06:10:22.818Z" }], status: "proposed", rejection: null })).toBe("JFK ⇄ DAD · 1 stop via ICN");
  });
});
