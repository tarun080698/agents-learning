import { engine, type Db } from "@trip/engine";
import type { Action, Card, DayPlan, Dossier, Finding, TripOption, TripView } from "@trip/protocol";
import type { ChoicePolicy, OptionKind, Persona } from "./personas";

/**
 * A scripted traveler that drives the real engine through its public API only (createTrip, dispatch, getTripView).
 * Tasks are executed by whichever worker is consuming the queue. It reads the feed like a person: answers what is
 * asked from the persona, picks duels by taste, chooses by policy, refines once, delegates once, applies the Critic's
 * fixes to the day plan, accepts dining and the checklist, and locks.
 */

export interface Step { atMs: number; kind: string; detail: string }
/** A day plan as it was put to the traveler (a later card replaces it in the feed, so it is kept here). */
export interface SeenPlan { atMs: number; cardId: string; days: DayPlan[]; findings: Finding[] }
export interface SeenCard { id: string; type: string; slotId: string | null; shownMs: number | null; firstSeenMs: number; summary: string }

export interface Timeline {
  firstReplyMs: number | null;
  askMs: number | null;
  routeMs: number | null;
  flightsMs: number | null;
  stayMs: Record<string, number>;
  daysMs: number | null;
  diningMs: number | null;
  checklistMs: number | null;
  reviewMs: number | null;
  lockMs: number | null;
  /** Time the traveler had nothing to act on (pure engine wait), and time spent "thinking" on cards. */
  waitMs: number;
  thinkMs: number;
  /** Longest single wait and what ended it. */
  longestWait: { ms: number; endedBy: string } | null;
}

export interface JourneyResult {
  persona: string;
  prompt: string;
  tripId: string;
  ownerId: string;
  startedAt: string;
  locked: boolean;
  error: string | null;
  timeline: Timeline;
  steps: Step[];
  cards: SeenCard[];
  view: TripView | null;
  dossier: Dossier | null;
  shared: Dossier | null;
  shareToken: string | null;
  /** Every day plan the traveler was shown, in order. */
  plans?: SeenPlan[];
  /** True when the trip was planned by someone else (through the UI) and read back afterwards: times include their thinking. */
  observed?: boolean;
}

export interface TravelerOptions {
  /** Multiplier on the human think time per card (0 = answer instantly). */
  thinkScale?: number;
  /** No new card and nothing running for this long = stalled. */
  stallMs?: number;
  /** Hard ceiling for one journey. */
  maxMs?: number;
  pollMs?: number;
  log?: (line: string) => void;
  /** Replaying a trip: exactly these finds (by title) are added, whenever they are offered, and every other one is declined. */
  discoveries?: string[];
}

const THINK_MS: Record<string, number> = {
  ask: 3000, duel: 1200, discovery: 1500, notice: 2000, options: 4000, day_plan: 6000, dining: 3000, checklist: 3000, review: 4000, memory_prompt: 800, gate: 1500,
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const kindOf = (slotId: string): string => (slotId.startsWith("stay:") ? "stay" : slotId);

export class JourneyStalled extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JourneyStalled";
  }
}

export function summarize(card: Pick<Card, "payload">, options: Record<string, TripOption>): string {
  const p = card.payload;
  switch (p.type) {
    case "user_message": return p.text;
    case "message": return p.text;
    case "ask": return p.questions.map((q) => `${q.id}: ${q.prompt}`).join(" | ") + (p.assumptions.length ? ` [assumed: ${p.assumptions.map((a) => a.label).join(", ")}]` : "");
    case "duel": return `${p.trait}: (a) ${p.a.label} / (b) ${p.b.label}`;
    case "options": return `${p.slotId}: ${p.optionIds.map((id) => `${options[id]?.role ?? "-"}="${options[id]?.title ?? id}"`).join(" | ")} -> pick "${options[p.pickId]?.title ?? p.pickId}" because ${p.because}`;
    case "notice": return `[${p.severity}] ${p.title}: ${p.detail}${p.choices.length ? ` {${p.choices.map((c) => c.value).join(", ")}}` : ""}`;
    case "discovery": return `${p.title}: ${p.detail} (${p.addLabel})`;
    case "day_plan": return `${p.days.length} days; findings: ${p.findings.map((f) => `[${f.severity}] ${f.title}`).join("; ") || "none"}`;
    case "dining": return `${p.picks.length} picks. ${p.summary}`;
    case "checklist": return p.items.map((i) => `${i.category}:${i.title}`).join("; ");
    case "memory_prompt": return p.label;
    case "gate": return `${p.title} (${p.confirmLabel})`;
    case "review": return `canLock=${p.canLock}; total ${p.budget.total} ${p.budget.currency}; findings: ${p.findings.map((f) => `[${f.severity}] ${f.title}`).join("; ") || "none"}`;
    case "reveal": return `${p.title} · ${p.subtitle} · v${p.version} · ${p.total} ${p.currency}`;
    case "vibe_board": return `tap what fits: ${p.tiles.map((t) => t.label).join(" / ")}`;
    case "debrief": return `${p.title} (${p.activities.length} things to pick a favourite from)`;
  }
}

