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
      if (ask?.payload.type === "ask") await act(tripId, { type: "answer", cardId: ask.id, answers: Object.fromEntries(ask.payload.questions.filter((q) => q.answer == null).map((q) => [q.id, q.id === "dates" ? "2027-02-22..2027-02-26" : q.id === "origin" ? "BOM" : q.id === "budget" ? "skip" : "4"])) });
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

describe("asking for the budget", () => {
  /** Completes the intake with the fixture's brief changed as given (origin removed, a stated budget, ...). */
  async function intakeWith(tripId: string, change: (out: ReturnType<typeof intakeFixture>) => ReturnType<typeof intakeFixture>): Promise<void> {
    const task = (await tasks(tripId, "pending")).find((t) => t.agent === "intake")!;
    await workerApi.claimTask(db, task.id);
    await workerApi.completeTask(db, { taskId: task.id, output: change(intakeFixture()) });
  }

  it("with the origin missing asks origin and dates first, then the budget alone, before the route card; the answer sets level and cap", async () => {
    const tripId = await newTrip();
    await intakeWith(tripId, (out) => {
      const { origin: _origin, ...patch } = out.briefPatch as Record<string, unknown>;
      return { ...out, briefPatch: patch, assumptions: out.assumptions.filter((a) => a.field !== "origin"), blockers: ["dates", "origin"] };
    });
    let v = await view(tripId);
    const first = primary(v, "ask");
    expect(first.payload.questions.map((q) => q.id).sort()).toEqual(["dates", "origin"]);
    await act(tripId, { type: "answer", cardId: first.id, answers: { dates: "2027-02-22..2027-02-26", origin: "JFK" } });
    v = await view(tripId);
    expect(slotOf(v, "brief").status).toBe("decided");
    const second = primary(v, "ask");
    expect(second.payload.questions.map((q) => q.id)).toEqual(["budget"]);
    expect(second.payload.questions[0]?.prompt).toMatch(/whole trip/);
    // Research is not held up by it: the strategist is already out.
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toContain("strategist");
    await runTasks(tripId, { only: ["strategist"] });
    // Searches priced by the budget wait for the answer rather than being redone after it.
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).not.toContain("stay_scout");
    v = await view(tripId);
    expect(openPrimary(v).map((c) => c.payload.type)).toEqual(["ask"]);

    await act(tripId, { type: "answer", cardId: second.id, answers: { budget: second.payload.questions[0]!.chips[0]!.value } });
    v = await view(tripId);
    expect(v.trip.brief.budget).toMatchObject({ level: "low", cap: 1700 });
    expect(v.trip.brief.assumptions.find((a) => a.field === "budget")).toMatchObject({ label: "Under $1,700", source: "stated" });
    expect(v.budget.cap).toBe(1700);
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toContain("stay_scout");
    expect(openPrimary(v).map((c) => c.payload.type)).toEqual(["options"]);
    // Asked once: nothing brings the question back.
    expect(v.feed.filter((c) => c.payload.type === "ask" && c.state === "shown")).toHaveLength(0);
  }, T);

  it("is not asked when the request already states a budget, and a free amount is read as the whole trip's cap", async () => {
    const stated = await newTrip("Vietnam on a budget, 4 nights");
    await intakeWith(stated, (out) => ({ ...out, assumptions: out.assumptions.map((a) => (a.field === "budget" ? { ...a, label: "Low budget", source: "stated" as const, confidence: 0.85 } : a)) }));
    const v1 = await view(stated);
    expect(primary(v1, "ask").payload.questions.map((q) => q.id)).toEqual(["dates"]);

    const tripId = await newTrip();
    await runTasks(tripId, { only: ["intake"] });
    const ask = primary(await view(tripId), "ask");
    await act(tripId, { type: "answer", cardId: ask.id, answers: { dates: "2027-02-22..2027-02-26", budget: "$2,400" } });
    const v = await view(tripId);
    expect(v.trip.brief.budget).toMatchObject({ level: "mid", cap: 2400 });
    expect(v.trip.brief.assumptions.find((a) => a.field === "budget")?.label).toBe("Under $2,400");
    const bad = await engine.dispatch(db, { tripId: await newTrip(), userId: USER, action: { type: "answer", cardId: ask.id, answers: { budget: "cheap" } } });
    expect(bad.ok).toBe(false);
  }, T);

  it("answering only the dates closes the card and leaves the budget as assumed; express never waits on it", async () => {
    const tripId = await newTrip();
    await toDates(tripId);
    let v = await view(tripId);
    expect(v.feed.filter((c) => c.payload.type === "ask" && c.state === "shown")).toHaveLength(0);
    expect(v.trip.brief.assumptions.find((a) => a.field === "budget")).toMatchObject({ label: "Mid budget", source: "default" });

    const other = await newTrip("Vietnam, Feb 22 to 26 2027, flying from JFK");
    await intakeWith(other, (out) => ({ ...out, briefPatch: { ...out.briefPatch, dates: { start: "2027-02-22", end: "2027-02-26" } }, blockers: [] }));
    v = await view(other);
    expect(primary(v, "ask").payload.questions.map((q) => q.id)).toEqual(["budget"]);
    await act(other, { type: "express" });
    v = await view(other);
    expect(v.feed.filter((c) => c.payload.type === "ask" && c.state === "shown")).toHaveLength(0);
  }, T);
});

