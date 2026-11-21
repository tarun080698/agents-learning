import { describe, expect, it } from "vitest";
import type { AgentInput } from "@trip/protocol";
import { engine, workerApi } from "../src/index";
import { intake } from "./fixtures";
import {
  USER, acceptReshaped, act, completeOne, db, events, hasMemory, lastOf, newTrip, openPrimary, optionByTitle, primary, runTasks, slotOf, statuses, tasks, toDates, toStaysDecided, types, view,
} from "./helpers";

const T = 60_000;

describe("speculation", () => {
  it("researches the recommended shape before the route is chosen, and cancels that work when another shape wins", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await runTasks(tripId, { only: ["strategist"] });

    // Work for the recommended (central) shape exists while the route card is still open.
    let v = await view(tripId);
    const routeCard = primary(v, "options");
    expect(slotOf(v, "route").status).toBe("options_ready");
    const spec = await tasks(tripId, "pending");
    expect(spec.map((t) => `${t.agent}:${t.slotId ?? "-"}`)).toEqual([
      "discovery_scout:-", "experience_curator:days", "flight_scout:flights", "logistics_officer:logistics", "stay_scout:stay:da-nang", "stay_scout:stay:hoi-an",
    ]);
    expect((spec.find((t) => t.agent === "flight_scout")?.input as AgentInput<"flight_scout">).route.entryAirport).toBe("DAD");
    const runs = await db`select trigger from runs where trip_id = ${tripId} order by trigger`;
    expect(runs.map((r) => r.trigger)).toEqual(["speculative", "user_action"]);
    expect(slotOf(v, "stay:hoi-an").speculative).toBe(true);

    // Stays finish early; their cards are held back until the route is decided.
    await runTasks(tripId, { only: ["stay_scout"] });
    v = await view(tripId);
    expect(primary(v, "options").id).toBe(routeCard.id);
    expect(Number((await db`select count(*)::int as n from options where trip_id = ${tripId} and slot_id like 'stay:%'`)[0]?.n)).toBe(7);

    // The traveler picks shape C.
    const south = optionByTitle(v, routeCard.payload.optionIds, "South");
    await act(tripId, { type: "choose", slotId: "route", optionId: south.id });
    v = await view(tripId);
    const after = await tasks(tripId);
    const cancelled = after.filter((t) => t.status === "cancelled");
    expect(cancelled.map((t) => t.agent)).toEqual(["discovery_scout", "experience_curator", "flight_scout", "logistics_officer"]);
    expect(cancelled.map((t) => t.id).sort()).toEqual(spec.filter((t) => t.agent !== "stay_scout").map((t) => t.id).sort());
    expect(v.slots.map((s) => s.slotId)).toEqual(["brief", "route", "flights", "stay:saigon", "stay:can-tho", "days", "dining", "logistics", "review"]);
    expect(Number((await db`select count(*)::int as n from options where trip_id = ${tripId} and slot_id in ('stay:hoi-an', 'stay:da-nang')`)[0]?.n)).toBe(0);
    const fresh = after.filter((t) => t.status === "pending");
    expect(fresh.map((t) => `${t.agent}:${t.slotId ?? "-"}`)).toEqual([
      "discovery_scout:-", "experience_curator:days", "flight_scout:flights", "logistics_officer:logistics", "stay_scout:stay:can-tho", "stay_scout:stay:saigon",
    ]);
    expect(fresh.every((t) => !spec.some((old) => old.key === t.key))).toBe(true);
    expect((fresh.find((t) => t.agent === "flight_scout")?.input as AgentInput<"flight_scout">).route.entryAirport).toBe("SGN");
    expect(v.slots.filter((s) => s.kind === "stay").every((s) => !s.speculative)).toBe(true);

    // A result that arrives for cancelled work is discarded.
    const stale = cancelled.find((t) => t.agent === "flight_scout")!;
    expect(await workerApi.claimTask(db, stale.id)).toBeNull();
    const seqBefore = (await view(tripId)).trip.lastSeq;
    await workerApi.completeTask(db, { taskId: stale.id, output: { candidates: [] } });
    expect((await view(tripId)).trip.lastSeq).toBe(seqBefore);

    await runTasks(tripId);
    v = await view(tripId);
    expect(primary(v, "options").payload.title).toBe("Flights · JFK ⇄ SGN");

    // Undo flips back to the recommended shape: finished central research is replayed from the stored outputs
    // (no new agent calls), cancelled central tasks are revived under the same ids.
    await act(tripId, { type: "undo" });
    v = await view(tripId);
    expect(slotOf(v, "route").status).toBe("options_ready");
    expect(primary(v, "options").id).toBe(routeCard.id);
    expect(primary(v, "options").payload.chosenId).toBeNull();
    expect(statuses(v)).toMatchObject({ "stay:hoi-an": "options_ready", "stay:da-nang": "options_ready", flights: "researching" });
    const again = await tasks(tripId);
    expect(again.filter((t) => t.agent === "stay_scout" && t.status === "pending")).toHaveLength(0);
    const revived = again.find((t) => t.id === stale.id);
    expect(revived).toMatchObject({ status: "pending", attempt: 0 });
    expect(new Set(again.map((t) => t.key)).size).toBe(again.length);
  }, T);
});

