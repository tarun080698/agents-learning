import { engine, type Db } from "@trip/engine";
import type { Dossier, TripView } from "@trip/protocol";
import type { Persona } from "./personas";
import { summarize, type JourneyResult, type SeenCard, type Step, type Timeline } from "./traveler";

/**
 * A trip somebody else planned (through the UI), read back from its own record so the same checks and the same judge
 * can read it: the final view and dossier, the cards the traveler was shown and when, and every action they took.
 * Nothing is created or changed.
 */

interface EventRow { type: string; payload: Record<string, unknown>; created_at: Date }

const kindOf = (slotId: string): string => (slotId.startsWith("stay:") ? "stay" : slotId);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));

/** One line per thing the traveler did, in the words the trial runs use ("answer", "choose", "refine", ...). */
export function describeAction(type: string, payload: Record<string, unknown>, view: TripView): { kind: string; detail: string } | null {
  const kind = type.replace(/^action\./, "");
  const card = typeof payload.cardId === "string" ? view.feed.find((c) => c.id === payload.cardId) : undefined;
  const slotId = str(payload.slotId);
  const title = (optionId: unknown): string => (typeof optionId === "string" ? view.options[optionId]?.title ?? optionId : "?");
  switch (kind) {
    case "answer": return { kind, detail: Object.entries((payload.answers ?? {}) as Record<string, unknown>).map(([k, a]) => `${k}=${str(a)}`).join(", ") };
    case "choose": return { kind, detail: `${slotId}: "${title(payload.optionId)}" (${typeof payload.optionId === "string" ? view.options[payload.optionId]?.role ?? "-" : "-"})` };
    case "refine": return { kind, detail: `${slotId}: "${str(payload.text)}"` };
    case "delegate": return { kind, detail: slotId };
    case "notice_choice": return { kind, detail: `"${card?.payload.type === "notice" ? card.payload.title : "notice"}" -> ${str(payload.choice)}` };
    case "discovery": return { kind, detail: `"${card?.payload.type === "discovery" ? card.payload.title : "find"}" -> ${payload.accept ? "add" : "no thanks"}` };
    case "duel_pick": return { kind, detail: card?.payload.type === "duel" ? `${card.payload.trait} -> ${payload.choice === "a" ? card.payload.a.label : payload.choice === "b" ? card.payload.b.label : "skip"}` : str(payload.choice) };
    case "accept": return { kind, detail: card ? (card.payload.type === "day_plan" ? "day plan" : card.payload.type) : "card" };
    case "lock": return { kind, detail: "lock" };
    case "rejected": return { kind: "refused", detail: `${str((payload.action as { type?: unknown } | undefined)?.type)}: ${str(payload.error)}` };
    default: return { kind, detail: JSON.stringify(payload).slice(0, 300) };
  }
}

/** The timeline of an observed trip: when each kind of card first reached the traveler, from the trip's own clock. */
export function timelineOf(cards: SeenCard[], lockMs: number | null): Timeline {
  const t: Timeline = { firstReplyMs: null, askMs: null, routeMs: null, flightsMs: null, stayMs: {}, daysMs: null, diningMs: null, checklistMs: null, reviewMs: null, lockMs, waitMs: 0, thinkMs: 0, longestWait: null };
  for (const c of [...cards].sort((a, b) => (a.shownMs ?? a.firstSeenMs) - (b.shownMs ?? b.firstSeenMs))) {
    const ms = Math.max(0, c.shownMs ?? c.firstSeenMs);
    if (c.type === "message") t.firstReplyMs ??= ms;
    else if (c.type === "ask") t.askMs ??= ms;
    else if (c.type === "options" && c.slotId) {
      const k = kindOf(c.slotId);
      if (k === "route") t.routeMs ??= ms;
      else if (k === "flights") t.flightsMs ??= ms;
      else if (k === "stay") t.stayMs[c.slotId] ??= ms;
    } else if (c.type === "day_plan") t.daysMs ??= ms;
    else if (c.type === "dining") t.diningMs ??= ms;
    else if (c.type === "checklist") t.checklistMs ??= ms;
    else if (c.type === "review") t.reviewMs ??= ms;
  }
  return t;
}

export interface LoadedTrip { journey: JourneyResult; mock: boolean; answers: Record<string, string>; refinements: string[] }