function pickByPolicy(policy: ChoicePolicy, optionIds: string[], pickId: string, options: Record<string, TripOption>): string {
  if (policy === "pick") return pickId;
  const wanted = policy === "best_value" ? "best_value" : "wildcard";
  return optionIds.find((id) => options[id]?.role === wanted) ?? pickId;
}

export async function runJourney(db: Db, persona: Persona, ownerId: string, opts: TravelerOptions = {}): Promise<JourneyResult> {
  const thinkScale = opts.thinkScale ?? 1;
  const stallMs = opts.stallMs ?? 90_000;
  const maxMs = opts.maxMs ?? 15 * 60_000;
  const pollMs = opts.pollMs ?? 400;
  const log = opts.log ?? (() => {});

  const t0 = Date.now();
  const startedAt = new Date(t0).toISOString();
  const { tripId } = await engine.createTrip(db, { ownerId, prompt: persona.prompt });
  const at = (): number => Date.now() - t0;
  const steps: Step[] = [];
  const step = (kind: string, detail: string): void => {
    steps.push({ atMs: at(), kind, detail });
    log(`[${persona.id} ${(at() / 1000).toFixed(1)}s] ${kind}: ${detail}`.slice(0, 400));
  };
  const seen = new Map<string, SeenCard>();
  const plans: SeenPlan[] = [];
  const timeline: Timeline = {
    firstReplyMs: null, askMs: null, routeMs: null, flightsMs: null, stayMs: {}, daysMs: null, diningMs: null, checklistMs: null, reviewMs: null, lockMs: null,
    waitMs: 0, thinkMs: 0, longestWait: null,
  };

  const act = async (action: Action): Promise<boolean> => {
    const r = await engine.dispatch(db, { tripId, userId: ownerId, action });
    if (!r.ok) step("refused", `${action.type}: ${r.error}`);
    return r.ok;
  };
  const getView = async (): Promise<TripView> => {
    const v = await engine.getTripView(db, { tripId, userId: ownerId });
    if (!v) throw new Error("trip view not found");
    return v;
  };
  const think = async (type: string): Promise<void> => {
    const ms = Math.round((THINK_MS[type] ?? 1500) * thinkScale);
    if (ms > 0) { timeline.thinkMs += ms; await sleep(ms); }
  };

  let sawSavings = false;
  let refined = false;
  let delegated = false;
  let discoveryTaken = false;
  let fixRounds = 0;
  let reviewFixRounds = 0;
  let retries = 0;
  const handled = new Set<string>();
  let lastProgressAt = Date.now();
  let waitStartedAt: number | null = Date.now();
  let error: string | null = null;
  let view: TripView | null = null;
  let locking = false;

  const record = (v: TripView): boolean => {
    let fresh = false;
    for (const c of v.feed) {
      if (seen.has(c.id)) continue;
      fresh = true;
      const shownMs = c.shownAt ? Date.parse(c.shownAt) - t0 : null;
      const rec: SeenCard = { id: c.id, type: c.payload.type, slotId: c.slotId, shownMs, firstSeenMs: at(), summary: summarize(c, v.options).slice(0, 1200) };
      seen.set(c.id, rec);
      const ms = Math.max(0, shownMs ?? rec.firstSeenMs);
      const p = c.payload;
      if (p.type === "message" && timeline.firstReplyMs == null) timeline.firstReplyMs = ms;
      else if (p.type === "ask" && timeline.askMs == null) timeline.askMs = ms;
      else if (p.type === "options") {
        const k = kindOf(p.slotId);
        if (k === "route" && timeline.routeMs == null) timeline.routeMs = ms;
        else if (k === "flights" && timeline.flightsMs == null) timeline.flightsMs = ms;
        else if (k === "stay" && timeline.stayMs[p.slotId] == null) timeline.stayMs[p.slotId] = ms;
      } else if (p.type === "day_plan" && timeline.daysMs == null) timeline.daysMs = ms;
      if (p.type === "day_plan") plans.push({ atMs: at(), cardId: c.id, days: structuredClone(p.days), findings: structuredClone(p.findings) });
      else if (p.type === "dining" && timeline.diningMs == null) timeline.diningMs = ms;
      else if (p.type === "checklist" && timeline.checklistMs == null) timeline.checklistMs = ms;
      else if (p.type === "review" && timeline.reviewMs == null) timeline.reviewMs = ms;
      if (p.type !== "user_message") step(`card.${p.type}`, rec.summary);
    }
    return fresh;
  };

  const endWait = (endedBy: string): void => {
    if (waitStartedAt == null) return;
    const ms = Date.now() - waitStartedAt;
    timeline.waitMs += ms;
    if (!timeline.longestWait || ms > timeline.longestWait.ms) timeline.longestWait = { ms, endedBy };
    waitStartedAt = null;
  };

  try {
    for (;;) {
      if (at() > maxMs) throw new JourneyStalled(`journey exceeded ${Math.round(maxMs / 1000)} s`);
      await sleep(pollMs);
      const v = await getView();
      view = v;
      if (record(v)) lastProgressAt = Date.now();
      if (v.trip.status === "ready" && !v.trip.amending) {
        endWait("lock");
        timeline.lockMs = at();
        step("locked", `v${v.trip.version}, total ${v.budget.total} ${v.budget.currency}`);
        break;
      }
      const working = v.crew.some((c) => c.state === "working" && c.id !== "director");
      if (working) lastProgressAt = Date.now();

      const open = v.feed.filter((c) => c.state === "shown" && !handled.has(c.id));
      const notice = open.find((c) => c.payload.type === "notice" && c.payload.choices.length > 0 && c.payload.choice == null);
      const memory = open.find((c) => c.payload.type === "memory_prompt" && c.payload.choice == null);
      const filler = open.find((c) => (c.payload.type === "duel" && c.payload.picked == null) || (c.payload.type === "discovery" && c.payload.accepted == null));
      const primary = open.find((c) => ["ask", "options", "day_plan", "dining", "checklist", "review", "gate"].includes(c.payload.type));
      // (In a replay a find the original traveler added is taken as soon as it is offered, ahead of the next primary card.)
      const wanted = opts.discoveries ? open.find((c) => c.payload.type === "discovery" && c.payload.accepted == null && (opts.discoveries ?? []).includes(c.payload.title)) : undefined;
      const card = notice ?? memory ?? wanted ?? primary ?? filler;

      if (!card) {
        if (waitStartedAt == null) waitStartedAt = Date.now();
        if (Date.now() - lastProgressAt > stallMs) {
          const slots = v.slots.map((s) => `${s.slotId}=${s.status}${s.speculative ? "~" : ""}`).join(", ");
          const crew = v.crew.filter((c) => c.state === "failed").map((c) => `${c.id}: ${c.note ?? "failed"}`).join("; ");
          throw new JourneyStalled(`stalled: no new card and nothing running for ${Math.round(stallMs / 1000)} s. Slots: ${slots}.${crew ? ` Failed: ${crew}.` : ""}${locking ? " (lock was requested)" : ""}`);
        }
        continue;
      }
      endWait(`${card.payload.type}${card.slotId ? `:${card.slotId}` : ""}`);
      lastProgressAt = Date.now();
      const p = card.payload;
      await think(p.type);

      if (p.type === "notice") {
        const values = p.choices.map((c) => c.value);
        let choice = values.includes("keep") ? "keep" : values[0] ?? "";
        if (values.includes("retry")) {
          retries += 1;
          choice = retries <= 2 ? "retry" : values.includes("skip") ? "skip" : values.includes("own") ? "own" : "retry";
        }
        step("notice_choice", `"${p.title}" -> ${choice}`);
        handled.add(card.id);
        await act({ type: "notice_choice", cardId: card.id, choice });
      } else if (p.type === "memory_prompt") {
        handled.add(card.id);
        await act({ type: "memory_answer", cardId: card.id, choice: "trip_only" });
      } else if (p.type === "duel") {
        const want = persona.taste[p.trait];
        const choice: "a" | "b" | "skip" = want == null ? "skip" : Math.sign(p.a.delta) === want ? "a" : Math.sign(p.b.delta) === want ? "b" : "skip";
        step("duel_pick", `${p.trait} -> ${choice === "skip" ? "skip" : choice === "a" ? p.a.label : p.b.label}`);
        handled.add(card.id);
        await act({ type: "duel_pick", cardId: card.id, choice });
      } else if (p.type === "discovery") {
        const accept = opts.discoveries ? opts.discoveries.includes(p.title) : persona.policy.acceptDiscovery && !discoveryTaken;
        if (accept) discoveryTaken = true;
        step("discovery", `"${p.title}" -> ${accept ? "add" : "no thanks"}`);
        handled.add(card.id);
        await act({ type: "discovery", cardId: card.id, accept });
      } else if (p.type === "ask") {
        const answers: Record<string, string> = {};
        for (const q of p.questions) {
          if (q.answer != null) continue;
          const known = (persona.answers as Record<string, string | undefined>)[q.id];
          // The optional budget question: what the persona would say, else the middle range on offer (a mid budget).
          answers[q.id] = known ?? (q.id === "budget" ? q.chips[1]?.value ?? "skip" : q.chips[0]?.value ?? "no preference");
        }
        step("answer", Object.entries(answers).map(([k, a]) => `${k}=${a}`).join(", "));
        handled.add(card.id);
        if (!(await act({ type: "answer", cardId: card.id, answers }))) throw new Error(`the ask card refused the persona's answers: ${JSON.stringify(answers)}`);
      } else if (p.type === "gate") {
        // Over budget at the lock: "show me savings" once, then (the plan being what it is) lock anyway.
        const accept = p.gate !== "lock" || sawSavings;
        // (The review card is pulled back while the gate is up, so it is not in the feed right now: forget it by what it was.)
        if (p.gate === "lock" && !sawSavings) { sawSavings = true; for (const id of [...handled]) if (seen.get(id)?.type === "review") handled.delete(id); }
        step("gate", `"${p.title}" -> ${accept ? p.confirmLabel || "accept" : p.cancelLabel || "decline"}`);
        handled.add(card.id);
        await act({ type: "gate", cardId: card.id, accept });
      } else if (p.type === "options") {
        const kind = kindOf(p.slotId) as OptionKind;
        handled.add(card.id);
        if (!refined && persona.policy.refine?.kind === kind) {
          refined = true;
          step("refine", `${p.slotId}: "${persona.policy.refine.text}"`);
          await act({ type: "refine", slotId: p.slotId, text: persona.policy.refine.text });
        } else if (!delegated && persona.policy.delegate === kind) {
          delegated = true;
          step("delegate", `${p.slotId} (pick was "${v.options[p.pickId]?.title}")`);
          await act({ type: "delegate", slotId: p.slotId });
        } else {
          const optionId = pickByPolicy(persona.policy.choose[kind] ?? "pick", p.optionIds, p.pickId, v.options);
          step("choose", `${p.slotId}: "${v.options[optionId]?.title}" (${v.options[optionId]?.role ?? "-"})`);
          await act({ type: "choose", slotId: p.slotId, optionId });
        }
      } else if (p.type === "day_plan") {
        handled.add(card.id);
        const fixes = p.findings.filter((f) => f.fix && f.severity !== "info");
        if (fixes.length > 0 && fixRounds < 1) {
          fixRounds += 1;
          const taken = fixes.slice(0, 3).filter((f) => f.fix?.instruction);
          const text = taken.map((f) => f.fix?.instruction ?? "").join("; ");
          // A fix button sends the operations the finding carries, exactly as the web does; the words go along for the record.
          const ops = taken.every((f) => (f.fix?.ops ?? []).length > 0) ? taken.flatMap((f) => f.fix?.ops ?? []) : undefined;
          step("refine", `days (Critic fix): "${text}"`);
          if (!(await act({ type: "refine", slotId: "days", text, ...(ops ? { ops } : {}) }))) await act({ type: "accept", cardId: card.id });
        } else {
          step("accept", "day plan");
          await act({ type: "accept", cardId: card.id });
        }
      } else if (p.type === "dining") {
        handled.add(card.id);
        if (!delegated && persona.policy.delegate === "dining") {
          delegated = true;
          step("delegate", "dining");
          await act({ type: "delegate", slotId: "dining" });
        } else {
          step("accept", "dining");
          await act({ type: "accept", cardId: card.id });
        }
      } else if (p.type === "checklist") {
        handled.add(card.id);
        for (const item of p.items) {
          if (item.choices.length === 0 || item.choice != null) continue;
          // Insurance is the traveler's call: this one adds it when the checklist says it matters (essential, required,
          // strongly advised, medical evacuation), and otherwise leaves it out.
          const matters = /\b(essential|required|mandatory|must|strongly (advised|recommended)|medical evacuation|do not travel without)\b/i.test(`${item.title} ${item.detail}`);
          const choice = item.category === "entry" && item.choices.includes("remind") ? "remind" : item.category === "insurance" ? (matters && item.choices.includes("add") ? "add" : item.choices.includes("skip") ? "skip" : item.choices[0]) : item.choices.includes("add") ? "add" : item.choices[0];
          if (choice) await act({ type: "checklist_set", cardId: card.id, itemId: item.id, choice });
        }
        step("accept", "checklist");
        await act({ type: "accept", cardId: card.id });
      } else if (p.type === "review") {
        if (p.canLock) {
          handled.add(card.id);
          locking = true;
          step("lock", `findings: ${p.findings.map((f) => `[${f.severity}] ${f.title}`).join("; ") || "none"}`);
          if (!(await act({ type: "lock" }))) handled.delete(card.id);
        } else {
          const blockers = p.findings.filter((f) => f.severity === "blocker");
          const fixable = blockers.filter((f) => f.fix);
          if (fixable.length === 0 || reviewFixRounds >= 2) {
            throw new JourneyStalled(`review cannot lock: ${blockers.map((f) => `${f.title} (${f.slotId})`).join("; ")}`);
          }
          reviewFixRounds += 1;
          handled.add(card.id);
          const f = fixable[0];
          if (f?.fix) {
            step("refine", `${f.slotId} (review blocker "${f.title}"): "${f.fix.instruction}"`);
            if (!(await act({ type: "refine", slotId: f.slotId, text: f.fix.instruction }))) throw new JourneyStalled(`review blocker "${f.title}" could not be fixed by refining ${f.slotId}`);
          }
        }
      }
    }
  } catch (e) {
    error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    step("error", error);
  }

  // The final state, whatever happened.
  try {
    view = await getView();
    record(view);
  } catch {
    // keep the last view we had
  }
  const locked = view?.trip.status === "ready";
  let dossier: Dossier | null = null;
  let shared: Dossier | null = null;
  try {
    dossier = await engine.getDossier(db, { tripId, userId: ownerId });
    if (view?.trip.shareToken) shared = await engine.getSharedDossier(db, { shareToken: view.trip.shareToken });
  } catch (e) {
    step("error", `dossier: ${e instanceof Error ? e.message : String(e)}`);
  }
  return {
    persona: persona.id, prompt: persona.prompt, tripId, ownerId, startedAt, locked, error, timeline, steps, cards: [...seen.values()], plans, view, dossier, shared,
    shareToken: view?.trip.shareToken ?? null,
  };
}
