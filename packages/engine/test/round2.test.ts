import { describe, expect, it } from "vitest";
import { configureEngine, earlyReply, engine, recoverOrphanedTasks, workerApi } from "../src/index";
import { intake as intakeFixture } from "./fixtures";
import { toDates } from "./helpers";
import { USER, act, db, events, newTrip, openPrimary, primary, runTasks, slotOf, tasks, toStaysDecided, view } from "./helpers";

const T = 30_000;

/** Fails every pending task of one agent for good (as after its retries). */
async function failAll(tripId: string, agent: string): Promise<number> {
  let n = 0;
  for (const t of (await tasks(tripId, "pending")).filter((x) => x.agent === agent)) {
    await workerApi.claimTask(db, t.id);
    await workerApi.failTask(db, { taskId: t.id, error: "food_scout: timed out after 90000 ms", retryable: false });
    n++;
  }
  return n;
}

/** Accepts whatever single primary card is open (day plan, dining, checklist), then lets the tasks settle. */
async function acceptOpen(tripId: string, except: string[]): Promise<string | null> {
  const v = await view(tripId);
  const card = openPrimary(v)[0];
  if (!card || card.payload.type === "review" || card.payload.type === "options") return null;
  await act(tripId, { type: "accept", cardId: card.id });
  await runTasks(tripId, { except });
  return card.payload.type;
}

describe("dining that could not be researched", () => {
  it("is said out loud with a retry, and the trip does not lock without the traveler's word", async () => {
    const tripId = await newTrip();
    let v = await toStaysDecided(tripId);
    // One question at a time: the long-haul heads-up is answered before anything else can ask.
    for (const c of v.feed) if (c.payload.type === "notice" && c.state === "shown" && c.payload.choices.length > 0 && c.payload.choice == null) await act(tripId, { type: "notice_choice", cardId: c.id, choice: "keep" });
    await runTasks(tripId, { except: ["food_scout"] });
    // Day plan accepted; the Food Scout fails for good.
    expect(await acceptOpen(tripId, ["food_scout"])).toBe("day_plan");
    // (A first list may already be on offer; asking for another one sends the Food Scout out again.)
    if ((await tasks(tripId, "pending")).every((t) => t.agent !== "food_scout")) await act(tripId, { type: "refine", slotId: "dining", text: "more street food" });
    expect(await failAll(tripId, "food_scout")).toBeGreaterThan(0);
    await runTasks(tripId, { except: ["food_scout"] });
    v = await view(tripId);
    expect(slotOf(v, "dining").status).toBe("failed");
    const notice = v.feed.filter((c) => c.payload.type === "notice").map((c) => c as typeof c & { payload: Extract<typeof c.payload, { type: "notice" }> }).find((c) => /dining/i.test(c.payload.title));
    expect(notice, `notices shown: ${v.feed.filter((c) => c.payload.type === "notice").map((c) => (c.payload.type === "notice" ? `${c.payload.title}[${c.state}]` : "")).join(", ")}`).toBeDefined();
    expect(notice?.payload.choices.map((c) => c.value)).toEqual(["retry", "skip"]);

    // Everything else gets decided, and still no review: the missing meals are waiting for an answer.
    for (let i = 0; i < 3; i++) if (!(await acceptOpen(tripId, ["food_scout"]))) break;
    v = await view(tripId);
    expect(slotOf(v, "logistics").status).toBe("decided");
    expect(slotOf(v, "review").status).toBe("empty");
    expect(v.feed.some((c) => c.payload.type === "review")).toBe(false);
    expect((await engine.dispatch(db, { tripId, userId: USER, action: { type: "lock" } })).ok).toBe(false);

    // "Try again" searches afresh, and with places to eat the trip can be reviewed and locked.
    await act(tripId, { type: "notice_choice", cardId: notice!.id, choice: "retry" });
    await runTasks(tripId);
    v = await view(tripId);
    const dining = primary(v, "dining");
    expect(dining.payload.picks.length).toBeGreaterThan(0);
    await act(tripId, { type: "accept", cardId: dining.id });
    await runTasks(tripId);
    v = await view(tripId);
    expect(primary(v, "review").payload.canLock).toBe(true);
  }, T);
});

