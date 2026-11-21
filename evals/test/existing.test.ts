import { describe, expect, it } from "vitest";
import type { TripView } from "@trip/protocol";
import { describeAction, personaAsPlayed, timelineOf } from "../src/existing";
import { personaById } from "../src/personas";
import type { SeenCard } from "../src/traveler";

/** Reading back a trip that was planned through the UI: the pieces that do not need a database. */

const persona = personaById("chicago")!;
const card = (type: string, slotId: string | null, shownMs: number): SeenCard => ({ id: `${type}-${shownMs}`, type, slotId, shownMs, firstSeenMs: shownMs, summary: "" });

describe("personaAsPlayed", () => {
  it("keeps the script when the traveler typed and answered what the persona would", () => {
    const { persona: played, notes } = personaAsPlayed(persona, persona.prompt, { dates: persona.answers.dates });
    expect(notes).toEqual([]);
    expect(played.truth.start).toBe(persona.truth.start);
    expect(played.truth.nights).toEqual(persona.truth.nights);
  });

  it("holds the brief to the dates really answered, and says so", () => {
    const { persona: played, notes } = personaAsPlayed(persona, persona.prompt, { dates: "2027-03-19..2027-03-22" });
    expect(played.truth.start).toBe("2027-03-19");
    expect(played.truth.end).toBe("2027-03-22");
    expect(played.truth.nights).toEqual([3, 3]);
    expect(played.answers.dates).toBe("2027-03-19..2027-03-22");
    expect(notes.join(" ")).toContain("2027-03-19..2027-03-22");
    // The persona it was made from is left alone.
    expect(persona.truth.start).toBe("2027-03-12");
  });

  it("uses the request that was really typed and notes that it differs", () => {
    const { persona: played, notes } = personaAsPlayed(persona, "Chicago for a long weekend from New York", {});
    expect(played.prompt).toBe("Chicago for a long weekend from New York");
    expect(notes).toHaveLength(1);
  });
});

describe("timelineOf", () => {
  it("takes the first time each kind of card reached the traveler, whatever order the feed is in", () => {
    const t = timelineOf([
      card("options", "stay:loop", 64_000), card("options", "route", 21_000), card("message", null, 1_300), card("ask", "brief", 1_400),
      card("options", "route", 40_000), card("options", "flights", 36_000), card("day_plan", "days", 100_000), card("dining", "dining", 115_000),
      card("checklist", "logistics", 118_000), card("review", "review", 128_000),
    ], 132_000);
    expect(t).toMatchObject({ firstReplyMs: 1_300, askMs: 1_400, routeMs: 21_000, flightsMs: 36_000, stayMs: { "stay:loop": 64_000 }, daysMs: 100_000, diningMs: 115_000, checklistMs: 118_000, reviewMs: 128_000, lockMs: 132_000 });
  });

  it("has no lock time for a trip that was never locked", () => {
    expect(timelineOf([card("message", null, 900)], null).lockMs).toBeNull();
  });
});

describe("describeAction", () => {
  const view = {
    feed: [{ id: "n1", payload: { type: "notice", title: "Heads up" } }, { id: "d1", payload: { type: "day_plan" } }],
    options: { o1: { title: "Loop Hotel", role: "best_fit" } },
  } as unknown as TripView;

  it("words each action the way the trial runs do", () => {
    expect(describeAction("action.answer", { answers: { dates: "2027-03-12..2027-03-14" } }, view)).toEqual({ kind: "answer", detail: "dates=2027-03-12..2027-03-14" });
    expect(describeAction("action.choose", { slotId: "stay:loop", optionId: "o1" }, view)).toEqual({ kind: "choose", detail: 'stay:loop: "Loop Hotel" (best_fit)' });
    expect(describeAction("action.refine", { slotId: "days", text: "Remove the boat tour" }, view)).toEqual({ kind: "refine", detail: 'days: "Remove the boat tour"' });
    expect(describeAction("action.notice_choice", { cardId: "n1", choice: "keep" }, view)).toEqual({ kind: "notice_choice", detail: '"Heads up" -> keep' });
    expect(describeAction("action.accept", { cardId: "d1" }, view)).toEqual({ kind: "accept", detail: "day plan" });
  });

  it("reports a refused action as refused, which the judge is shown", () => {
    expect(describeAction("action.rejected", { action: { type: "lock" }, error: "not_ready" }, view)).toEqual({ kind: "refused", detail: "lock: not_ready" });
  });
});