describe("express lane", () => {
  it("after intake and dates, express reaches the review card with task completions only", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await act(tripId, { type: "express" });
    let v = await view(tripId);
    expect(lastOf(v, "notice")?.payload.choice).toBe("keep"); // the long-haul heads-up takes its default
    expect(lastOf(v, "notice")?.state).toBe("answered");

    await runTasks(tripId);
    v = await view(tripId);
    const review = primary(v, "review");
    expect(review.payload.canLock).toBe(true);
    expect(types(v).filter((t) => t === "duel" || t === "discovery")).toHaveLength(0);
    for (const slotId of ["route", "flights", "stay:hoi-an", "stay:da-nang", "days", "dining", "logistics"]) {
      expect(slotOf(v, slotId), slotId).toMatchObject({ status: "decided", decision: { by: "express" } });
    }
    expect(slotOf(v, "route").decision?.optionId).toBe(Object.values(v.options).find((o) => o.title === "Central")?.id);
    const answered = v.feed.filter((c) => c.payload.type === "options");
    expect(answered).toHaveLength(4);
    expect(answered.every((c) => c.state === "answered" && c.payload.type === "options" && c.payload.delegated && c.payload.chosenId === c.payload.pickId)).toBe(true);
    expect(v.progress).toMatchObject({ required: 8, decided: 7 });
    expect(v.budget.total).toBeGreaterThan(1400);
    expect(review.payload.budget.total).toBe(v.budget.total);
    expect(v.trip.status).toBe("planning");

    // Express ends at the review: the traveler locks, and can still undo the last automatic pick.
    await act(tripId, { type: "lock" });
    v = await view(tripId);
    expect(v.trip).toMatchObject({ status: "ready", version: 1 });
    expect(lastOf(v, "reveal")?.payload.version).toBe(1);
  }, T);
});

describe("staleness", () => {
  it("changing dates after stays are decided goes through a gate, then re-checks quietly and restores unchanged picks", async () => {
    const tripId = await newTrip();
    let v = await toStaysDecided(tripId);
    const dayCard = primary(v, "day_plan");
    const picked = { flights: slotOf(v, "flights").decision?.optionId, hoiAn: slotOf(v, "stay:hoi-an").decision?.optionId, daNang: slotOf(v, "stay:da-nang").decision?.optionId };
    expect(v.options[picked.flights ?? ""]?.title).toBe("1 stop via ICN");

    // Unconfirmed edit: nothing changes, a gate shows the impact, and the open card steps aside.
    const move = { dates: { start: "2027-03-01", end: "2027-03-05" } };
    await act(tripId, { type: "edit_brief", patch: move, confirmed: false });
    v = await view(tripId);
    const gate = primary(v, "gate");
    expect(gate.payload).toMatchObject({ gate: "change_brief", title: "Move the trip to Mar 1–5?", confirmLabel: "Move dates", accepted: null });
    expect(gate.payload.impact?.reopens.sort()).toEqual(["Flights", "Stay · Da Nang", "Stay · Hoi An"]);
    // A new month is a quiet season re-check of the route, not a reopening.
    expect(gate.payload.impact?.rechecks).toContain("Route shape");
    expect(gate.payload.impact?.keeps).toEqual([]);
    expect(gate.payload.pendingAction).toEqual({ type: "edit_brief", patch: move, confirmed: true });
    expect(v.trip.brief.dates.start).toBe("2027-02-22");
    expect(v.feed.some((c) => c.id === dayCard.id)).toBe(false);
    expect(statuses(v)).toMatchObject({ flights: "decided", "stay:hoi-an": "decided", "stay:da-nang": "decided" });

    // Declining leaves everything as it was and brings the day plan back.
    await act(tripId, { type: "gate", cardId: gate.id, accept: false });
    v = await view(tripId);
    expect(v.trip.brief.dates.start).toBe("2027-02-22");
    expect(primary(v, "day_plan").id).toBe(dayCard.id);

    // Ask again and confirm.
    await act(tripId, { type: "edit_brief", patch: move, confirmed: false });
    v = await view(tripId);
    await act(tripId, { type: "gate", cardId: primary(v, "gate").id, accept: true });
    v = await view(tripId);
    expect(v.trip.brief.dates).toMatchObject({ start: "2027-03-01", end: "2027-03-05" });
    expect(v.trip.title).toBe("Central Vietnam · Mar 1–5");
    expect(statuses(v)).toMatchObject({ route: "stale", flights: "stale", "stay:hoi-an": "stale", "stay:da-nang": "stale" });
    expect(slotOf(v, "flights").decision?.optionId).toBe(picked.flights); // the pick stays visible while it is re-checked
    expect(openPrimary(v)).toHaveLength(0);
    const pending = await tasks(tripId, "pending");
    expect(pending.map((t) => t.agent)).toEqual(["discovery_scout", "flight_scout", "logistics_officer", "stay_scout", "stay_scout", "strategist"]);
    expect((pending.find((t) => t.agent === "flight_scout")?.input as AgentInput<"flight_scout">).brief.dates.start).toBe("2027-03-01");

    // Same options come back 5% dearer: within 10%, so the decisions are restored without asking.
    await runTasks(tripId, { fixtures: { priceFactor: 1.05 } });
    v = await view(tripId);
    expect(statuses(v)).toMatchObject({ flights: "decided", "stay:hoi-an": "decided", "stay:da-nang": "decided" });
    expect(slotOf(v, "flights").decision).toMatchObject({ optionId: picked.flights, by: "user" });
    expect(slotOf(v, "stay:hoi-an").decision?.optionId).toBe(picked.hoiAn);
    expect(slotOf(v, "stay:da-nang").decision?.optionId).toBe(picked.daNang);
    expect(v.budget.lines.find((l) => l.slotId === "flights")?.amount).toBe(1176);
    const moved = v.feed.filter((c) => c.payload.type === "notice" && c.payload.title.startsWith("Price moved"));
    expect(moved).toHaveLength(3);
    expect(v.feed.filter((c) => c.payload.type === "options" && c.state === "shown")).toHaveLength(0);
    const ev = await events(tripId);
    expect(ev.filter((e) => e.type === "decision.restored").map((e) => e.payload.slotId).sort()).toEqual(["flights", "route", "stay:da-nang", "stay:hoi-an"]);
    expect(ev.filter((e) => e.type === "slot.stale").map((e) => e.payload.slotId).sort()).toEqual(["flights", "route", "stay:da-nang", "stay:hoi-an"]);
    expect(slotOf(v, "route").status).toBe("decided");
    // The day plan (not decided yet) was recomposed for the new dates.
    const days = primary(v, "day_plan");
    expect(days.payload.days[0]?.date).toBe("2027-03-01");
    expect(days.id).not.toBe(dayCard.id);

    // A second move where prices jump 30%: the picks no longer hold, so those slots reopen with fresh options.
    await act(tripId, { type: "edit_brief", patch: { dates: { start: "2027-03-08", end: "2027-03-12" } }, confirmed: true });
    await runTasks(tripId, { fixtures: { priceFactor: 1.3 } });
    v = await view(tripId);
    expect(statuses(v)).toMatchObject({ flights: "options_ready", "stay:hoi-an": "options_ready", "stay:da-nang": "options_ready" });
    expect(slotOf(v, "flights").decision).toBeNull();
    const reopened = primary(v, "options");
    expect(reopened.payload.slotId).toBe("flights");
    expect(v.feed[v.feed.indexOf(reopened) - 1]?.payload).toMatchObject({ type: "message", text: expect.stringContaining("no longer holds") });
    expect(v.options[reopened.payload.pickId]?.data).toMatchObject({ kind: "flights", price: { amount: 1456 } });
  }, T);
});

