import { TripView, type Action, type Booking } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { buildDossierFixture, buildSharedDossierFixture } from "../src/fixtures/dossier";
import { buildFixture, withScenario } from "../src/fixtures/vietnam";
import { activeCardId, isAnswered, isPassive, unplacedBookingNotices } from "../src/lib/cards";
import { bookingFacts, bookingRows } from "../src/lib/dossier";
import { bookingLine, isLockedStatus, statusLabel, tripStatus } from "../src/lib/format";
import { researchKind } from "../src/lib/limits";
import { applyOptimistic, type PendingAction } from "../src/lib/optimistic";

const pending = (action: Action, id = 1): PendingAction => ({ id, action, at: "2026-11-21T10:00:00.000Z" });
const STATUSES = ["draft", "planning", "ready", "booked", "traveling", "completed", "archived"] as const;

describe("trip status", () => {
  it("has one word and one tone for every status", () => {
    expect(STATUSES.map((s) => tripStatus(s).label)).toEqual(["Draft", "Planning", "Ready", "Booked", "Traveling", "Completed", "Archived"]);
    expect(STATUSES.map((s) => tripStatus(s).tone)).toEqual(["neutral", "accent", "ok", "ok", "info", "neutral", "neutral"]);
  });
  it("treats everything from the lock onwards as locked, and nothing else", () => {
    expect(STATUSES.filter(isLockedStatus)).toEqual(["ready", "booked", "traveling", "completed"]);
  });
  it("adds the version to a locked plan only", () => {
    expect(statusLabel("ready", 1)).toBe("Ready · v1");
    expect(statusLabel("booked", 2)).toBe("Booked · v2");
    expect(statusLabel("completed", 1)).toBe("Completed · v1");
    expect(statusLabel("ready", 0)).toBe("Ready");
    expect(statusLabel("planning", 3)).toBe("Planning");
    expect(statusLabel("archived", 2)).toBe("Archived");
    expect(statusLabel("traveling")).toBe("Traveling");
  });
  it("says how much is booked, or nothing when there is nothing to book", () => {
    expect(bookingLine({ booked: 2, total: 3 })).toBe("2 of 3 booked");
    expect(bookingLine({ booked: 5, total: 3 })).toBe("3 of 3 booked");
    expect(bookingLine({ booked: 0, total: 0 })).toBeNull();
    expect(bookingLine(undefined)).toBeNull();
  });
});

describe("after-the-plan actions and the spend guard", () => {
  it("reading a confirmation and the debrief may start an agent; marking, removing, archiving and signals never do", () => {
    const progress: Action[] = [
      { type: "booking_submit", text: "Booking reference: ZX8K2P" }, { type: "booking_resolve", bookingId: "b", choice: "update_plan" },
      { type: "debrief_answer", cardId: "c", bestId: null, issues: [], pace: "right" }, { type: "vibe_pick", cardId: "c", picks: ["a"] },
    ];
    const none: Action[] = [
      { type: "booking_mark", slotId: "flights" }, { type: "booking_remove", bookingId: "b" }, { type: "archive", archived: true },
      { type: "debrief_start" }, { type: "hesitate", cardId: "c" },
    ];
    expect(progress.map(researchKind)).toEqual(["progress", "progress", "progress", "progress"]);
    expect(none.map(researchKind)).toEqual(["none", "none", "none", "none", "none"]);
  });
});

