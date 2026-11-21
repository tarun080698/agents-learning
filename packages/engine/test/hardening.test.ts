import { describe, expect, it } from "vitest";
import type { AgentInput } from "@trip/protocol";
import { configureEngine, engine, workerApi } from "../src/index";
import { ROUTE_CHECK_PREFIX } from "../src/airports";
import { USER, acceptReshaped, act, db, events, lastOf, newTrip, openPrimary, optionByTitle, primary, runTasks, slotOf, statuses, tasks, toDates, toStaysDecided, view, type View } from "./helpers";

const T = 120_000;

/** From "both stays decided" to the review card: accept the day plan, dining and the checklist as proposed. */
async function toReview(tripId: string): Promise<View> {
  await runTasks(tripId);
  for (const type of ["day_plan", "dining", "checklist"] as const) {
    const v = await view(tripId);
    await act(tripId, { type: "accept", cardId: primary(v, type).id });
    await runTasks(tripId);
  }
  const v = await view(tripId);
  primary(v, "review");
  return v;
}

const dayCost = (v: View): number => v.budget.lines.find((l) => l.slotId === "days")?.amount ?? 0;
/** What the scheduled activities cost the party in tickets (transfers and the car to a far stop are priced per car and do not scale with it). */
const activityCost = (v: View): number => {
  const o = v.options[slotOf(v, "days").decision?.optionId ?? ""];
  const ride = (note: string | null): number => Number(/About \$(\d+) of the price/.exec(note ?? "")?.[1] ?? 0);
  return o && o.data.kind === "days" ? o.data.days.flatMap((d) => d.items).reduce((s, i) => s + (i.activityId ? (i.cost ?? 0) - ride(i.note) : 0), 0) : 0;
};