describe("the locked snapshot", () => {
  it("is stored without the calendar text, which is rebuilt when the shared dossier is read", async () => {
    const tripId = await newTrip();
    await toStaysDecided(tripId);
    await runTasks(tripId);
    for (let i = 0; i < 4; i++) if (!(await acceptOpen(tripId, []))) break;
    let v = await view(tripId);
    expect(primary(v, "review").payload.canLock).toBe(true);
    await act(tripId, { type: "lock" });
    v = await view(tripId);
    expect(v.trip.status).toBe("ready");
    const locked = (await events(tripId)).filter((e) => e.type === "trip.locked").pop();
    const stored = (locked?.payload as { dossier?: { ics?: string; days?: unknown[] } }).dossier;
    expect(stored?.ics).toBe("");
    expect(stored?.days?.length).toBeGreaterThan(0);
    const shared = await engine.getSharedDossier(db, { shareToken: v.trip.shareToken ?? "" });
    expect(shared?.ics.startsWith("BEGIN:VCALENDAR")).toBe(true);
    expect((shared?.ics.match(/BEGIN:VEVENT/g) ?? []).length).toBeGreaterThan(5);
    const own = await engine.getDossier(db, { tripId, userId: USER });
    expect(shared?.ics).toBe(own?.ics);
  }, T);
});

describe("home-currency display", () => {
  it("adds a display rate to the budget once the host has looked one up, and never changes the amounts", async () => {
    const asked: string[] = [];
    configureEngine({ fxRate: async (from, to) => { asked.push(`${from}>${to}`); return to === "INR" ? 84.5 : null; } });
    try {
      const tripId = await newTrip();
      await runTasks(tripId, { only: ["intake"] });
      let v = await view(tripId);
      const ask = openPrimary(v)[0];
      if (ask?.payload.type === "ask") await act(tripId, { type: "answer", cardId: ask.id, answers: Object.fromEntries(ask.payload.questions.filter((q) => q.answer == null).map((q) => [q.id, q.id === "dates" ? "2027-02-22..2027-02-26" : q.id === "origin" ? "BOM" : "4"])) });
      // The traveler flies from Mumbai: rupees are their currency.
      await act(tripId, { type: "edit_brief", patch: { origin: { city: "Mumbai", airport: "BOM" } }, confirmed: true });
      v = await view(tripId);
      expect(v.trip.brief.budget.displayCurrency).toBe("INR");
      // The rate is fetched with the change itself: no task has to finish first.
      expect(asked).toContain("USD>INR");
      expect(v.budget.display).toMatchObject({ currency: "INR", rate: 84.5 });
      await runTasks(tripId, { only: ["strategist"] });
      v = await view(tripId);
      expect(v.budget.currency).toBe("USD");
      expect(v.budget.display).toMatchObject({ currency: "INR", rate: 84.5 });
      expect(Date.parse(v.budget.display?.asOf ?? "")).toBeGreaterThan(0);
      // Looked up once per trip, not on every task.
      await runTasks(tripId);
      expect(asked.filter((a) => a === "USD>INR")).toHaveLength(1);
    } finally {
      configureEngine({ fxRate: null });
    }
  }, T);
});

describe("the first reply", () => {
  it("is shown while the intake is still writing the brief, once, and is not repeated when the brief arrives", async () => {
    const tripId = await newTrip();
    const intake = (await tasks(tripId, "pending")).find((t) => t.agent === "intake")!;
    // Not before the task is running, and never for another agent's task.
    await earlyReply(db, intake.id, "Vietnam in four nights, great call.");
    expect((await view(tripId)).feed.filter((c) => c.payload.type === "message")).toHaveLength(0);
    await workerApi.claimTask(db, intake.id);
    await earlyReply(db, intake.id, "Vietnam in four nights, great call. I'm sketching a few ways to do it.");
    await earlyReply(db, intake.id, "A second early reply is ignored.");
    let v = await view(tripId);
    const said = v.feed.filter((c) => c.payload.type === "message");
    expect(said.map((c) => (c.payload.type === "message" ? c.payload.text : ""))).toEqual(["Vietnam in four nights, great call. I'm sketching a few ways to do it."]);
    expect(v.feed.some((c) => c.payload.type === "ask")).toBe(false); // the brief is not there yet
    await workerApi.completeTask(db, { taskId: intake.id, output: intakeFixture() });
    v = await view(tripId);
    expect(v.feed.filter((c) => c.payload.type === "message")).toHaveLength(1); // the finished intake does not say it again
    expect(v.feed.some((c) => c.payload.type === "ask")).toBe(true);
  }, T);
});