describe("refining the days by operation", () => {
  /** A fixture journey up to an accepted day plan. */
  async function toDaysDecided(tripId: string): Promise<void> {
    const v = await toStaysDecided(tripId);
    for (const c of v.feed) if (c.payload.type === "notice" && c.state === "shown" && c.payload.choices.length > 0 && c.payload.choice == null) await act(tripId, { type: "notice_choice", cardId: c.id, choice: "keep" });
    await runTasks(tripId);
    expect(await acceptOpen(tripId, [])).toBe("day_plan");
  }
  const plan = async (tripId: string) => {
    let v = await view(tripId);
    // A request that could not be carried out in full is never applied quietly: the traveler acknowledges what was
    // not done ("keep the plan as it is") and takes the plan again, after which nothing blocks the lock.
    if (slotOf(v, "days").status !== "decided") {
      expect((v.unmet ?? []).length).toBeGreaterThan(0);
      const card = primary(v, "day_plan");
      expect(card.payload.unmet?.length).toBeGreaterThan(0);
      for (const c of v.feed) if (c.payload.type === "notice" && c.state === "shown" && c.payload.choices.some((x) => x.value === "keep") && c.payload.choice == null) await act(tripId, { type: "notice_choice", cardId: c.id, choice: "keep" });
      await act(tripId, { type: "accept", cardId: card.id });
      await runTasks(tripId);
      v = await view(tripId);
      expect(v.unmet ?? []).toHaveLength(0);
    }
    const o = v.options[slotOf(v, "days").decision?.optionId ?? ""];
    if (o?.data.kind !== "days") throw new Error("no decided day plan");
    return { v, days: o.data.days };
  };
  const said = (v: Awaited<ReturnType<typeof view>>): string => v.feed.filter((c) => c.payload.type === "message").map((c) => (c.payload.type === "message" ? c.payload.text : "")).join("\n");

  it("looks up something asked for by name that was not researched, and says so plainly when it cannot be found", async () => {
    const tripId = await newTrip();
    await toDaysDecided(tripId);
    await act(tripId, { type: "refine", slotId: "days", text: "add the Precious Heritage museum to day 2" });
    // One look-up for one base, before the Composer is asked anything.
    let pending = await tasks(tripId, "pending");
    expect(pending.map((t) => t.agent)).toEqual(["experience_curator"]);
    expect((pending[0]!.input as { find?: { name: string; baseId: string } }).find).toMatchObject({ name: "Precious Heritage museum", baseId: "hoi-an" });
    await runTasks(tripId); // the fixture curator knows no such place
    let p = await plan(tripId);
    expect(slotOf(p.v, "days").status).toBe("decided");
    expect(said(p.v)).toMatch(/I looked for Precious Heritage museum in Hoi An and could not find it/);
    for (const c of p.v.feed) if (c.payload.type === "notice" && c.state === "shown" && c.payload.choices.length > 0 && c.payload.choice == null) await act(tripId, { type: "notice_choice", cardId: c.id, choice: "keep" });

    // Found this time: it joins the pool and lands on the day that was asked for.
    await act(tripId, { type: "refine", slotId: "days", text: "add the Precious Heritage museum to day 2" });
    pending = await tasks(tripId, "pending");
    const find = pending.find((t) => t.agent === "experience_curator")!;
    const known = (find.input as { find: { known: unknown[] } }).find.known;
    await workerApi.claimTask(db, find.id);
    await workerApi.completeTask(db, { taskId: find.id, output: { activities: [...known, { id: "hoi-an-precious-heritage", baseId: "hoi-an", placeId: null, name: "Precious Heritage Art Gallery Museum", blurb: "Portraits of Vietnam's ethnic groups.", lat: 15.8779, lng: 108.3335, durationMin: 60, bestTime: "any", priority: 0.9, energy: 0.2, indoor: true, sources: [{ url: "https://example.org/precious", title: "Precious Heritage", retrievedAt: "2026-11-21T00:00:00Z" }] }] } });
    await runTasks(tripId);
    p = await plan(tripId);
    expect(p.days.find((d) => d.index === 1)?.items.some((i) => i.activityId === "hoi-an-precious-heritage")).toBe(true);
  }, T);

  it("starts later, ends earlier and gives a stop more time, each checked against the plan that came back", async () => {
    const tripId = await newTrip();
    await toDaysDecided(tripId);
    const before = await plan(tripId);
    const mySon = before.days.flatMap((d) => d.items).find((i) => i.activityId === "my-son");
    await act(tripId, { type: "refine", slotId: "days", text: "No early mornings please. Earlier nights too." });
    expect((await tasks(tripId, "pending")).map((t) => t.agent)).toEqual(["composer"]);
    await runTasks(tripId);
    const after = await plan(tripId);
    const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const told = said(after.v);
    for (const d of after.days) {
      const stops = d.items.filter((i) => i.type === "activity" || i.type === "anchor");
      const first = stops[0];
      if (first && !d.items.some((i) => i.type === "arrival" || i.type === "departure") && toMin(first.start) < 600) expect(told, `day ${d.index + 1} starts at ${first.start}`).toContain(`day ${d.index + 1} still starts at ${first.start}`);
      for (const i of stops) if (toMin(i.end) > 20 * 60 + 30) expect(told, `${i.title} ends ${i.end}`).toContain(`${i.title} on day ${d.index + 1} still runs to ${i.end}`);
    }
    if (mySon) {
      await act(tripId, { type: "refine", slotId: "days", text: "more time at My Son" });
      await runTasks(tripId);
      const longer = await plan(tripId);
      const now = longer.days.flatMap((d) => d.items).find((i) => i.activityId === "my-son");
      const grew = !!now && toMin(now.end) - toMin(now.start) > toMin(mySon.end) - toMin(mySon.start);
      expect(grew || /My Son[^.]*(could not be given more time|no longer fits?|not on the plan)/.test(said(longer.v)), said(longer.v).split("\n").slice(-3).join(" | ")).toBe(true);
    }
  }, T);
});