describe("flight sanity checks in the journey", () => {
  it("re-runs the scout once with the rejection reasons, then fails the slot with a way forward; bring-your-own still reaches lock", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await act(tripId, { type: "notice_choice", cardId: lastOf(await view(tripId), "notice")!.id, choice: "keep" });
    await runTasks(tripId, { except: ["flight_scout"] });
    let v = await view(tripId);
    const routeCard = primary(v, "options");
    await act(tripId, { type: "choose", slotId: "route", optionId: optionByTitle(v, routeCard.payload.optionIds, "Central").id });

    // Every itinerary is nonsense, twice.
    expect(await runTasks(tripId, { only: ["flight_scout"], fixtures: { badFlights: true } })).toEqual(["flight_scout", "flight_scout"]);
    v = await view(tripId);
    expect(slotOf(v, "flights").status).toBe("failed");
    expect(Object.values(v.options).filter((o) => o.slotId === "flights")).toHaveLength(0);
    expect((await db`select count(*)::int as n from options where trip_id = ${tripId} and slot_id = 'flights'`)[0]?.n).toBe(0);

    const ev = await events(tripId);
    expect(ev.filter((e) => e.type === "flights.rejected")).toHaveLength(2);
    expect(ev.filter((e) => e.type === "flights.retry")).toHaveLength(1);
    const rejected = JSON.stringify(ev.find((e) => e.type === "flights.rejected")?.payload);
    expect(rejected).toContain("connects in GRU");
    expect(rejected).toContain("Outbound lands at SYD, but the route arrives at DAD");
    expect(rejected).toMatch(/Outbound takes 2\d\.\d h/);

    // The first run was told the distance and the limits; the automatic re-run was also told what was wrong.
    const runs = (await tasks(tripId)).filter((t) => t.agent === "flight_scout").map((t) => (t.input as AgentInput<"flight_scout">).constraints);
    expect(runs).toHaveLength(2);
    const [first, second] = runs.sort((a, b) => a.length - b.length);
    expect(first?.every((c) => c.startsWith(ROUTE_CHECK_PREFIX))).toBe(true);
    expect(first?.[0]).toMatch(/JFK to DAD is 13,7\d\d km great-circle, about 17\.\d h nonstop/);
    expect(first?.some((c) => c.includes("your previous answer was rejected"))).toBe(false);
    expect(second?.filter((c) => c.includes("your previous answer was rejected")).length).toBeGreaterThanOrEqual(3);

    const snag = v.feed.find((c) => c.payload.type === "notice" && c.payload.title.startsWith("Flights")) as ReturnType<typeof lastOf<"notice">>;
    expect(snag?.state).toBe("shown");
    expect(snag?.payload).toMatchObject({ severity: "warning", title: "Flights need a second look" });
    expect(snag?.payload.detail).toContain("book flights yourself");
    expect(snag?.payload.choices).toEqual([{ value: "retry", label: "Try again" }, { value: "own", label: "I'll book flights myself" }, { value: "skip", label: "Skip for now" }]);
    // The failed slot does not hold the queue: the first stay is on offer.
    expect(primary(v, "options").payload.slotId).toBe("stay:hoi-an");

    // "Try again" is a fresh search (not a replay of the stored answers), and this time the results are flyable.
    await act(tripId, { type: "notice_choice", cardId: snag!.id, choice: "retry" });
    expect(await runTasks(tripId, { only: ["flight_scout"] })).toEqual(["flight_scout"]);
    v = await view(tripId);
    expect(slotOf(v, "flights").status).toBe("options_ready");
    const retried = (await tasks(tripId)).filter((t) => t.agent === "flight_scout");
    expect(retried).toHaveLength(3);
    expect(retried.filter((t) => (t.input as AgentInput<"flight_scout">).constraints.some((c) => c.includes("your previous answer was rejected")))).toHaveLength(1);
    expect(Object.values(await db`select title from options where trip_id = ${tripId} and slot_id = 'flights' and status = 'proposed'`).map((r) => r.title).sort()).toEqual(["1 stop via HKG", "1 stop via ICN", "1 stop via TPE"]);
    expect(primary(v, "options").payload.slotId).toBe("stay:hoi-an"); // the card already on screen is not swapped out

    // "I'll book flights myself": decided with the traveler's own details, and the rest of the journey still locks.
    await act(tripId, { type: "bring_own", slotId: "flights", details: { airline: "Korean Air", price: 990, arriveLocal: "2027-02-22T09:10" } });
    v = await view(tripId);
    expect(slotOf(v, "flights")).toMatchObject({ status: "decided", decision: { by: "external", optionId: null, external: { airline: "Korean Air", price: 990 } } });
    expect(v.budget.lines.find((l) => l.slotId === "flights")?.amount).toBe(990);
    for (const slotId of ["stay:hoi-an", "stay:da-nang"]) {
      v = await view(tripId);
      await act(tripId, { type: "choose", slotId, optionId: primary(v, "options").payload.pickId });
      await runTasks(tripId);
    }
    v = await toReview(tripId);
    expect(primary(v, "review").payload.canLock).toBe(true);
    await act(tripId, { type: "lock" });
    v = await view(tripId);
    expect(v.trip.status).toBe("ready");
    expect(slotOf(v, "flights")).toMatchObject({ status: "locked", decision: { by: "external" } });
    expect((await tasks(tripId)).filter((t) => t.agent === "flight_scout")).toHaveLength(3); // nothing was searched again for a slot the traveler owns
  }, T);

  it("a refusal fails at once with a clear notice, and what the failed run spent is still counted", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await act(tripId, { type: "notice_choice", cardId: lastOf(await view(tripId), "notice")!.id, choice: "keep" });
    await runTasks(tripId, { except: ["flight_scout"] });
    let v = await view(tripId);
    await act(tripId, { type: "choose", slotId: "route", optionId: primary(v, "options").payload.pickId });
    const scout = (await tasks(tripId, "pending")).find((t) => t.agent === "flight_scout")!;
    await workerApi.claimTask(db, scout.id);
    await workerApi.failTask(db, { taskId: scout.id, error: "AgentRefusalError: flight_scout: the model declined this request (policy)", retryable: false, usage: { model: "claude-sonnet-5-5", inputTokens: 2400, outputTokens: 120, cacheReadTokens: 0, searches: 2, apiCalls: 0, usd: 0.0312 } });
    v = await view(tripId);
    expect(slotOf(v, "flights").status).toBe("failed");
    const notice = v.feed.filter((c) => c.payload.type === "notice").find((c) => c.payload.type === "notice" && c.payload.title.startsWith("Flights")) as ReturnType<typeof lastOf<"notice">>;
    expect(notice?.payload).toMatchObject({ severity: "warning", title: "Flights: the search was declined" });
    expect(notice?.payload.detail).toContain("Reword the trip");
    expect(notice?.payload.choices.map((c) => c.value)).toEqual(["retry", "own", "skip"]);
    expect(v.crew.find((c) => c.id === "flight_scout")?.state).toBe("failed");
    const usage = await db`select usage from runs where trip_id = ${tripId}`;
    const total = usage.reduce((a, r) => a + Number((r.usage as { usd?: number }).usd ?? 0), 0);
    const done = (await tasks(tripId, "done")).length;
    expect(total).toBeCloseTo(done * 0.0001 + 0.0312, 6);

    // Other failures say what happened in plain words too.
    const other = await newTrip();
    await toDates(other);
    await act(other, { type: "notice_choice", cardId: lastOf(await view(other), "notice")!.id, choice: "keep" });
    const strategist = (await tasks(other, "pending")).find((t) => t.agent === "strategist")!;
    await workerApi.claimTask(db, strategist.id);
    await workerApi.failTask(db, { taskId: strategist.id, error: "AgentConfigError: ANTHROPIC_API_KEY is not set", retryable: false });
    const snag = lastOf(await view(other), "notice");
    expect(snag?.payload).toMatchObject({ title: "Route shape: research is not available right now" });
    expect(snag?.payload.choices.map((c) => c.value)).toEqual(["retry"]);
  }, T);
});