describe("fixtures for the new screens", () => {
  it("every scenario is a valid trip view", () => {
    for (const [state, scenario] of [["done", "after"], ["done", "mismatch"], ["full", "vibe"], ["early", "intake"], ["early", "reply"], ["full", "changes"]] as const) {
      expect(TripView.safeParse(withScenario(buildFixture(state), scenario)).success, scenario).toBe(true);
    }
  });
  it("after: a finished trip with the debrief and a memory prompt waiting", () => {
    const v = withScenario(buildFixture("done"), "after");
    expect(v.trip.status).toBe("completed");
    expect(v.bookingProgress).toEqual({ booked: 2, total: 3 });
    expect(v.feed.slice(-3).map((c) => c.payload.type)).toEqual(["notice", "debrief", "memory_prompt"]);
    expect(activeCardId(v.feed)).toBe("c-memory-pace");
  });
  it("vibe: the board replaces both duels and is an open, answerable card", () => {
    const v = withScenario(buildFixture("full"), "vibe");
    expect(v.feed.some((c) => c.payload.type === "duel")).toBe(false);
    const board = v.feed.find((c) => c.id === "c-vibe");
    expect(board && !isPassive(board.payload) && !isAnswered(board)).toBe(true);
  });
  it("intake: the traveler's sentence and a working intake, nothing else", () => {
    const first = withScenario(buildFixture("early"), "intake");
    expect(first.feed.map((c) => c.payload.type)).toEqual(["user_message"]);
    expect(first.crew.find((c) => c.id === "intake")).toMatchObject({ state: "working", note: null });
    expect(activeCardId(first.feed)).toBeNull();
    const reply = withScenario(buildFixture("early"), "reply");
    expect(reply.feed.map((c) => c.payload.type)).toEqual(["user_message", "message"]);
    expect(reply.crew.find((c) => c.id === "intake")?.state).toBe("working");
  });
  it("the shared dossier carries no code, name, price or file", () => {
    const owner = buildDossierFixture();
    expect(owner.bookings?.map((b) => b.status)).toEqual(["attached", "needs_review"]);
    const shared = buildSharedDossierFixture();
    expect(shared.bookings?.map((b) => b.slotId)).toEqual(["flights"]);
    const text = JSON.stringify(shared.bookings);
    for (const secret of ["ZX8K2P", "Alex Morgan", "1120", "korean-air-e-ticket.pdf", "HX-20417"]) expect(text).not.toContain(secret);
    expect(shared.bookables).toBeUndefined();
    expect(shared.updates).toBeUndefined();
  });
});

describe("cards: vibe board and debrief", () => {
  const vibe = withScenario(buildFixture("full"), "vibe");
  const after = withScenario(buildFixture("done"), "after");
  it("answering the vibe board keeps only tiles that exist, without duplicates", () => {
    const next = applyOptimistic(vibe, [pending({ type: "vibe_pick", cardId: "c-vibe", picks: ["v-lanterns", "v-lanterns", "nope", "v-hike"] })]);
    const card = next.feed.find((c) => c.id === "c-vibe");
    expect(card?.state).toBe("answered");
    expect(card?.payload.type === "vibe_board" ? card.payload.picked : null).toEqual(["v-lanterns", "v-hike"]);
    expect(card && isAnswered(card)).toBe(true);
    // the input view is untouched
    expect(vibe.feed.find((c) => c.id === "c-vibe")?.state).toBe("shown");
  });
  it("skipping the vibe board is an answer too", () => {
    const next = applyOptimistic(vibe, [pending({ type: "vibe_pick", cardId: "c-vibe", picks: [] })]);
    const card = next.feed.find((c) => c.id === "c-vibe");
    expect(card?.payload.type === "vibe_board" ? card.payload.picked : null).toEqual([]);
    expect(card && isAnswered(card)).toBe(true);
  });
  it("answering the debrief folds it and marks the debrief done", () => {
    const next = applyOptimistic(after, [pending({ type: "debrief_answer", cardId: "c-debrief", bestId: "d2-4", issues: ["rushed", "made-up"], note: "  the transfer was long  ", pace: "too_packed" })]);
    const card = next.feed.find((c) => c.id === "c-debrief");
    expect(card?.state).toBe("answered");
    expect(card?.payload).toMatchObject({ type: "debrief", answered: true, bestId: "d2-4", issues: ["rushed"], note: "the transfer was long", pace: "too_packed" });
    expect(next.debrief?.done).toBe(true);
    expect(after.debrief?.done).toBe(false);
  });
  it("an unknown best part is dropped rather than shown", () => {
    const next = applyOptimistic(after, [pending({ type: "debrief_answer", cardId: "c-debrief", bestId: "not-on-this-trip", issues: [], pace: "right" })]);
    expect(next.feed.find((c) => c.id === "c-debrief")?.payload).toMatchObject({ bestId: null, pace: "right" });
  });
});