describe("the currency prices are shown in", () => {
  const rates: Record<string, number> = { INR: 84.5, EUR: 0.92, GBP: 0.76 };

  it("is the traveler's to choose: an explicit choice is kept, null means the trip's own currency, and nothing is re-researched", async () => {
    const asked: string[] = [];
    configureEngine({ fxRate: async (from, to) => { asked.push(`${from}>${to}`); return rates[to] ?? null; } });
    try {
      const tripId = await newTrip();
      await toDates(tripId);
      await act(tripId, { type: "edit_brief", patch: { origin: { city: "Mumbai", airport: "BOM" } }, confirmed: true });
      await runTasks(tripId);
      let v = await view(tripId);
      expect(v.trip.brief.budget.displayCurrency).toBe("INR"); // derived from where they fly from
      const before = { tasks: (await tasks(tripId)).length, statuses: v.slots.map((x) => `${x.slotId}=${x.status}`).join(","), gates: v.feed.filter((c) => c.payload.type === "gate").length };

      // Euros, please.
      await act(tripId, { type: "edit_brief", patch: { budget: { displayCurrency: "eur" } }, confirmed: false });
      v = await view(tripId);
      expect(v.trip.brief.budget.displayCurrency).toBe("EUR");
      expect(v.budget.display).toMatchObject({ currency: "EUR", rate: 0.92 });
      expect(asked).toContain("USD>EUR");
      expect(v.budget.currency).toBe("USD");
      // It is not an edit of the trip: no gate, no new task, no slot changes state.
      expect({ tasks: (await tasks(tripId)).length, statuses: v.slots.map((x) => `${x.slotId}=${x.status}`).join(","), gates: v.feed.filter((c) => c.payload.type === "gate").length }).toEqual(before);

      // The choice survives edits that would otherwise derive it again (a new home airport).
      await act(tripId, { type: "edit_brief", patch: { origin: { city: "London", airport: "LHR" } }, confirmed: true });
      await runTasks(tripId);
      v = await view(tripId);
      expect(v.trip.brief.budget.displayCurrency).toBe("EUR");

      // "Show it in dollars": an explicit null is a choice too, and is not replaced by the home currency.
      await act(tripId, { type: "edit_brief", patch: { budget: { displayCurrency: null } }, confirmed: false });
      v = await view(tripId);
      expect(v.trip.brief.budget.displayCurrency ?? null).toBeNull();
      expect(v.budget.display ?? null).toBeNull();
      await act(tripId, { type: "edit_brief", patch: { origin: { city: "Mumbai", airport: "BOM" } }, confirmed: true });
      v = await view(tripId);
      expect(v.trip.brief.budget.displayCurrency ?? null).toBeNull();

      // Not a currency: refused, nothing changes.
      await expect(act(tripId, { type: "edit_brief", patch: { budget: { displayCurrency: "euros" } }, confirmed: false })).rejects.toThrow();
    } finally {
      configureEngine({ fxRate: null });
    }
  }, T);

  it("changes on a locked trip without an amendment, and the shared dossier follows", async () => {
    configureEngine({ fxRate: async (_from, to) => rates[to] ?? null });
    try {
      const tripId = await newTrip();
      await toStaysDecided(tripId);
      await runTasks(tripId);
      for (let i = 0; i < 4; i++) if (!(await acceptOpen(tripId, []))) break;
      await act(tripId, { type: "lock" });
      let v = await view(tripId);
      expect(v.trip.status).toBe("ready");
      const version = v.trip.version;
      const seen = (await events(tripId)).length;
      const taskCount = (await tasks(tripId)).length;

      await act(tripId, { type: "edit_brief", patch: { budget: { displayCurrency: "GBP" } }, confirmed: false });
      v = await view(tripId);
      expect(v.trip.status).toBe("ready");
      expect(v.trip.amending).toBeFalsy();
      expect(v.trip.version).toBe(version);
      expect(v.budget.display).toMatchObject({ currency: "GBP", rate: 0.76 });
      expect((await tasks(tripId)).length).toBe(taskCount);
      const since = (await events(tripId)).slice(seen).map((e) => e.type);
      expect(since).toContain("brief.updated");
      expect(since.some((t) => t.startsWith("slot.") || t === "trip.amending" || t === "task.created")).toBe(false);
      // The share page shows the locked plan in the currency chosen today.
      const shared = await engine.getSharedDossier(db, { shareToken: v.trip.shareToken ?? "" });
      expect(shared?.budget.display).toMatchObject({ currency: "GBP", rate: 0.76 });
      expect(shared?.budget.total).toBe(v.budget.total);
    } finally {
      configureEngine({ fxRate: null });
    }
  }, T);

  it("looks the rate up again when it is more than twelve hours old", async () => {
    const { fxNeeded, displayOf } = await import("../src/fx");
    const now = Date.parse("2026-11-21T12:00:00Z");
    const budget = { currency: "USD", displayCurrency: "EUR" };
    expect(fxNeeded(budget, null, now)).toEqual({ base: "USD", want: "EUR" });
    expect(fxNeeded(budget, { currency: "EUR", rate: 0.92, asOf: "2026-11-21T03:00:00Z" }, now)).toBeNull();
    expect(fxNeeded(budget, { currency: "EUR", rate: 0.92, asOf: "2026-11-20T23:00:00Z" }, now)).toEqual({ base: "USD", want: "EUR" });
    expect(fxNeeded(budget, { currency: "INR", rate: 84.5, asOf: "2026-11-21T11:00:00Z" }, now)).toEqual({ base: "USD", want: "EUR" });
    expect(fxNeeded({ currency: "USD", displayCurrency: null }, null, now)).toBeNull();
    expect(fxNeeded({ currency: "USD", displayCurrency: "USD" }, null, now)).toBeNull();
    // A rate for another currency is never shown under this one's name.
    expect(displayOf(budget, { currency: "INR", rate: 84.5, asOf: "2026-11-21T11:00:00Z" })).toBeNull();
    expect(displayOf(budget, { currency: "EUR", rate: 0.92, asOf: "2026-11-21T11:00:00Z" })).toEqual({ currency: "EUR", rate: 0.92, asOf: "2026-11-21T11:00:00Z" });
  });
});