describe("undo, reject, refine", () => {
  it("undo reverts the most recent decision and re-opens its card", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await runTasks(tripId);
    let v = await view(tripId);
    const routeCard = primary(v, "options");
    await act(tripId, { type: "choose", slotId: "route", optionId: routeCard.payload.pickId });
    v = await view(tripId);
    const flightsCard = primary(v, "options");
    expect(flightsCard.payload.slotId).toBe("flights");
    await act(tripId, { type: "choose", slotId: "flights", optionId: flightsCard.payload.pickId });

    await act(tripId, { type: "undo" }); // flights
    v = await view(tripId);
    expect(slotOf(v, "flights")).toMatchObject({ status: "options_ready", decision: null });
    expect(primary(v, "options").id).toBe(flightsCard.id);
    expect(primary(v, "options").payload.chosenId).toBeNull();
    expect(v.options[flightsCard.payload.pickId]?.status).toBe("proposed");

    await act(tripId, { type: "undo" }); // route
    v = await view(tripId);
    expect(slotOf(v, "route")).toMatchObject({ status: "options_ready", decision: null });
    expect(primary(v, "options").id).toBe(routeCard.id);
    expect(v.feed.some((c) => c.id === flightsCard.id)).toBe(false); // flights wait for the route again
    expect(slotOf(v, "flights").speculative).toBe(true);

    const nothing = await engine.dispatch(db, { tripId, userId: USER, action: { type: "undo" } });
    expect(nothing).toEqual({ ok: false, error: "There is nothing to undo." });
    expect((await events(tripId)).filter((e) => e.type === "decision.undone")).toHaveLength(2);

    // Choosing again just works.
    await act(tripId, { type: "choose", slotId: "route", optionId: routeCard.payload.pickId });
    v = await view(tripId);
    expect(primary(v, "options").id).toBe(flightsCard.id);
  }, T);

  it("reject keeps the card while options remain, then refines automatically with the reasons as constraints", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await runTasks(tripId);
    let v = await view(tripId);
    await act(tripId, { type: "choose", slotId: "route", optionId: primary(v, "options").payload.pickId });
    v = await view(tripId);
    await act(tripId, { type: "choose", slotId: "flights", optionId: primary(v, "options").payload.pickId });
    v = await view(tripId);
    const card = primary(v, "options");
    expect(card.payload.slotId).toBe("stay:hoi-an");
    const knewWalkable = await hasMemory("stay.walkable");
    const [first, second, third] = card.payload.optionIds as [string, string, string];
    const names = [first, second, third].map((id) => v.options[id]?.title ?? "");

    await act(tripId, { type: "reject", slotId: "stay:hoi-an", optionId: first, reason: "too far from the Old Town" });
    v = await view(tripId);
    let open = primary(v, "options");
    expect(open.id).toBe(card.id);
    expect(open.payload.optionIds).toEqual([second, third]);
    expect(open.payload.pickId).toBe(second);
    expect(slotOf(v, "stay:hoi-an").status).toBe("options_ready");
    // "too far" is a pattern worth asking about, once (and not at all if it is already remembered).
    expect(lastOf(v, "memory_prompt")?.payload.key).toBe(knewWalkable ? undefined : "stay.walkable");
    expect((await tasks(tripId, "pending")).filter((t) => t.agent === "stay_scout")).toHaveLength(0);
    const gone = await engine.dispatch(db, { tripId, userId: USER, action: { type: "choose", slotId: "stay:hoi-an", optionId: first } });
    expect(gone.ok).toBe(false);

    await act(tripId, { type: "reject", slotId: "stay:hoi-an", optionId: second });
    v = await view(tripId);
    open = primary(v, "options");
    expect(open.payload.optionIds).toEqual([third]);

    // Last one rejected: the slot goes back to research on its own.
    await act(tripId, { type: "reject", slotId: "stay:hoi-an", optionId: third, reason: "no pool" });
    v = await view(tripId);
    expect(slotOf(v, "stay:hoi-an").status).toBe("researching");
    expect(openPrimary(v)).toHaveLength(0);
    const scout = (await tasks(tripId, "pending")).find((t) => t.agent === "stay_scout");
    const input = scout?.input as AgentInput<"stay_scout">;
    expect([...input.excludeNames].sort()).toEqual([...names].sort());
    expect(input.constraints).toHaveLength(3);
    expect(input.constraints[0]).toContain("too far from the Old Town");
    expect(types(v).filter((t) => t === "memory_prompt")).toHaveLength(knewWalkable ? 0 : 1);
    const prompt = lastOf(v, "memory_prompt");
    if (prompt) {
      await act(tripId, { type: "memory_answer", cardId: prompt.id, choice: "trip_only" });
      expect(await hasMemory("stay.walkable")).toBe(false);
    }

    await runTasks(tripId);
    v = await view(tripId);
    const next = primary(v, "options");
    expect(next.id).not.toBe(card.id);
    expect(next.payload.slotId).toBe("stay:hoi-an");
    for (const id of next.payload.optionIds) expect(names).not.toContain(v.options[id]?.title);

    // An explicit refine accumulates on top of the rejections.
    await act(tripId, { type: "refine", slotId: "stay:hoi-an", text: "cheaper" });
    v = await view(tripId);
    expect(slotOf(v, "stay:hoi-an").status).toBe("researching");
    const refined = (await tasks(tripId, "pending")).find((t) => t.agent === "stay_scout")?.input as AgentInput<"stay_scout">;
    expect(refined.constraints).toHaveLength(4);
    // The refine is read against the pick that was on the table, so "cheaper" has something to be cheaper than.
    expect(refined.constraints[3]).toMatch(/^cheaper \(compared with .+: \$\d+ a night/);
  }, T);
});