describe("intake output is cleaned up in code", () => {
  it("a sentence fragment never becomes the destination, and a mismatched origin is corrected to the airport's city", async () => {
    const tripId = await newTrip("JFK to Chicago. For a weekend");
    const intake = (await tasks(tripId, "pending")).find((t) => t.agent === "intake")!;
    await workerApi.claimTask(db, intake.id);
    await workerApi.completeTask(db, {
      taskId: intake.id,
      output: {
        briefPatch: { destination: { query: "Chicago. For", country: null, packId: null }, origin: { city: "Logan airport", airport: "JFK" }, nights: 2, travelers: { adults: 1, children: 0 } },
        assumptions: [], blockers: ["dates"], title: "Chicago · 2 nights", ack: "Chicago for a weekend, nice. I'm sketching it now.",
      },
    });
    let v = await view(tripId);
    expect(v.trip.brief.destination).toMatchObject({ query: "Chicago", packId: null });
    expect(v.trip.brief.origin).toEqual({ city: "New York", airport: "JFK" });

    // Later edits keep the two halves of the origin in step as well.
    await act(tripId, { type: "edit_brief", patch: { origin: { city: "Boston Logan" } }, confirmed: true });
    v = await view(tripId);
    expect(v.trip.brief.origin).toEqual({ city: "Boston", airport: "BOS" });
    await act(tripId, { type: "edit_brief", patch: { origin: { airport: "mdw" } }, confirmed: true });
    expect((await view(tripId)).trip.brief.origin).toEqual({ city: "Chicago", airport: "MDW" });
    await act(tripId, { type: "edit_brief", patch: { destination: { query: "Lisbon, 5 nights in May" } }, confirmed: true });
    expect((await view(tripId)).trip.brief.destination?.query).toBe("Lisbon");
    const ask = primary(await view(tripId), "ask");
    await act(tripId, { type: "answer", cardId: ask.id, answers: { dates: "2027-03-12..2027-03-14" } });
    expect((await view(tripId)).trip.brief).toMatchObject({ dates: { start: "2027-03-12", end: "2027-03-14" }, nights: 2 });
  }, T);
});