describe("a refine that asks for closer", () => {
  it("never answers with a place further away: a nearer pick, or the earlier one kept with the plain reason", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    await runTasks(tripId);
    let v = await view(tripId);
    for (const c of v.feed) if (c.payload.type === "notice" && c.state === "shown" && c.payload.choices.length > 0 && c.payload.choice == null) await act(tripId, { type: "notice_choice", cardId: c.id, choice: "keep" });
    v = await view(tripId);
    const route = primary(v, "options");
    await act(tripId, { type: "choose", slotId: "route", optionId: route.payload.pickId });
    await runTasks(tripId);
    v = await view(tripId);
    const flights = primary(v, "options");
    await act(tripId, { type: "choose", slotId: "flights", optionId: flights.payload.pickId });
    await runTasks(tripId);
    v = await view(tripId);
    const stays = primary(v, "options");
    expect(stays.payload.slotId.startsWith("stay:")).toBe(true);
    const first = v.options[stays.payload.pickId]!;
    const walk = first.data.kind === "stay" ? first.data.walkMinToCenter : null;
    await act(tripId, { type: "refine", slotId: stays.payload.slotId, text: "closer to the centre" });
    await runTasks(tripId);
    v = await view(tripId);
    const again = primary(v, "options");
    const pick = v.options[again.payload.pickId]!;
    expect(pick.data.kind).toBe("stay");
    if (pick.data.kind !== "stay" || first.data.kind !== "stay") return;
    if (pick.data.name === first.data.name) {
      // The fresh search found nothing nearer: the same place stays the recommendation, with the plain reason.
      expect(again.payload.because).toContain("Still the closest");
    } else {
      // The fresh search found something nearer (it may be a place the first card did not show): the pick really is nearer.
      expect(pick.data.walkMinToCenter ?? 999).toBeLessThan(walk ?? 999);
    }
    // Either way the answer to "closer" is never a place further away.
    expect(pick.data.walkMinToCenter ?? 0).toBeLessThanOrEqual(walk ?? 999);

    // Asked again of the nearest place there is, the answer is that same place, said plainly.
    for (let round = 0; round < 4; round++) {
      const before = primary(await view(tripId), "options");
      const was = (await view(tripId)).options[before.payload.pickId]!;
      await act(tripId, { type: "refine", slotId: before.payload.slotId, text: "closer to the centre" });
      await runTasks(tripId);
      const after = await view(tripId);
      const card = primary(after, "options");
      const now = after.options[card.payload.pickId]!;
      if (was.data.kind !== "stay" || now.data.kind !== "stay") throw new Error("expected stays");
      expect(now.data.walkMinToCenter ?? 0).toBeLessThanOrEqual(was.data.walkMinToCenter ?? 999);
      if (now.data.name === was.data.name) {
        expect(card.payload.because).toContain("Still the closest");
        return;
      }
    }
    throw new Error("the nearest stay was never reached");
  }, T);
});

