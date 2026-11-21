import type { Action, Trait, TripStatus } from "@trip/protocol";
import { bookingProgress } from "./booking";
import { addDays, todayIso } from "./dates";
import { EngineError } from "./errors";
import { emitCard, say } from "./ops";
import { chosenOption, daysOf } from "./slots";
import type { TripState } from "./state";
import { ensureTask } from "./tasks";
import { inputsHash } from "./algos";

type Of<T extends Action["type"]> = Extract<Action, { type: T }>;

/* ------------------------------------------------------------------ */
/* Trip status after the lock                                            */
/* ------------------------------------------------------------------ */

const LOCKED_STATUSES: ReadonlySet<TripStatus> = new Set<TripStatus>(["ready", "booked", "traveling", "completed"]);
export const isLockedStatus = (status: TripStatus): boolean => LOCKED_STATUSES.has(status);

export function tripEnd(brief: { dates: { start: string | null; end: string | null }; nights: number | null }): string | null {
  if (brief.dates.end) return brief.dates.end;
  return brief.dates.start && brief.nights != null ? addDays(brief.dates.start, brief.nights) : null;
}

/**
 * ready -> booked (every required bookable item has a booking) -> traveling (from the start date) -> completed
 * (after the end date, or once the traveler says "I'm back"). Pure: the same rule runs when a view is read and when
 * a tick persists. Draft, planning and archived trips are left as they are.
 */
export function statusFor(a: { status: TripStatus; start: string | null; end: string | null; booked: number; total: number; returned: boolean; today: string }): TripStatus {
  if (!isLockedStatus(a.status)) return a.status;
  if (a.returned) return "completed";
  if (a.end && a.today > a.end) return "completed";
  if (a.start && a.today >= a.start) return "traveling";
  return a.total > 0 && a.booked >= a.total ? "booked" : "ready";
}

export function lifecycleStatus(s: TripState, today: string = todayIso()): TripStatus {
  const p = bookingProgress(s);
  return statusFor({ status: s.trip.status, start: s.trip.brief.dates.start, end: tripEnd(s.trip.brief), booked: p.booked, total: p.total, returned: Boolean(s.meta.debrief?.returnedAt), today });
}

/** Runs at the end of every tick: persists the derived status and offers the debrief when the trip is over. */
export function applyLifecycle(s: TripState, today: string = todayIso()): void {
  s.meta.bookingProgress = bookingProgress(s);
  const next = lifecycleStatus(s, today);
  if (next !== s.trip.status) {
    s.event("trip.status", { from: s.trip.status, to: next });
    s.trip.status = next;
  }
  if (s.trip.status === "completed" && !s.meta.flags.amending) offerDebrief(s);
}

/** `archive`: out of the trips list, read-only. Unarchiving puts the trip back where the dates and bookings say it is. */
export function archiveTrip(s: TripState, a: Of<"archive">): void {
  if (a.archived) {
    if (s.trip.status === "archived") return;
    s.meta.archivedFrom = s.trip.status;
    s.meta.flags.amending = false;
    s.trip.status = "archived";
    s.event("trip.archived", {});
    return;
  }
  if (s.trip.status !== "archived") return;
  const back = s.meta.archivedFrom ?? "planning";
  s.trip.status = isLockedStatus(back) ? "ready" : back;
  s.meta.archivedFrom = null;
  s.event("trip.unarchived", { to: s.trip.status });
}

/* ------------------------------------------------------------------ */
/* Debrief                                                               */
/* ------------------------------------------------------------------ */

export const DEBRIEF_ISSUES: readonly { value: string; label: string; memory: { key: string; label: string; drop?: string[] } }[] = [
  { value: "rushed", label: "Too rushed", memory: { key: "pace.relaxed", label: "Remember that you prefer a slower pace, with fewer stops a day?", drop: ["pace.packed"] } },
  { value: "early", label: "Too many early starts", memory: { key: "mornings.slow", label: "Remember that you prefer slow mornings?", drop: ["mornings.early"] } },
  { value: "far", label: "Stay was too far out", memory: { key: "stay.walkable", label: "Remember that you like staying walkable to the center?" } },
  { value: "crowds", label: "Too crowded", memory: { key: "avoid.crowds", label: "Remember that you would rather avoid the crowds?" } },
  { value: "cost", label: "Cost more than planned", memory: { key: "budget.frugal", label: "Remember to keep future trips easier on the budget?", drop: ["budget.splurge"] } },
];

const BEST_TRAITS: Partial<Record<Trait, { key: string; label: string }>> = {
  culture: { key: "likes.culture", label: "Remember that culture and history are a highlight for you?" },
  nature: { key: "likes.nature", label: "Remember that time in nature is a highlight for you?" },
  beach: { key: "likes.beach", label: "Remember that beach time is a highlight for you?" },
  nightlife: { key: "likes.nightlife", label: "Remember that you enjoy a lively evening out?" },
  novelty: { key: "likes.offbeat", label: "Remember that you like the offbeat finds most?" },
  food_adventure: { key: "food.adventurous", label: "Remember that adventurous food is a highlight for you?" },
};

interface Proposal { key: string; label: string; drop?: string[] }

function offerDebrief(s: TripState): void {
  if (s.meta.debrief?.offered) return;
  const seen = new Set<string>();
  const activities: { id: string; title: string }[] = [];
  for (const d of daysOf(chosenOption(s, "days"))) {
    for (const it of d.items) {
      if ((it.type !== "activity" && it.type !== "anchor") || seen.has(it.title)) continue;
      seen.add(it.title);
      activities.push({ id: it.activityId ?? it.id, title: it.title });
    }
  }
  s.meta.debrief = { ...(s.meta.debrief ?? {}), offered: true, done: false };
  emitCard(
    s,
    { type: "debrief", title: "Welcome back. How was it?", activities: activities.slice(0, 12), issueChips: DEBRIEF_ISSUES.map((i) => ({ value: i.value, label: i.label })) },
    { state: "shown" },
  );
  s.event("debrief.offered", {});
}