describe("worker api", () => {
  it("serialises concurrent completions per trip: no lost updates, no gaps in the ledger, no duplicate tasks", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await runTasks(tripId, { only: ["strategist"] });
    const pending = await tasks(tripId, "pending");
    expect(pending.length).toBeGreaterThanOrEqual(5);
    const results = await Promise.all(pending.map((t) => completeOne(t)));
    expect(results.every(Boolean)).toBe(true);

    const ev = await events(tripId);
    expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1));
    const v = await view(tripId);
    expect(v.trip.lastSeq).toBe(ev.length);
    expect(ev.filter((e) => e.type === "task.done")).toHaveLength(2 + pending.length); // intake, strategist, then the parallel batch
    const all = await tasks(tripId);
    expect(new Set(all.map((t) => t.key)).size).toBe(all.length);
    for (const t of pending) expect(all.find((x) => x.id === t.id)?.status).toBe("done");
    expect(statuses(v)).toMatchObject({ flights: "options_ready", "stay:hoi-an": "options_ready", "stay:da-nang": "options_ready", logistics: "options_ready" });
    expect(all.filter((t) => t.agent === "composer")).toHaveLength(1); // composed once, speculatively, however the results interleaved

    // Idempotent: completing again, or ticking again, changes nothing.
    const again = pending[0]!;
    await workerApi.completeTask(db, { taskId: again.id, output: {} });
    expect(await workerApi.claimTask(db, again.id)).toBeNull();
    await act(tripId, { type: "focus", slotId: "flights" });
    await act(tripId, { type: "focus", slotId: "flights" });
    const later = await tasks(tripId);
    expect(later.map((t) => t.key)).toEqual(all.map((t) => t.key));
    await workerApi.completeTask(db, { taskId: "00000000-0000-4000-8000-000000000000", output: {} }); // unknown task: ignored
  }, T);

  it("retries a failed task once, then fails the slot and offers a way forward", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await act(tripId, { type: "notice_choice", cardId: lastOf(await view(tripId), "notice")!.id, choice: "keep" });
    const strategist = (await tasks(tripId, "pending")).find((t) => t.agent === "strategist")!;

    const first = await workerApi.claimTask(db, strategist.id);
    expect(first).toMatchObject({ taskId: strategist.id, tripId, agent: "strategist", attempt: 1 });
    await workerApi.reportProgress(db, strategist.id, "weighing three shapes");
    let v = await view(tripId);
    expect(v.crew.find((c) => c.id === "strategist")).toEqual({ id: "strategist", state: "working", note: "weighing three shapes" });
    expect(await workerApi.claimTask(db, strategist.id)).toBeNull(); // already running

    await workerApi.failTask(db, { taskId: strategist.id, error: "upstream timeout", retryable: true });
    expect((await tasks(tripId)).find((t) => t.id === strategist.id)).toMatchObject({ status: "pending", attempt: 1 });
    expect(slotOf(await view(tripId), "route").status).toBe("researching");

    // Second attempt returns something that does not match the contract: counts as a failure, and it is the last one.
    const second = await workerApi.claimTask(db, strategist.id);
    expect(second?.attempt).toBe(2);
    await workerApi.completeTask(db, { taskId: strategist.id, output: { shapes: [] } });
    const failed = (await tasks(tripId)).find((t) => t.id === strategist.id);
    expect(failed?.status).toBe("failed");
    v = await view(tripId);
    expect(slotOf(v, "route").status).toBe("failed");
    expect(v.crew.find((c) => c.id === "strategist")?.state).toBe("failed");
    const notice = lastOf(v, "notice");
    expect(notice?.payload).toMatchObject({ severity: "warning", title: "Route shape research came back unusable" });
    expect(notice?.payload.detail).toContain("Trying again usually works");
    expect(notice?.payload.choices.map((c) => c.value)).toEqual(["retry"]);
    expect((await events(tripId)).filter((e) => e.type === "task.retry" || e.type === "task.failed").map((e) => e.type)).toEqual(["task.retry", "task.failed"]);

    // Not retryable fails at once.
    const other = await newTrip();
    await toDates(other);
    const t2 = (await tasks(other, "pending")).find((t) => t.agent === "strategist")!;
    await workerApi.claimTask(db, t2.id);
    await workerApi.failTask(db, { taskId: t2.id, error: "refused", retryable: false });
    expect(slotOf(await view(other), "route").status).toBe("failed");

    // "Try again" revives the same task and the journey continues.
    await act(tripId, { type: "notice_choice", cardId: notice!.id, choice: "retry" });
    expect((await tasks(tripId)).find((t) => t.id === strategist.id)).toMatchObject({ status: "pending", attempt: 0 });
    await runTasks(tripId);
    v = await view(tripId);
    expect(primary(v, "options").payload.slotId).toBe("route");
  }, T);
});