describe("measured travel between a day's stops", () => {
  it("asks the host for one matrix per day when the Composer finishes, stores the pairs and re-times the same stops with them", async () => {
    const { forgetTravel } = await import("../src/algos/geo");
    const calls: number[] = [];
    const was = process.env.MOCK_AGENTS;
    process.env.MOCK_AGENTS = "false";
    // Every measured pair takes 47 minutes: recognisable in the plan that comes back.
    configureEngine({ dayTravel: async (points) => { calls.push(points.length); return points.map((_, i) => points.map((__, j) => (i === j ? 0 : 47))); } });
    try {
      const tripId = await newTrip();
      const v0 = await toStaysDecided(tripId);
      for (const c of v0.feed) if (c.payload.type === "notice" && c.state === "shown" && c.payload.choices.length > 0 && c.payload.choice == null) await act(tripId, { type: "notice_choice", cardId: c.id, choice: "keep" });
      await runTasks(tripId);
      expect(calls.length).toBeGreaterThan(0);
      expect(Math.max(...calls)).toBeLessThanOrEqual(8);
      const rows = await db`select next_action->'travel' as travel from trips where id = ${tripId}`;
      const travel = rows[0]?.travel as Record<string, number>;
      expect(Object.keys(travel).length).toBeGreaterThan(1);
      expect(new Set(Object.values(travel))).toEqual(new Set([47]));
      const v = await view(tripId);
      const card = v.feed.find((c) => c.payload.type === "day_plan");
      const legs = card?.payload.type === "day_plan" ? card.payload.days.flatMap((d) => d.items).map((i) => i.travelMinFromPrev) : [];
      // 47 minutes kerb to kerb is 58 door to door.
      expect(legs).toContain(58);
    } finally {
      configureEngine({ dayTravel: null });
      if (was === undefined) delete process.env.MOCK_AGENTS; else process.env.MOCK_AGENTS = was;
      forgetTravel();
    }
  }, T);
});