describe("everything stays editable", () => {
  it("changing only the origin re-researches flights and nothing else", async () => {
    const tripId = await newTrip();
    await toStaysDecided(tripId);
    await runTasks(tripId);
    let v = await view(tripId);
    await act(tripId, { type: "accept", cardId: primary(v, "day_plan").id });
    await runTasks(tripId);
    v = await view(tripId);
    const before = Object.fromEntries(["route", "flights", "stay:hoi-an", "stay:da-nang", "days", "logistics"].map((id) => [id, slotOf(v, id).decision?.optionId ?? null]));
    const tasksBefore = (await tasks(tripId)).length;
    expect(v.options[before.flights ?? ""]?.data).toMatchObject({ kind: "flights", outbound: { from: "JFK" } });

    await act(tripId, { type: "edit_brief", patch: { origin: { city: "Boston", airport: "BOS" } }, confirmed: false });
    v = await view(tripId);
    const gate = primary(v, "gate");
    expect(gate.payload.title).toBe("Fly from BOS?");
    expect(gate.payload.impact?.reopens).toEqual(["Flights"]);
    expect(gate.payload.impact?.keeps).toEqual(expect.arrayContaining(["Route shape", "Stay · Hoi An", "Stay · Da Nang"]));
    await act(tripId, { type: "gate", cardId: gate.id, accept: true });

    v = await view(tripId);
    expect(v.trip.brief.origin).toEqual({ city: "Boston", airport: "BOS" });
    expect(statuses(v)).toMatchObject({ route: "decided", flights: "stale", "stay:hoi-an": "decided", "stay:da-nang": "decided", days: "decided" });
    const fresh = (await tasks(tripId)).slice().filter((t) => t.status === "pending");
    expect(fresh.map((t) => t.agent)).toEqual(["flight_scout"]);
    expect((fresh[0]?.input as AgentInput<"flight_scout">).brief.origin).toEqual({ city: "Boston", airport: "BOS" });
    expect((fresh[0]?.input as AgentInput<"flight_scout">).constraints[0]).toContain("BOS to DAD is");

    await runTasks(tripId, { only: ["flight_scout"] });
    v = await view(tripId);
    // The same itinerary exists from Boston at the same fare: the pick is kept, now with the right airports.
    expect(slotOf(v, "flights")).toMatchObject({ status: "decided", decision: { optionId: before.flights, by: "user" } });
    expect(v.options[before.flights ?? ""]?.data).toMatchObject({ kind: "flights", outbound: { from: "BOS", to: "DAD" }, inbound: { from: "DAD", to: "BOS" } });
    for (const id of ["route", "stay:hoi-an", "stay:da-nang", "days", "logistics"]) expect(slotOf(v, id).decision?.optionId ?? null, id).toBe(before[id]);
    expect(statuses(v)).toMatchObject({ "stay:hoi-an": "decided", "stay:da-nang": "decided", days: "decided" });
    const ev = await events(tripId);
    expect(ev.filter((e) => e.type === "slot.stale").map((e) => e.payload.slotId)).toEqual(["flights"]);
    // One new search in total: the flights. No stay, day-plan or logistics work was redone (the final check, which
    // reads the whole plan, may already have started again for the new flights).
    const added = (await tasks(tripId)).length - tasksBefore;
    expect(added).toBeGreaterThanOrEqual(1);
    expect(added).toBeLessThanOrEqual(2);
    expect((await tasks(tripId)).filter((t) => ["stay_scout", "composer", "logistics_officer", "food_scout", "strategist", "experience_curator"].includes(t.agent) && t.status === "pending")).toEqual([]);
  }, T);

  it("changing the travelers re-prices flights, stays, activities and the budget", async () => {
    const tripId = await newTrip();
    await toStaysDecided(tripId);
    await runTasks(tripId);
    let v = await view(tripId);
    await act(tripId, { type: "accept", cardId: primary(v, "day_plan").id });
    await runTasks(tripId);
    v = await view(tripId);
    const solo = { flights: v.budget.lines.find((l) => l.slotId === "flights")?.amount, hoiAn: v.budget.lines.find((l) => l.slotId === "stay:hoi-an")?.amount, days: dayCost(v), activities: activityCost(v), cap: v.budget.cap };
    expect(solo).toMatchObject({ flights: 1120, hoiAn: 234, cap: 2000 });
    expect(solo.days).toBeGreaterThan(0);

    // Four adults: through the gate, then flights and stays are searched again for the new party.
    await act(tripId, { type: "edit_brief", patch: { travelers: { adults: 4, children: 0 } }, confirmed: false });
    v = await view(tripId);
    const gate = primary(v, "gate");
    expect(gate.payload.title).toBe("Change to 4 travelers?");
    expect(gate.payload.impact?.reopens.sort()).toEqual(["Flights", "Stay · Da Nang", "Stay · Hoi An"]);
    await act(tripId, { type: "gate", cardId: gate.id, accept: true });
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(expect.arrayContaining(["flight_scout", "stay_scout", "stay_scout"]));
    await runTasks(tripId);

    v = await view(tripId);
    // Four fares are not "the same price": flights come back as a fresh choice. The rooms are the same rooms, twice over.
    const flights = primary(v, "options");
    expect(flights.payload.slotId).toBe("flights");
    expect(v.options[flights.payload.pickId]?.data).toMatchObject({ kind: "flights", price: { amount: 4480, basis: "total" } });
    expect(statuses(v)).toMatchObject({ "stay:hoi-an": "decided", "stay:da-nang": "decided" });
    await act(tripId, { type: "choose", slotId: "flights", optionId: flights.payload.pickId });
    await runTasks(tripId);
    v = await view(tripId);
    expect(v.budget.lines.find((l) => l.slotId === "flights")?.amount).toBe(4480);
    expect(v.budget.lines.find((l) => l.slotId === "stay:hoi-an")?.amount).toBe(78 * 3 * 2); // two rooms for four adults
    expect(v.budget.lines.find((l) => l.slotId === "stay:da-nang")?.amount).toBe(65 * 2);
    expect(v.budget.cap).toBe(8000);
    // The day plan was re-checked quietly and every per-person price now counts four times.
    expect(slotOf(v, "days").status).toBe("decided");
    expect(activityCost(v)).toBeCloseTo(solo.activities * 4, 2);
    expect(dayCost(v)).toBeGreaterThan(solo.days);
    const days = lastOf(v, "day_plan");
    const oldTown = days?.payload.days.flatMap((d) => d.items).find((i) => i.activityId === "old-town-walk");
    expect(oldTown?.cost).toBe(20); // $5 a head
    expect(v.budget.total).toBeCloseTo(v.budget.lines.reduce((a, l) => a + l.amount, 0), 2);
  }, T);

  it("any decided slot can be reopened before the lock, and after it: that starts an amendment and re-locking bumps the version", async () => {
    const tripId = await newTrip();
    await toStaysDecided(tripId);
    let v = await toReview(tripId);

    for (const slotId of ["flights", "stay:hoi-an", "stay:da-nang", "days", "dining", "logistics", "route"]) {
      const was = slotOf(v, slotId).decision?.optionId;
      await act(tripId, { type: "reopen", slotId, confirmed: true });
      v = await view(tripId);
      expect(slotOf(v, slotId), slotId).toMatchObject({ status: "options_ready", decision: null });
      const card = openPrimary(v)[0];
      expect(card?.slotId, slotId).toBe(slotId);
      const p = card!.payload;
      if (p.type === "options") {
        expect(p.optionIds).toContain(was);
        await act(tripId, { type: "choose", slotId, optionId: was! });
      } else await act(tripId, { type: "accept", cardId: card!.id });
      expect(slotOf(await view(tripId), slotId).status, slotId).toBe("decided");
      await runTasks(tripId);
      v = await view(tripId);
      expect(primary(v, "review").payload.canLock, slotId).toBe(true);
    }

    await act(tripId, { type: "lock" });
    v = await view(tripId);
    expect(v.trip).toMatchObject({ status: "ready", version: 1, amending: false });
    const token = v.trip.shareToken;

    // Locked: a no-op edit changes nothing, skipping a slot is refused...
    await act(tripId, { type: "edit_brief", patch: { nights: 4 }, confirmed: false });
    expect((await view(tripId)).trip.amending).toBe(false);
    expect((await engine.dispatch(db, { tripId, userId: USER, action: { type: "waive", slotId: "flights" } })).ok).toBe(false);
    expect((await engine.dispatch(db, { tripId, userId: USER, action: { type: "reopen", slotId: "review" } })).ok).toBe(false);
    expect((await view(tripId)).trip.amending).toBe(false);

    // ...and reopening a decision starts an amendment by itself.
    await act(tripId, { type: "reopen", slotId: "flights", confirmed: true });
    v = await view(tripId);
    expect(v.trip).toMatchObject({ status: "ready", version: 1, amending: true });
    expect(v.feed.some((c) => c.payload.type === "message" && c.payload.text.startsWith("Reopened for changes."))).toBe(true);
    expect(slotOf(v, "flights")).toMatchObject({ status: "options_ready", decision: null });
    expect(statuses(v)).toMatchObject({ route: "decided", "stay:hoi-an": "decided", days: "decided", review: "empty" });
    const card = primary(v, "options");
    expect(card.payload.slotId).toBe("flights");
    const tpe = optionByTitle(v, card.payload.optionIds, "via TPE");
    await act(tripId, { type: "choose", slotId: "flights", optionId: tpe.id });
    await runTasks(tripId);
    // The later landing reshapes day one: the changed plan comes back for a yes instead of being swapped silently.
    v = await view(tripId);
    const reshaped = primary(v, "day_plan");
    expect(v.feed.some((c) => c.payload.type === "message" && /changed with what you just updated/.test(c.payload.text))).toBe(true);
    // The card itself says which days differ and why, so nobody has to read it out of the sentence.
    expect(reshaped.payload.reopened?.reason).toBe("changed_upstream");
    expect(reshaped.payload.reopened?.days).toContain(1);
    expect(slotOf(v, "days")).toMatchObject({ status: "options_ready", decision: null });
    // A plan offered for the first time carries no such note.
    expect(v.feed.filter((c) => c.payload.type === "day_plan" && c.id !== reshaped.id).every((c) => c.payload.type !== "day_plan" || c.payload.reopened == null)).toBe(true);
    await act(tripId, { type: "accept", cardId: reshaped.id });
    await runTasks(tripId);
    await acceptReshaped(tripId, () => runTasks(tripId));
    v = await view(tripId);
    expect(statuses(v)).toMatchObject({ flights: "decided", days: "decided", dining: "decided" });
    expect(primary(v, "review").payload.canLock).toBe(true);
    expect(v.budget.lines.find((l) => l.slotId === "flights")?.amount).toBe(940);

    await act(tripId, { type: "lock" });
    v = await view(tripId);
    expect(v.trip).toMatchObject({ status: "ready", version: 2, amending: false, shareToken: token });
    expect(v.slots.every((s) => s.status === "locked")).toBe(true);
    expect(lastOf(v, "reveal")?.payload).toMatchObject({ version: 2 });
    expect((await engine.getDossier(db, { tripId, userId: USER }))?.version).toBe(2);
    expect((await events(tripId)).filter((e) => e.type === "trip.locked").map((e) => e.payload.version)).toEqual([1, 2]);
  }, T);
});

