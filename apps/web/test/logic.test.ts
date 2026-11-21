import type { Action } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { buildDossierFixture } from "../src/fixtures/dossier";
import { buildFixture } from "../src/fixtures/vietnam";
import { activeCardId, isAnswered, isPassive } from "../src/lib/cards";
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