/** `debrief_start` ("I'm back"): the trip is over whatever the calendar says, and the three questions appear. */
export function startDebrief(s: TripState): void {
  if (!isLockedStatus(s.trip.status)) throw new EngineError("not_locked", "The debrief comes after the trip. Lock the plan first.");
  if (!s.meta.debrief?.returnedAt) s.meta.debrief = { offered: s.meta.debrief?.offered ?? false, done: s.meta.debrief?.done ?? false, returnedAt: s.clock() };
  if (s.trip.status !== "completed") {
    s.event("trip.status", { from: s.trip.status, to: "completed", by: "traveler" });
    s.trip.status = "completed";
  }
  offerDebrief(s);
}

/** What the three answers say about the traveler, as preferences to confirm. Pure. */
export function debriefProposals(a: { pace: "too_slow" | "right" | "too_packed"; issues: string[]; bestTags: Partial<Record<Trait, number>> | null; known: Set<string> }): Proposal[] {
  const out: Proposal[] = [];
  const add = (p: Proposal): void => { if (!a.known.has(p.key) && !out.some((x) => x.key === p.key)) out.push(p); };
  if (a.pace === "too_packed") add({ key: "pace.relaxed", label: "Remember that you prefer a slower pace, with fewer stops a day?", drop: ["pace.packed"] });
  if (a.pace === "too_slow") add({ key: "pace.packed", label: "Remember that you like fuller days?", drop: ["pace.relaxed", "pace.slow"] });
  for (const value of a.issues) {
    const issue = DEBRIEF_ISSUES.find((i) => i.value === value);
    // "Too rushed" and "pace felt too slow" contradict each other: the pace answer wins.
    if (issue && !(issue.memory.key === "pace.relaxed" && a.pace === "too_slow")) add(issue.memory);
  }
  if (a.bestTags) {
    const top = (Object.entries(a.bestTags) as [Trait, number][]).filter(([t, v]) => v >= 0.6 && BEST_TRAITS[t]).sort((x, y) => y[1] - x[1])[0];
    const hit = top ? BEST_TRAITS[top[0]] : undefined;
    if (hit) add(hit);
  }
  return out.slice(0, 3);
}

/** `debrief_answer`: the answers are kept, and each thing they suggest is offered as a memory, one tap each. */
export function answerDebrief(s: TripState, a: Of<"debrief_answer">): void {
  const card = s.card(a.cardId);
  if (!card || card.payload.type !== "debrief") throw new EngineError("unknown_card", "That card does not exist.");
  if (card.state !== "shown" || card.payload.answered) throw new EngineError("card_closed", "That was already answered.");
  const p = card.payload;
  const best = a.bestId ? p.activities.find((x) => x.id === a.bestId) ?? null : null;
  if (a.bestId && !best) throw new EngineError("invalid_answer", "That was not one of the things on this trip.");
  const issues = a.issues.filter((v) => p.issueChips.some((c) => c.value === v));
  const note = a.note?.trim() || null;
  p.bestId = best?.id ?? null;
  p.issues = issues;
  p.note = note;
  p.pace = a.pace;
  p.answered = true;
  card.state = "answered";
  s.meta.debrief = { ...(s.meta.debrief ?? { offered: true }), offered: true, done: true };
  s.event("debrief.answered", { best: best?.title ?? null, issues, pace: a.pace, note: Boolean(note) });

  const bestTags = best ? (s.meta.activities?.items.find((x) => x.id === best.id)?.traitTags as Partial<Record<Trait, number>> | undefined) ?? null : null;
  const proposals = debriefProposals({ pace: a.pace, issues, bestTags, known: new Set(s.memories.map((m) => m.key)) });
  for (const pr of proposals) {
    emitCard(s, { type: "memory_prompt", key: pr.key, label: pr.label, value: true }, { state: "shown", meta: { key: `debrief:${pr.key}`, drop: pr.drop ?? [], from: "debrief" } });
    s.event("memory.proposed", { key: pr.key, from: "debrief" });
  }
  say(s, proposals.length > 0 ? `Thanks. ${proposals.length === 1 ? "One thing" : `${proposals.length} things`} I could remember for next time; keep only what is true.` : "Thanks, noted. Nothing here changes what I know about you.");

  // Free text is the one part that needs reading: the Memory Keeper gets it, and may propose one more.
  if (note) {
    const hash = inputsHash({ debrief: note, seq: s.trip.lastSeq + s.events.length });
    const decisions = s.slots.filter((x) => x.decision?.optionId).map((x) => ({ slotId: x.slotId, chosenTitle: s.option(x.decision?.optionId)?.title ?? x.slotId, rejected: [], facts: [] }));
    ensureTask(s, {
      agent: "memory_keeper", slotId: null, hash,
      input: {
        recentDecisions: decisions, existing: [...s.memories.map((m) => ({ key: m.key, value: m.value, hard: m.hard, confidence: m.confidence })), ...proposals.map((pr) => ({ key: pr.key, value: true, hard: false, confidence: 0.5 }))],
        debrief: { note, best: best?.title ?? null, issues, pace: a.pace },
      },
    });
    s.meta.debrief.keeperKey = `memory_keeper:-:${hash}`;
  }
}