describe("recovering tasks a dead worker left running", () => {
  it("takes only the tasks of this worker's own queue", async () => {
    const tripId = await newTrip();
    const task = (await tasks(tripId, "pending")).find((t) => t.agent === "intake");
    expect(task).toBeDefined();
    const mine = process.env.AGENT_TASKS_QUEUE;
    const status = async (): Promise<string> => String((await db`select status from tasks where id = ${task!.id}`)[0]?.status);
    try {
      // Claimed by a worker on this queue, which then died: no heartbeat for ten minutes.
      expect(await workerApi.claimTask(db, task!.id)).not.toBeNull();
      await db`update tasks set heartbeat_at = now() - interval '10 minutes', started_at = now() - interval '10 minutes' where id = ${task!.id}`;
      expect(String((await db`select queue from tasks where id = ${task!.id}`)[0]?.queue)).toBe(mine || "agent_tasks");

      // A worker on another queue starts up (a mock or end-to-end stack): the task is not its to take.
      process.env.AGENT_TASKS_QUEUE = "agent_tasks_someone_else";
      expect(await recoverOrphanedTasks(db)).toBe(0);
      expect(await status()).toBe("running");

      // A worker on the task's own queue starts up: it goes back to pending without costing an attempt.
      if (mine === undefined) delete process.env.AGENT_TASKS_QUEUE; else process.env.AGENT_TASKS_QUEUE = mine;
      expect(await recoverOrphanedTasks(db)).toBeGreaterThanOrEqual(1);
      expect(await status()).toBe("pending");
      expect(Number((await db`select attempt from tasks where id = ${task!.id}`)[0]?.attempt)).toBe(0);
    } finally {
      if (mine === undefined) delete process.env.AGENT_TASKS_QUEUE; else process.env.AGENT_TASKS_QUEUE = mine;
    }
  }, T);
});

describe("locking over the budget", () => {
  it("asks first, shows where the money could come from, and locks only when the traveler says so", async () => {
    const tripId = await newTrip();
    await runTasks(tripId, { only: ["intake"] });
    // A budget well under what this trip costs.
    await act(tripId, { type: "edit_brief", patch: { budget: { cap: 1000 } }, confirmed: true });
    await toStaysDecided(tripId);
    await runTasks(tripId);
    for (let i = 0; i < 4; i++) if (!(await acceptOpen(tripId, []))) break;
    let v = await view(tripId);
    expect(primary(v, "review").payload.canLock).toBe(true);
    expect(v.budget.total).toBeGreaterThan(1050);

    await act(tripId, { type: "lock" });
    v = await view(tripId);
    expect(v.trip.status).not.toBe("ready");
    const gate = v.feed.filter((c) => c.payload.type === "gate" && c.state === "shown").pop()!;
    if (gate.payload.type !== "gate") throw new Error("expected a gate");
    expect(gate.payload.gate).toBe("lock");
    expect(gate.payload.title).toMatch(/^This plan is \$[\d,]+ over your \$1,000 budget$/);
    expect(gate.payload.confirmLabel).toBe("Lock anyway");
    expect(gate.payload.cancelLabel).toBe("Show me savings");

    // "Show me savings": the three biggest swaps from what was already researched, and nothing is locked.
    await act(tripId, { type: "gate", cardId: gate.id, accept: false });
    v = await view(tripId);
    expect(v.trip.status).not.toBe("ready");
    const said = v.feed.filter((c) => c.payload.type === "message").map((c) => (c.payload.type === "message" ? c.payload.text : ""));
    expect(said.some((text) => /^Where the money could come from: .*saves about \$\d/.test(text))).toBe(true);

    // Asked again, and this time "lock anyway".
    await act(tripId, { type: "lock" });
    v = await view(tripId);
    const again = v.feed.filter((c) => c.payload.type === "gate" && c.state === "shown").pop()!;
    await act(tripId, { type: "gate", cardId: again.id, accept: true });
    await runTasks(tripId);
    v = await view(tripId);
    expect(v.trip.status).toBe("ready");
  }, T);
});