export async function loadJourney(db: Db, tripId: string, personaId: string): Promise<LoadedTrip> {
  const trips = await db<{ owner_id: string; created_at: Date }[]>`select owner_id, created_at from trips where id = ${tripId} limit 1`;
  const trip = trips[0];
  if (!trip) throw new Error(`trip ${tripId} was not found`);
  const ownerId = trip.owner_id;
  const t0 = trip.created_at.getTime();
  const view = await engine.getTripView(db, { tripId, userId: ownerId });
  if (!view) throw new Error(`trip ${tripId} has no view`);

  const events = await db<EventRow[]>`
    select type, payload - 'dossier' as payload, created_at from trip_events
    where trip_id = ${tripId} and (type like 'action.%' or type in ('trip.created', 'trip.locked')) order by seq`;
  const created = events.find((e) => e.type === "trip.created");
  const prompt = str(created?.payload.prompt) || view.trip.brief.rawPrompt;
  const locks = events.filter((e) => e.type === "trip.locked");
  const lastLock = locks[locks.length - 1];
  const firstLock = locks[0];

  const cards: SeenCard[] = view.feed.map((c) => {
    const shownMs = c.shownAt ? Date.parse(c.shownAt) - t0 : null;
    return { id: c.id, type: c.payload.type, slotId: c.slotId, shownMs, firstSeenMs: shownMs ?? Date.parse(c.createdAt) - t0, summary: summarize(c, view.options).slice(0, 1200) };
  });
  const steps: Step[] = [];
  const answers: Record<string, string> = {};
  const refinements: string[] = [];
  for (const c of cards) if (c.type !== "user_message") steps.push({ atMs: c.shownMs ?? c.firstSeenMs, kind: `card.${c.type}`, detail: c.summary });
  for (const e of events) {
    if (!e.type.startsWith("action.")) continue;
    const d = describeAction(e.type, e.payload, view);
    if (!d) continue;
    steps.push({ atMs: e.created_at.getTime() - t0, kind: d.kind, detail: d.detail });
    if (d.kind === "answer") for (const [k, a] of Object.entries((e.payload.answers ?? {}) as Record<string, unknown>)) answers[k] = str(a);
    if (d.kind === "refine") refinements.push(d.detail);
  }
  if (lastLock) steps.push({ atMs: lastLock.created_at.getTime() - t0, kind: "locked", detail: `v${view.trip.version}, total ${view.budget.total} ${view.budget.currency}` });
  steps.sort((a, b) => a.atMs - b.atMs);

  const locked = view.trip.status === "ready";
  let dossier: Dossier | null = null;
  let shared: Dossier | null = null;
  let error: string | null = null;
  try {
    dossier = await engine.getDossier(db, { tripId, userId: ownerId });
    if (view.trip.shareToken) shared = await engine.getSharedDossier(db, { shareToken: view.trip.shareToken });
  } catch (e) {
    error = `dossier: ${e instanceof Error ? e.message : String(e)}`;
  }
  const journey: JourneyResult = {
    persona: personaId, prompt, tripId, ownerId, startedAt: trip.created_at.toISOString(), locked, error,
    timeline: timelineOf(cards, firstLock ? firstLock.created_at.getTime() - t0 : null), steps, cards, view, dossier, shared,
    shareToken: view.trip.shareToken ?? null, observed: true,
  };
  return { journey, mock: view.mock === true, answers, refinements };
}

/**
 * The persona as this traveler actually played it: what they typed and what they answered replace the scripted
 * prompt and answers, and dates given as "YYYY-MM-DD..YYYY-MM-DD" become the dates the brief is held to.
 */
export function personaAsPlayed(persona: Persona, prompt: string, answers: Record<string, string>): { persona: Persona; notes: string[] } {
  const notes: string[] = [];
  const played: Persona = { ...persona, prompt: prompt || persona.prompt, answers: { ...persona.answers, ...answers }, truth: { ...persona.truth } };
  if (prompt && prompt.trim() !== persona.prompt.trim()) notes.push(`the request typed in the UI differs from the persona's script: "${prompt}"`);
  const m = /(\d{4}-\d{2}-\d{2})\s*\.\.\s*(\d{4}-\d{2}-\d{2})/.exec(answers.dates ?? "");
  if (m?.[1] && m[2] && (m[1] !== persona.truth.start || m[2] !== persona.truth.end)) {
    const nights = Math.round((Date.parse(m[2]) - Date.parse(m[1])) / 86_400_000);
    played.truth.start = m[1];
    played.truth.end = m[2];
    if (nights > 0) played.truth.nights = [nights, nights];
    notes.push(`dates answered in the UI (${m[1]}..${m[2]}) replace the persona's scripted dates (${persona.truth.start}..${persona.truth.end})`);
  }
  return { persona: played, notes };
}