describe("every action is handled", () => {
  it("say, explain, focus, waive, bring_own, reopen and amend all do something sensible", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await runTasks(tripId);
    let v = await view(tripId);
    const routeCard = primary(v, "options");

    // explain: built from the option's because and scores, no model call.
    const tasksBefore = (await tasks(tripId)).length;
    await act(tripId, { type: "explain", slotId: "route" });
    v = await view(tripId);
    expect(lastOf(v, "message")?.payload.text).toMatch(/^Central: .*It scored fit \d+/);
    expect((await tasks(tripId)).length).toBe(tasksBefore);

    // say: the Concierge turns free text into actions, applied in the same tick as its reply.
    await act(tripId, { type: "say", text: "you pick" });
    v = await view(tripId);
    expect(lastOf(v, "user_message")?.payload.text).toBe("you pick");
    expect(v.crew.find((c) => c.id === "concierge")?.state).toBe("working");
    expect(await runTasks(tripId, { only: ["concierge"] })).toEqual(["concierge"]);
    v = await view(tripId);
    expect(slotOf(v, "route").decision).toMatchObject({ optionId: routeCard.payload.pickId, by: "delegated" });
    expect(v.feed.some((c) => c.payload.type === "message" && c.payload.text === "Happy to choose.")).toBe(true);

    // focus: "show me hotels first" pulls a ready card ahead of the one in line.
    expect(primary(v, "options").payload.slotId).toBe("flights");
    await act(tripId, { type: "focus", slotId: "stay:da-nang" });
    v = await view(tripId);
    expect(primary(v, "options").payload.slotId).toBe("stay:da-nang");
    await act(tripId, { type: "delegate", slotId: "stay:da-nang" });
    v = await view(tripId);
    // second "you pick" in a row: Express is offered as a one-tap notice
    // (one notice that needs an answer at a time: the heads-up about the long flight is still open and goes first)
    const earlier = v.feed.find((c) => c.payload.type === "notice" && c.state === "shown" && c.payload.choices.length > 0 && c.payload.choice == null);
    if (earlier && earlier.payload.type === "notice" && earlier.payload.title !== "Want me to finish the rest?") {
      await act(tripId, { type: "notice_choice", cardId: earlier.id, choice: "keep" });
      v = await view(tripId);
    }
    const offer = v.feed.find((c) => c.payload.type === "notice" && c.payload.title === "Want me to finish the rest?");
    expect(offer?.payload.type === "notice" ? offer.payload.choices.map((c) => c.value) : []).toEqual(["express", "keep"]);
    await act(tripId, { type: "notice_choice", cardId: offer!.id, choice: "keep" });
    v = await view(tripId);
    expect(primary(v, "options").payload.slotId).toBe("flights");

    // bring your own flights, skip dining.
    await act(tripId, { type: "bring_own", slotId: "flights", details: { airline: "Korean Air", price: 990 } });
    await act(tripId, { type: "waive", slotId: "dining" });
    v = await view(tripId);
    expect(slotOf(v, "flights")).toMatchObject({ status: "decided", decision: { by: "external", optionId: null, external: { price: 990 } } });
    expect(slotOf(v, "dining").status).toBe("waived");
    expect(v.budget.lines.find((l) => l.slotId === "flights")?.amount).toBe(990);
    const bad = await engine.dispatch(db, { tripId, userId: USER, action: { type: "waive", slotId: "route" } });
    expect(bad.ok).toBe(false);

    // Finish the rest in the express lane, lock, then amend.
    await act(tripId, { type: "express" });
    await runTasks(tripId);
    v = await view(tripId);
    expect(primary(v, "review").payload.canLock).toBe(true);
    expect(slotOf(v, "dining").status).toBe("waived");
    await act(tripId, { type: "lock" });
    v = await view(tripId);
    expect(v.trip).toMatchObject({ status: "ready", version: 1, amending: false });
    const token = v.trip.shareToken;
    const lockedTotal = v.budget.total;

    await act(tripId, { type: "amend", text: "I want to rethink the Hoi An hotel" });
    await runTasks(tripId);
    v = await view(tripId);
    expect(v.trip).toMatchObject({ status: "ready", version: 1, amending: true });
    expect(slotOf(v, "stay:hoi-an").status).toBe("decided");
    expect(primary(v, "review").payload.locked).toBe(false); // nothing changed yet: the same review, ready to lock again

    await act(tripId, { type: "reopen", slotId: "stay:hoi-an", confirmed: true });
    v = await view(tripId);
    const reopened = primary(v, "options");
    expect(reopened.payload.slotId).toBe("stay:hoi-an");
    expect(slotOf(v, "review").status).toBe("empty");
    const other = reopened.payload.optionIds.find((id) => id !== reopened.payload.pickId)!;
    await act(tripId, { type: "choose", slotId: "stay:hoi-an", optionId: other });
    await runTasks(tripId); // days re-planned for the new stay: shown again for a yes, then a fresh review
    expect(await acceptReshaped(tripId, () => runTasks(tripId))).toContain("day_plan");
    v = await view(tripId);
    expect(slotOf(v, "days").status).toBe("decided");
    expect(v.budget.total).not.toBe(lockedTotal);
    // While amending, the public page still serves the version that was locked.
    expect((await engine.getSharedDossier(db, { shareToken: token ?? "" }))?.budget.total).toBe(lockedTotal);

    await act(tripId, { type: "lock" });
    v = await view(tripId);
    expect(v.trip).toMatchObject({ status: "ready", version: 2, amending: false, shareToken: token });
    expect(v.feed.filter((c) => c.payload.type === "reveal").map((c) => (c.payload.type === "reveal" ? c.payload.version : 0))).toEqual([1, 2]);
    expect((await engine.getSharedDossier(db, { shareToken: token ?? "" }))?.version).toBe(2);
    const ev = await events(tripId);
    expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1));
  }, T);

  it("a month chip sets a default start, extending nights re-plans, and invalid input is refused without side effects", async () => {
    const tripId = await newTrip();
    await runTasks(tripId, { only: ["intake"] });
    let v = await view(tripId);
    const ask = primary(v, "ask");
    const seq = v.trip.lastSeq;
    const bad = await engine.dispatch(db, { tripId, userId: USER, action: { type: "answer", cardId: ask.id, answers: { dates: "sometime" } } });
    expect(bad.ok).toBe(false);
    expect((await view(tripId)).trip.lastSeq).toBe(seq);

    await act(tripId, { type: "answer", cardId: ask.id, answers: { dates: "2027-02" } });
    v = await view(tripId);
    expect(v.trip.brief.dates).toEqual({ start: "2027-02-01", end: "2027-02-05", hint: "February 2027" });
    expect(v.trip.brief.assumptions.find((a) => a.field === "dates")).toMatchObject({ label: "Feb 1–5", source: "default" });

    // "Make it 6 nights" on the long-haul notice: nothing is decided yet, so it applies without a gate.
    const notice = lastOf(v, "notice")!;
    await act(tripId, { type: "notice_choice", cardId: notice.id, choice: "extend" });
    v = await view(tripId);
    expect(v.trip.brief.nights).toBe(6);
    expect(v.trip.brief.dates.end).toBe("2027-02-07");
    expect(types(v).filter((t) => t === "gate")).toHaveLength(0);
    const strategists = (await tasks(tripId)).filter((t) => t.agent === "strategist");
    expect(strategists.map((t) => t.status).sort()).toEqual(["cancelled", "pending"]); // the 4-night shapes are no longer wanted

    // Skipping duels twice in a row stops them.
    for (let i = 0; i < 2; i++) {
      const duel = lastOf(await view(tripId), "duel")!;
      expect(duel.state).toBe("shown");
      await act(tripId, { type: "duel_pick", cardId: duel.id, choice: "skip" });
    }
    v = await view(tripId);
    expect(v.feed.filter((c) => c.payload.type === "duel" && c.state === "shown")).toHaveLength(0);
    expect(v.taste.evidence).toHaveLength(0);

    await runTasks(tripId);
    v = await view(tripId);
    const route = primary(v, "options");
    const centralData = v.options[route.payload.pickId]?.data;
    expect(centralData?.kind === "route" && centralData.bases.map((b) => b.nights)).toEqual([5, 1]);
  }, T);
});