describe("taste changes reach cards that have not been shown yet", () => {
  it("a duel answered while the route is still on screen re-ranks the stays waiting behind it", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    let v = await view(tripId);
    await act(tripId, { type: "notice_choice", cardId: lastOf(v, "notice")!.id, choice: "keep" });
    v = await view(tripId);
    const duel = lastOf(v, "duel");
    expect(duel?.state).toBe("shown");
    expect(duel?.payload).toMatchObject({ trait: "beach", b: { label: "Beach bungalow" } });

    // Shapes and stays arrive while the duel is still unanswered: the stays are stored, their cards wait in the queue.
    await runTasks(tripId, { only: ["strategist", "stay_scout"] });
    const stored = async () => {
      const rows = await db`select id, title, role, data->'_meta'->'scores'->>'fit' as fit, data->'_meta'->'scores'->>'total' as total from options where trip_id = ${tripId} and slot_id = 'stay:hoi-an' and status = 'proposed'`;
      return Object.fromEntries(rows.map((r) => [r.title as string, { id: r.id as string, role: r.role as string | null, fit: Number(r.fit), total: Number(r.total) }]));
    };
    const cardOf = async () => (await db`select state, payload from cards where trip_id = ${tripId} and slot_id = 'stay:hoi-an' and type = 'options' and state <> 'retired'`)[0];
    const before = await stored();
    expect((await cardOf())?.state).toBe("candidate");
    expect(before["Beach villa, An Bang"]?.fit).toBeGreaterThan(0);

    await act(tripId, { type: "duel_pick", cardId: duel!.id, choice: "b" });
    const after = await stored();
    // "Beach bungalow": the beach villa now fits better than it did, the walk-everywhere options no better than before.
    expect(after["Beach villa, An Bang"]!.fit).toBeGreaterThan(before["Beach villa, An Bang"]!.fit + 0.02);
    expect(after["Beach villa, An Bang"]!.total).toBeGreaterThan(before["Beach villa, An Bang"]!.total);
    expect(after["Heritage house hotel, Old Town"]!.fit).toBeLessThanOrEqual(before["Heritage house hotel, Old Town"]!.fit);
    // The card that will be shown leads with whatever is best fit now.
    const card = await cardOf();
    const bestFit = Object.values(after).find((o) => o.role === "best_fit");
    expect(card?.state).toBe("candidate");
    expect((card?.payload as { pickId: string }).pickId).toBe(bestFit?.id);
    expect(new Set(Object.values(after).map((o) => o.role).filter(Boolean)).size).toBe(Object.values(after).filter((o) => o.role).length);

    // The route card the traveler is looking at was not touched.
    v = await view(tripId);
    expect(primary(v, "options").payload.slotId).toBe("route");
  }, T);
});

