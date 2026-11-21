import "./setup";
import { afterAll, beforeAll, expect } from "vitest";
import { PRIMARY_TYPES } from "./primary";
import { TripView } from "@trip/protocol";
import type { Action, AgentId, Card, CardPayload, Slot, TripOption } from "@trip/protocol";
import { createDb, engine, queueName, workerApi } from "../src/index";
import type { Db } from "../src/index";
import { fixtureFor, type FixtureOptions } from "./fixtures";

/** Seeded local user (test@trip.local). Every test creates its own trips for this user and removes them afterwards. */
export const USER = "134dbfe0-5dba-47f8-8e70-22c9f95741b1";
export const PROMPT = "Plan a trip for me to Vietnam, 4 nights and 5 days.";

export let db: Db;
const created: string[] = [];
let gate: Awaited<ReturnType<Db["reserve"]>> | null = null;
const SUITE_LOCK = 734921;

beforeAll(async () => {
  db = createDb();
  // Database test files share one user (and so its traveler memory): run them one at a time.
  gate = await db.reserve();
  await gate`select pg_advisory_lock(${SUITE_LOCK})`;
  await db`select pgmq.create(${queueName()})`;
}, 180_000);

afterAll(async () => {
  try {
    if (created.length > 0) await db`delete from trips where id in ${db(created)}`;
    await db`select pgmq.drop_queue(${queueName()})`;
  } finally {
    if (gate) {
      await gate`select pg_advisory_unlock(${SUITE_LOCK})`;
      gate.release();
    }
    await db.end({ timeout: 5 });
  }
}, 60_000);

/** Whether the shared test user already has this traveler memory (another run may have saved it). */
export async function hasMemory(key: string): Promise<boolean> {
  return (await engine.listMemories(db, { userId: USER })).some((m) => m.key === key);
}

export async function newTrip(prompt = PROMPT): Promise<string> {
  const { tripId } = await engine.createTrip(db, { ownerId: USER, prompt });
  created.push(tripId);
  return tripId;
}

export interface TaskRow { id: string; agent: AgentId; slotId: string | null; status: string; key: string; attempt: number; input: unknown }

export async function tasks(tripId: string, status?: string): Promise<TaskRow[]> {
  const rows = await db`select id, agent, slot_id, status, idempotency_key, attempt, input from tasks where trip_id = ${tripId} order by agent, slot_id nulls first, idempotency_key`;
  return rows
    .map((r) => ({ id: r.id as string, agent: r.agent as AgentId, slotId: (r.slot_id as string | null) ?? null, status: r.status as string, key: r.idempotency_key as string, attempt: Number(r.attempt), input: r.input as unknown }))
    .filter((t) => !status || t.status === status);
}

export async function completeOne(task: TaskRow, o: FixtureOptions = {}): Promise<boolean> {
  const claimed = await workerApi.claimTask(db, task.id);
  if (!claimed) return false;
  await workerApi.completeTask(db, { taskId: task.id, output: fixtureFor(claimed.agent, claimed.input, o), usage: { model: "fixture", inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, searches: 0, apiCalls: 1, usd: 0.0001 } });
  return true;
}

/**
 * Inline worker: keeps completing pending tasks (with fixtures) until none match. Returns the agents it ran, in order.
 * `only` limits it to some agents, which is how tests hold a task back to observe waits and speculation.
 */
export async function runTasks(tripId: string, o: { only?: AgentId[]; except?: AgentId[]; fixtures?: FixtureOptions } = {}): Promise<AgentId[]> {
  const ran: AgentId[] = [];
  for (let round = 0; round < 60; round++) {
    const pending = (await tasks(tripId, "pending")).filter((t) => (!o.only || o.only.includes(t.agent)) && !(o.except ?? []).includes(t.agent));
    if (pending.length === 0) return ran;
    for (const t of pending) if (await completeOne(t, o.fixtures)) ran.push(t.agent);
  }
  throw new Error("task runner did not settle");
}

export async function act(tripId: string, action: Action): Promise<number> {
  const r = await engine.dispatch(db, { tripId, userId: USER, action });
  if (!r.ok) throw new Error(`dispatch ${action.type} failed: ${r.error}`);
  return r.seq;
}

export type View = TripView;