describe("intake and review edges", () => {
  it("skips the ask card when the prompt already says everything", async () => {
    const tripId = await newTrip("Vietnam, Feb 22 to 26 2027, flying from JFK");
    const task = (await tasks(tripId, "pending"))[0]!;
    await workerApi.claimTask(db, task.id);
    const out = intake();
    await workerApi.completeTask(db, { taskId: task.id, output: { ...out, briefPatch: { ...out.briefPatch, nights: null, dates: { start: "2027-02-22", end: "2027-02-26" } }, blockers: [], title: "Vietnam" } });
    let v = await view(tripId);
    // Nothing blocks: the brief is decided and research runs. The one card is the optional budget question.
    expect(slotOf(v, "brief")).toMatchObject({ status: "decided", decision: { by: "delegated" } });
    const asks = v.feed.filter((c) => c.payload.type === "ask");
    expect(asks).toHaveLength(1);
    const only = asks[0]!;
    expect(only.payload.type === "ask" && only.payload.questions.map((q) => q.id)).toEqual(["budget"]);
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toContain("strategist");
    await act(tripId, { type: "answer", cardId: only.id, answers: { budget: "skip" } });
    v = await view(tripId);
    expect(v.feed.filter((c) => c.payload.type === "ask" && c.state === "shown")).toHaveLength(0);
    expect(v.trip.brief.assumptions.find((a) => a.field === "budget")?.label).toBe("Mid budget (assumed)");
    expect(v.trip.brief.nights).toBe(4); // derived from the range
    expect(v.trip.title).toBe("Vietnam · Feb 22–26");
    expect(lastOf(v, "notice")?.payload.title).toBe("Heads up");
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(["strategist"]);
  }, T);

  it("falls back to plain questions when intake fails, two at a time", async () => {
    const tripId = await newTrip("somewhere nice");
    const task = (await tasks(tripId, "pending"))[0]!;
    await workerApi.claimTask(db, task.id);
    await workerApi.failTask(db, { taskId: task.id, error: "model refused", retryable: false });
    let v = await view(tripId);
    let ask = primary(v, "ask");
    expect(ask.payload.questions.map((q) => q.id)).toEqual(["destination", "dates"]);
    expect(slotOf(v, "brief").status).toBe("options_ready");

    // Answering one of two keeps the card open for the other.
    await act(tripId, { type: "answer", cardId: ask.id, answers: { destination: "Vietnam" } });
    v = await view(tripId);
    expect(primary(v, "ask").id).toBe(ask.id);
    expect(v.trip.brief.destination).toMatchObject({ query: "Vietnam" });
    expect(v.trip.brief.destination?.packId).toBeTruthy();
    await act(tripId, { type: "answer", cardId: ask.id, answers: { dates: "2027-02-22" } });

    v = await view(tripId);
    ask = primary(v, "ask");
    expect(ask.payload.questions.map((q) => q.id)).toEqual(["origin", "nights"]);
    expect(v.feed.filter((c) => c.payload.type === "ask")).toHaveLength(2);
    await act(tripId, { type: "answer", cardId: ask.id, answers: { origin: "New York", nights: "4" } });
    v = await view(tripId);
    expect(slotOf(v, "brief").status).toBe("decided");
    expect(v.trip.brief).toMatchObject({ origin: { city: "New York", airport: "JFK" }, nights: 4, dates: { start: "2027-02-22", end: "2027-02-26" } });
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(["strategist"]);
  }, T);

  it("a blocker in the final review prevents locking until the plan changes", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await act(tripId, { type: "express" });
    await runTasks(tripId, { fixtures: { blocker: true } });
    let v = await view(tripId);
    const review = primary(v, "review");
    expect(review.payload.canLock).toBe(false);
    expect(review.payload.findings.some((f) => f.severity === "blocker" && f.slotId === "flights")).toBe(true);
    const refused = await engine.dispatch(db, { tripId, userId: USER, action: { type: "lock" } });
    expect(refused).toEqual({ ok: false, error: "Resolve the blockers in the review before locking." });
    expect((await view(tripId)).trip.status).toBe("planning");

    // Reopen the flagged slot, pick again: the review is redone for the new plan.
    await act(tripId, { type: "reopen", slotId: "flights", confirmed: true });
    v = await view(tripId);
    const flights = primary(v, "options");
    expect(v.feed.some((c) => c.id === review.id)).toBe(false);
    const other = flights.payload.optionIds.find((id) => id !== flights.payload.pickId)!;
    await act(tripId, { type: "choose", slotId: "flights", optionId: other });
    await runTasks(tripId);
    await acceptReshaped(tripId, () => runTasks(tripId));
    v = await view(tripId);
    expect(primary(v, "review").payload.canLock).toBe(true);
    await act(tripId, { type: "lock" });
    expect((await view(tripId)).trip).toMatchObject({ status: "ready", version: 1 });
  }, T);
});

