import { describe, expect, it } from "vitest";
import { engine } from "../src/index";
import { USER, act, db, lastOf, newTrip, openPrimary, primary, runTasks, slotOf, view } from "./helpers";

const T = 120_000;

/** The fixture journey up to the first day plan on screen (every options card taken at its pick, every notice kept). */
async function toDayPlan(tripId: string): Promise<void> {
  await runTasks(tripId);
  let v = await view(tripId);
  await act(tripId, { type: "answer", cardId: primary(v, "ask").id, answers: { dates: "2027-02-22..2027-02-26", budget: "skip" } });
  for (let k = 0; k < 12; k++) {
    await runTasks(tripId);
    v = await view(tripId);
    for (const c of v.feed) if (c.payload.type === "notice" && c.state === "shown" && c.payload.choices.length > 0 && c.payload.choice == null) await act(tripId, { type: "notice_choice", cardId: c.id, choice: "keep" });
    v = await view(tripId);
    const open = openPrimary(v)[0];
    if (!open) continue;
    if (open.payload.type === "day_plan") return;
    if (open.payload.type === "options") await act(tripId, { type: "choose", slotId: open.payload.slotId, optionId: open.payload.pickId });
  }
  throw new Error("the day plan never came up");
}

describe("a change the plan could not take", () => {
  it("is put to the traveler with the plan, blocks the lock until they have answered it, and never after", async () => {
    const tripId = await newTrip();
    await toDayPlan(tripId);
    let v = await view(tripId);
    const before = primary(v, "day_plan").payload.days;
    const cruise = before.flatMap((d) => d.items).find((i) => i.activityId === "river-cruise");
    expect(cruise).toBeDefined();
    const last = before.length;
    // An evening cruise cannot be on the day of the flight home: the move is not made, and nothing else changes.
    await act(tripId, { type: "refine", slotId: "days", text: `Move Han River night cruise to day ${last}` });
    await runTasks(tripId);
    v = await view(tripId);
    expect(v.unmet).toHaveLength(1);
    expect(v.unmet?.[0]).toMatchObject({ asked: `Move Han River night cruise to day ${last}`, acknowledged: false });
    expect(v.unmet?.[0]?.reason).toMatch(/Han River night cruise could not go on day \d: day \d is the day you leave/);
    const card = primary(v, "day_plan");
    expect(card.payload.unmet).toHaveLength(1);
    expect(slotOf(v, "days").status).toBe("options_ready"); // never "updated" behind the traveler's back
    const said = v.feed.filter((c) => c.payload.type === "message").map((c) => (c.payload.type === "message" ? c.payload.text : "")).join("\n");
    expect(said).toMatch(/I could not make every change you asked for/);
    expect(said).not.toMatch(/Your days are updated/);
    const where = card.payload.days.find((d) => d.items.some((i) => i.activityId === "river-cruise"));
    expect(where?.index).toBe(before.find((d) => d.items.some((i) => i.activityId === "river-cruise"))?.index);
    const note = v.feed.find((c) => c.payload.type === "notice" && /asked for was not made/.test(c.payload.title));
    expect(note?.state).toBe("shown");

    // The traveler goes on without answering: every card can be accepted, but the plan will not lock.
    await act(tripId, { type: "accept", cardId: card.id });
    for (let k = 0; k < 6; k++) {
      await runTasks(tripId);
      v = await view(tripId);
      const open = openPrimary(v)[0];
      if (!open || open.payload.type === "review") break;
      if (open.payload.type === "dining" || open.payload.type === "checklist" || open.payload.type === "day_plan") await act(tripId, { type: "accept", cardId: open.id });
    }
    await runTasks(tripId);
    v = await view(tripId);
    const review = lastOf(v, "review");
    expect(review?.payload.canLock).toBe(false);
    const fault = review?.payload.findings.find((f) => f.id.startsWith("code:unmet:"));
    expect(fault).toMatchObject({ severity: "blocker", slotId: "days", title: "A change you asked for was not made" });
    const refused = await engine.dispatch(db, { tripId, userId: USER, action: { type: "lock" } });
    expect(refused.ok).toBe(false);

    // "Keep the plan as it is": acknowledged, the review is true again at once, and the trip locks.
    await act(tripId, { type: "notice_choice", cardId: note?.id ?? "", choice: "keep" });
    v = await view(tripId);
    expect(v.unmet ?? []).toHaveLength(0);
    const again = lastOf(v, "review");
    expect(again?.payload.findings.some((f) => f.id.startsWith("code:unmet:"))).toBe(false);
    expect(again?.payload.canLock).toBe(true);
    await act(tripId, { type: "lock" });
    expect((await view(tripId)).trip.status).toBe("ready");
  }, T);

  it("takes the alternative when the first choice cannot be made, and then there is nothing to acknowledge", async () => {
    const tripId = await newTrip();
    await toDayPlan(tripId);
    let v = await view(tripId);
    const last = primary(v, "day_plan").payload.days.length;
    await act(tripId, { type: "refine", slotId: "days", text: `Move Han River night cruise to day ${last}, or remove it` });
    await runTasks(tripId);
    v = await view(tripId);
    expect(v.unmet ?? []).toHaveLength(0);
    const card = primary(v, "day_plan");
    expect(card.payload.days.flatMap((d) => d.items).some((i) => i.activityId === "river-cruise")).toBe(false);
  }, T);
});