describe("bookings", () => {
  const done = buildFixture("done");
  it("mark as booked shows on the row and in the progress at once", () => {
    expect(done.bookingProgress).toEqual({ booked: 0, total: 3 });
    const next = applyOptimistic(done, [pending({ type: "booking_mark", slotId: "stay:da-nang", code: " MK-1 ", provider: "Hotel website" })]);
    expect(next.bookables?.find((b) => b.slotId === "stay:da-nang")?.booked).toBe(true);
    expect(next.bookingProgress).toEqual({ booked: 1, total: 3 });
    expect(next.bookings?.at(-1)).toMatchObject({ slotId: "stay:da-nang", source: "manual", status: "attached", booking: { kind: "stay", confirmationCode: "MK-1", provider: "Hotel website" } });
    // marking the same item twice does not count twice
    const twice = applyOptimistic(done, [pending({ type: "booking_mark", slotId: "stay:da-nang" }, 1), pending({ type: "booking_mark", slotId: "stay:da-nang" }, 2)]);
    expect(twice.bookingProgress).toEqual({ booked: 1, total: 3 });
    expect(twice.bookings).toHaveLength(1);
  });
  it("an optional activity is marked without moving the progress; an unknown item changes nothing", () => {
    const act = applyOptimistic(done, [pending({ type: "booking_mark", slotId: "days", itemId: "cooking-class" })]);
    expect(act.bookables?.find((b) => b.itemId === "cooking-class")?.booked).toBe(true);
    expect(act.bookingProgress).toEqual({ booked: 0, total: 3 });
    const none = applyOptimistic(done, [pending({ type: "booking_mark", slotId: "stay:nowhere" })]);
    expect(none.bookings).toEqual([]);
  });
  it("removing a booking frees the row again", () => {
    const after = withScenario(done, "after");
    const next = applyOptimistic(after, [pending({ type: "booking_remove", bookingId: "bk-da-nang" })]);
    expect(next.bookables?.find((b) => b.slotId === "stay:da-nang")?.booked).toBe(false);
    expect(next.bookingProgress).toEqual({ booked: 1, total: 3 });
    expect(next.bookings?.map((b) => b.id)).toEqual(["bk-flights"]);
  });
  it("lists required items first, activities apart, and pairs each with its records", () => {
    const d = buildDossierFixture();
    const rows = bookingRows(d.bookables ?? [], d.bookings ?? []);
    expect(rows.required.map((r) => r.bookable.slotId)).toEqual(["flights", "stay:hoi-an", "stay:da-nang"]);
    expect(rows.optional.map((r) => r.bookable.itemId)).toEqual(["cooking-class"]);
    expect(rows.required[0]?.attached?.id).toBe("bk-flights");
    expect(rows.required[1]).toMatchObject({ attached: null, review: [{ id: "bk-hoi-an" }] });
    expect(rows.required[2]).toMatchObject({ attached: null, review: [] });
    expect(rows.orphans).toEqual([]);
    // a record for something that left the plan is still shown
    const orphan = bookingRows((d.bookables ?? []).filter((b) => b.slotId !== "flights"), d.bookings ?? []);
    expect(orphan.orphans.map((r) => r.id)).toEqual(["bk-flights"]);
  });
  it("turns a booking into readable lines, leaving out what the confirmation did not say", () => {
    const flight = buildDossierFixture().bookings?.[0]?.booking as Booking;
    expect(bookingFacts(flight)).toEqual([
      { label: "Provider", value: "Korean Air" }, { label: "Confirmation", value: "ZX8K2P" }, { label: "Dates", value: "Feb 21–26 · 01:05" },
      { label: "Flights", value: "JFK → DAD · KE82, KE461" }, { label: "Paid", value: "$1,120" },
      { label: "Cancellation", value: "Changes permitted for a fee; non-refundable after departure." }, { label: "Traveler", value: "Alex Morgan" },
    ]);
    const stay = buildDossierFixture().bookings?.[1]?.booking as Booking;
    expect(bookingFacts(stay).map((f) => f.label)).toEqual(["Provider", "Confirmation", "Check-in and check-out", "Property", "Address", "Paid", "Cancellation", "Traveler"]);
    expect(bookingFacts({ ...stay, pricePaid: 234.5, currency: "USD" }).find((f) => f.label === "Paid")?.value).toBe("$234.50");
    expect(bookingFacts({ ...stay, pricePaid: 99, currency: null }).find((f) => f.label === "Paid")?.value).toBe("99");
    const bare: Booking = { ...flight, provider: null, confirmationCode: "ABC123", travelerNames: [], startDate: null, endDate: null, startTime: null, flightNumbers: [], fromAirport: null, toAirport: null, pricePaid: null, currency: null, cancellation: null };
    expect(bookingFacts(bare)).toEqual([{ label: "Confirmation", value: "ABC123" }]);
  });
  it("finds the engine's 'could not place it' answers in the feed", () => {
    const v = buildFixture("done");
    expect(unplacedBookingNotices(v.feed)).toEqual([]);
    const like = v.feed[0]!;
    const feed = [...v.feed, { ...like, id: "n1", payload: { type: "notice" as const, severity: "warning" as const, title: "I couldn't place that confirmation", detail: "I could not read a booking in it.", choices: [], choice: null, sources: [] } }];
    expect(unplacedBookingNotices(feed)).toEqual([{ id: "n1", title: "I couldn't place that confirmation", detail: "I could not read a booking in it." }]);
  });
});