describe("degraded agents", () => {
  it("a failed Composer or Critic never blocks the journey", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await act(tripId, { type: "express" });
    const failAll = async (agent: "composer" | "critic"): Promise<number> => {
      let n = 0;
      for (const t of (await tasks(tripId, "pending")).filter((x) => x.agent === agent)) {
        await workerApi.claimTask(db, t.id);
        await workerApi.failTask(db, { taskId: t.id, error: "overloaded", retryable: false });
        n++;
      }
      return n;
    };

    await runTasks(tripId, { except: ["composer", "critic"] });
    expect(await failAll("composer")).toBe(1); // narrative falls back to plain titles on the solver's schedule
    expect(await failAll("critic")).toBe(1); // no second opinion on the days: the plan is offered without findings
    await runTasks(tripId, { except: ["critic"] });
    let v = await view(tripId);
    const plan = lastOf(v, "day_plan");
    expect(plan?.payload.days).toHaveLength(5);
    expect(plan?.payload.days.every((d) => d.title.length > 0 && d.items.length > 0)).toBe(true);
    expect(plan?.payload.findings).toEqual([]);
    expect(slotOf(v, "days")).toMatchObject({ status: "decided", decision: { by: "express" } });

    expect(await failAll("critic")).toBe(1); // final review without the Critic still totals the budget and can lock
    v = await view(tripId);
    const review = primary(v, "review");
    expect(review.payload.canLock).toBe(true);
    expect(review.payload.findings.filter((f) => !f.id.startsWith("code:"))).toEqual([]);
    expect(review.payload.budget.total).toBeGreaterThan(1000);
    expect(v.crew.find((c) => c.id === "composer")?.state).toBe("failed");
    expect(v.slots.some((s) => s.status === "failed")).toBe(false);
  }, T);

  it("a scout that fails on speculative work stays quiet until that path is chosen", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await act(tripId, { type: "notice_choice", cardId: lastOf(await view(tripId), "notice")!.id, choice: "keep" });
    await runTasks(tripId, { only: ["strategist"] });
    const scout = (await tasks(tripId, "pending")).find((t) => t.agent === "stay_scout" && t.slotId === "stay:hoi-an")!;
    await workerApi.claimTask(db, scout.id);
    await workerApi.failTask(db, { taskId: scout.id, error: "no availability data", retryable: false });
    let v = await view(tripId);
    expect(slotOf(v, "stay:hoi-an").status).toBe("failed");
    expect(v.feed.filter((c) => c.payload.type === "notice" && c.state === "shown")).toHaveLength(0); // route not chosen yet

    await runTasks(tripId);
    v = await view(tripId);
    await act(tripId, { type: "choose", slotId: "route", optionId: primary(v, "options").payload.pickId });
    v = await view(tripId);
    const snag = v.feed.find((c) => c.payload.type === "notice" && c.payload.title === "Stay · Hoi An research hit a snag");
    expect(snag?.state).toBe("shown");
    expect(snag?.payload.type === "notice" && snag.payload.choices.map((c) => c.value)).toEqual(["retry", "own", "skip"]);
    expect(primary(v, "options").payload.slotId).toBe("flights"); // the failed slot does not hold the queue

    // Skip it: the stay is waived and the rest of the trip can still be planned and locked.
    await act(tripId, { type: "notice_choice", cardId: snag!.id, choice: "skip" });
    await act(tripId, { type: "express" });
    await runTasks(tripId);
    v = await view(tripId);
    expect(slotOf(v, "stay:hoi-an").status).toBe("waived");
    expect(primary(v, "review").payload.canLock).toBe(true);
    expect(v.budget.lines.some((l) => l.slotId === "stay:hoi-an")).toBe(false);
  }, T);
});