describe("price re-check before locking (real mode)", () => {
  const realMode = async <R>(fn: () => Promise<R>): Promise<R> => {
    const was = process.env.MOCK_AGENTS;
    process.env.MOCK_AGENTS = "false";
    try {
      return await fn();
    } finally {
      process.env.MOCK_AGENTS = was;
    }
  };

  it("re-runs the scouts quietly when prices are older than six hours and locks by itself when they hold", async () => {
    const tripId = await newTrip();
    await toStaysDecided(tripId);
    let v = await toReview(tripId);
    const picks = Object.fromEntries(["flights", "stay:hoi-an", "stay:da-nang"].map((id) => [id, slotOf(v, id).decision?.optionId]));
    const scoutRuns = (await tasks(tripId)).filter((t) => t.agent === "flight_scout" || t.agent === "stay_scout").length;

    await realMode(async () => {
      await act(tripId, { type: "lock" });
      v = await view(tripId);
      // Fixture prices were "checked" on 2026-11-20: far more than six hours ago.
      expect(v.trip.status).toBe("planning");
      expect(statuses(v)).toMatchObject({ flights: "stale", "stay:hoi-an": "stale", "stay:da-nang": "stale" });
      expect(lastOf(v, "message")?.payload.text).toContain("re-checking them before locking");
      expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(["flight_scout", "stay_scout", "stay_scout"]);
      // Same prices come back: the picks are kept, nothing is asked, and the trip locks on its own.
      await runTasks(tripId);
      v = await view(tripId);
    });
    expect(v.trip).toMatchObject({ status: "ready", version: 1 });
    for (const [id, optionId] of Object.entries(picks)) expect(slotOf(v, id).decision?.optionId, id).toBe(optionId);
    expect(v.feed.filter((c) => c.payload.type === "notice" && c.payload.title.startsWith("Price moved"))).toHaveLength(0);
    expect((await tasks(tripId)).filter((t) => t.agent === "flight_scout" || t.agent === "stay_scout").length).toBe(scoutRuns + 3);
    const ev = await events(tripId);
    expect(ev.filter((e) => e.type === "lock.recheck")).toHaveLength(1);
    expect(ev.filter((e) => e.type === "decision.restored" && e.payload.recheck === true).map((e) => e.payload.slotId).sort()).toEqual(["flights", "stay:da-nang", "stay:hoi-an"]);
    expect(ev.filter((e) => e.type === "trip.locked")).toHaveLength(1);
  }, T);

  it("says so when a price moved by more than 5%, keeps the pick, and waits for the traveler to lock again", async () => {
    const tripId = await newTrip();
    await toStaysDecided(tripId);
    let v = await toReview(tripId);
    const flightId = slotOf(v, "flights").decision?.optionId;

    await realMode(async () => {
      await act(tripId, { type: "lock" });
      await runTasks(tripId, { fixtures: { priceFactor: 1.08 } });
      v = await view(tripId);
      expect(v.trip.status).toBe("planning");
      const moved = v.feed.filter((c) => c.payload.type === "notice" && c.payload.title.startsWith("Price moved"));
      expect(moved.map((c) => c.payload.type === "notice" && c.payload.title).sort()).toEqual(["Price moved · Flights", "Price moved · Stay · Da Nang", "Price moved · Stay · Hoi An"]);
      expect(moved.every((c) => c.payload.type === "notice" && c.payload.severity === "warning")).toBe(true);
      expect(moved.find((c) => c.payload.type === "notice" && c.payload.title.endsWith("Flights"))?.payload).toMatchObject({ detail: expect.stringContaining("is now $1,210 (was $1,120, up 8%)") });
      expect(slotOf(v, "flights")).toMatchObject({ status: "decided", decision: { optionId: flightId } });
      const review = primary(v, "review");
      expect(review.payload.budget.lines.find((l) => l.slotId === "flights")?.amount).toBe(1210);

      // The second lock does not start another round of checks.
      await act(tripId, { type: "lock" });
      v = await view(tripId);
      expect(v.trip).toMatchObject({ status: "ready", version: 1 });
      expect((await tasks(tripId, "pending"))).toHaveLength(0);
    });

    // A 3% move stays below the bar: no notice, straight to the lock.
    const quiet = await newTrip();
    await toStaysDecided(quiet);
    await toReview(quiet);
    await realMode(async () => {
      await act(quiet, { type: "lock" });
      await runTasks(quiet, { fixtures: { priceFactor: 1.03 } });
    });
    const q = await view(quiet);
    expect(q.trip.status).toBe("ready");
    expect(q.feed.filter((c) => c.payload.type === "notice" && c.payload.title.startsWith("Price moved"))).toHaveLength(0);
    expect(q.budget.lines.find((l) => l.slotId === "flights")?.amount).toBe(1154);
  }, T);

  it("uses measured airport transfers when the host supplies a routing lookup", async () => {
    const asked: string[] = [];
    configureEngine({ transferMinutes: async (from, to) => { asked.push(`${from.lat.toFixed(2)},${from.lng.toFixed(2)}>${to.lat.toFixed(2)},${to.lng.toFixed(2)}`); return 37; } });
    try {
      const tripId = await newTrip();
      await toDates(tripId);
      await realMode(async () => { await runTasks(tripId, { only: ["strategist"] }); });
      // One lookup per distinct airport/base pair across the proposed shapes, each way.
      expect(asked.some((pair) => pair.startsWith("16.04,108.20>15.88,108.3"))).toBe(true); // DAD -> Hoi An
      expect(asked.length).toBeGreaterThanOrEqual(4);
      expect(new Set(asked).size).toBe(asked.length);
      await runTasks(tripId);
      let v = await view(tripId);
      await act(tripId, { type: "choose", slotId: "route", optionId: optionByTitle(v, primary(v, "options").payload.optionIds, "Central").id });
      await runTasks(tripId);
      for (const slotId of ["flights", "stay:hoi-an", "stay:da-nang"]) {
        v = await view(tripId);
        await act(tripId, { type: "choose", slotId, optionId: primary(v, "options").payload.pickId });
        await runTasks(tripId);
      }
      v = await view(tripId);
      const days = primary(v, "day_plan").payload.days;
      // Lands 10:40, an hour to clear the airport, then the measured 37-minute drive made door to door (x1.2 + 10 = 55).
      expect(days[0]?.items[1]).toMatchObject({ type: "transfer", start: "11:40", end: "12:35" });
      expect(days[0]?.items[1]?.note).toContain("About 55 min from the airport, door to door");
      expect(days[0]?.items[1]?.note).toContain("leave your bags at the stay");
      const last = days[days.length - 1]?.items ?? [];
      expect(last.find((i) => i.id.endsWith("-to-airport"))?.note).toContain("About 55 min door to door, priced as a taxi.");
      expect(last[last.length - 1]).toMatchObject({ type: "departure" });
    } finally {
      configureEngine({ transferMinutes: null });
    }
  }, T);
});