/** Fetches the view and checks the invariants that must hold after every step. */
export async function view(tripId: string): Promise<View> {
  const v = await engine.getTripView(db, { tripId, userId: USER });
  if (!v) throw new Error("no view");
  TripView.parse(v);
  expect(openPrimary(v).length, `unanswered primary cards: ${openPrimary(v).map((c) => c.payload.type).join(", ")}`).toBeLessThanOrEqual(1);
  expect(v.feed.filter((c) => c.payload.type === "duel" && c.state === "shown").length).toBeLessThanOrEqual(1);
  expect(v.feed.filter((c) => c.payload.type === "notice" && c.state === "shown" && c.payload.choices.length > 0 && c.payload.choice == null).length).toBeLessThanOrEqual(1);
  // Feed is ordered by shownAt and every referenced option is present.
  const times = v.feed.map((c) => c.shownAt ?? "");
  expect([...times].sort()).toEqual(times);
  for (const c of v.feed) {
    const p = c.payload;
    const ids = p.type === "options" ? [...p.optionIds, p.pickId, ...(p.chosenId ? [p.chosenId] : [])] : p.type === "day_plan" || p.type === "dining" || p.type === "checklist" ? [p.optionId] : [];
    for (const id of ids) expect(v.options[id], `option ${id} referenced by ${p.type} card`).toBeDefined();
  }
  for (const s of v.slots) if (s.decision?.optionId) expect(v.options[s.decision.optionId]).toBeDefined();
  expect(v.budget.total).toBeCloseTo(v.budget.lines.reduce((a, l) => a + l.amount, 0), 2);
  // Every Concierge line obeys the two-sentence rule.
  for (const c of v.feed) if (c.payload.type === "message") expect(c.payload.text.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/).length).toBeLessThanOrEqual(2);
  return v;
}

export const openPrimary = (v: View): Card[] => v.feed.filter((c) => c.state === "shown" && PRIMARY_TYPES.has(c.payload.type));

/** The single unanswered primary card, asserting there is exactly one and that it has the expected type. */
export function primary<T extends CardPayload["type"]>(v: View, type: T): Card & { payload: Extract<CardPayload, { type: T }> } {
  const open = openPrimary(v);
  expect(open.map((c) => c.payload.type)).toEqual([type]);
  return open[0] as Card & { payload: Extract<CardPayload, { type: T }> };
}

export const slotOf = (v: View, slotId: string): Slot => {
  const s = v.slots.find((x) => x.slotId === slotId);
  if (!s) throw new Error(`no slot ${slotId}`);
  return s;
};
export const statuses = (v: View): Record<string, string> => Object.fromEntries(v.slots.map((s) => [s.slotId, s.status]));
export const types = (v: View): string[] => v.feed.map((c) => c.payload.type);
export const lastOf = <T extends CardPayload["type"]>(v: View, type: T): (Card & { payload: Extract<CardPayload, { type: T }> }) | undefined =>
  [...v.feed].reverse().find((c) => c.payload.type === type) as (Card & { payload: Extract<CardPayload, { type: T }> }) | undefined;
export const optionByTitle = (v: View, cardOptionIds: string[], needle: string): TripOption => {
  const o = cardOptionIds.map((id) => v.options[id]).find((x) => x && x.title.toLowerCase().includes(needle.toLowerCase()));
  if (!o) throw new Error(`no option matching "${needle}"`);
  return o;
};

export async function events(tripId: string): Promise<{ seq: number; type: string; payload: Record<string, unknown> }[]> {
  const rows = await db`select seq, type, payload from trip_events where trip_id = ${tripId} order by seq`;
  return rows.map((r) => ({ seq: Number(r.seq), type: r.type as string, payload: r.payload as Record<string, unknown> }));
}

/** Drives a fresh trip to the point where dates are answered and the brief is decided. */
export async function toDates(tripId: string, dates = "2027-02-22..2027-02-26"): Promise<void> {
  await runTasks(tripId, { only: ["intake"] });
  const v = await view(tripId);
  await act(tripId, { type: "answer", cardId: primary(v, "ask").id, answers: { dates } });
}

/**
 * Guided journey on fixtures up to (and including) both stays decided: dates, central route, best-fit flights,
 * best-fit stays. Returns the view at that point.
 */
export async function toStaysDecided(tripId: string): Promise<View> {
  await toDates(tripId);
  await runTasks(tripId);
  let v = await view(tripId);
  const route = primary(v, "options");
  await act(tripId, { type: "choose", slotId: "route", optionId: optionByTitle(v, route.payload.optionIds, "Central").id });
  await runTasks(tripId);
  for (const slotId of ["flights", "stay:hoi-an", "stay:da-nang"]) {
    v = await view(tripId);
    const card = primary(v, "options");
    expect(card.payload.slotId).toBe(slotId);
    await act(tripId, { type: "choose", slotId, optionId: card.payload.pickId });
    await runTasks(tripId);
  }
  return view(tripId);
}

/**
 * A decided day plan (or dining list) that an upstream change reshaped is never swapped silently: it comes back for
 * a yes. Accepts whatever came back and lets the tasks settle again. Returns how many cards were accepted.
 */
export async function acceptReshaped(tripId: string, run: () => Promise<unknown>): Promise<string[]> {
  const accepted: string[] = [];
  for (let i = 0; i < 4; i++) {
    const v = await engine.getTripView(db, { tripId, userId: USER });
    const card = v ? openPrimary(v)[0] : undefined;
    if (!card || (card.payload.type !== "day_plan" && card.payload.type !== "dining")) break;
    accepted.push(card.payload.type);
    const r = await engine.dispatch(db, { tripId, userId: USER, action: { type: "accept", cardId: card.id } });
    expect(r.ok).toBe(true);
    await run();
  }
  return accepted;
}
