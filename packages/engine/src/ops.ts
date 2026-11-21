import type { z } from "zod";
import { CardPayload } from "@trip/protocol";
import type { SlotDecision, Trait } from "@trip/protocol";
import { algos } from "./algos";
import type { CardMeta, CardRec, OptionRec, SlotRec, TaskRec, TripState } from "./state";
import { twoSentences } from "./text";

export type CardInput = z.input<typeof CardPayload>;

/** Cards that ask for the one thing to do next. Exactly one of them is visible and unanswered at a time. */
export const PRIMARY: ReadonlySet<string> = new Set(["ask", "options", "day_plan", "dining", "checklist", "review", "gate"]);

export const isDecided = (slot?: SlotRec | null): boolean => !!slot && (slot.status === "decided" || slot.status === "locked");
export const isSettled = (slot?: SlotRec | null): boolean => isDecided(slot) || slot?.status === "waived";
export const isExternal = (slot?: SlotRec | null): boolean => slot?.decision?.by === "external";
/** Locked and not being amended: nothing may change. */
export const isLocked = (s: TripState): boolean => s.trip.status !== "draft" && s.trip.status !== "planning" && !s.meta.flags.amending;
export const isActive = (t: TaskRec): boolean => t.status === "pending" || t.status === "running";

/* ------------------------------------------------------------------ */
/* Cards                                                                */
/* ------------------------------------------------------------------ */

export function emitCard(
  s: TripState,
  payload: CardInput,
  o: { slotId?: string | null; state?: "candidate" | "shown" | "answered"; meta?: CardMeta; score?: CardRec["score"] } = {},
): CardRec {
  const now = s.clock();
  const state = o.state ?? "candidate";
  const card: CardRec = {
    id: s.uuid(), tripId: s.trip.id, slotId: o.slotId ?? null, state, payload: CardPayload.parse(payload),
    score: o.score ?? {}, meta: o.meta ?? {}, shownAt: state === "candidate" ? null : now, createdAt: now,
  };
  s.cards.push(card);
  return card;
}

/** Concierge line, shown immediately. Never more than two sentences. */
export function say(s: TripState, text: string): CardRec {
  return emitCard(s, { type: "message", text: twoSentences(text) }, { state: "shown" });
}

export function showCard(s: TripState, card: CardRec): void {
  card.state = "shown";
  card.shownAt = s.clock();
  s.event("card.shown", { cardId: card.id, type: card.payload.type, slotId: card.slotId });
}

export function retireCard(s: TripState, card: CardRec): void {
  if (card.state === "retired") return;
  card.state = "retired";
  // The Concierge line that introduced the card goes with it.
  if (card.meta.preId) {
    const pre = s.card(card.meta.preId);
    if (pre) pre.state = "retired";
    card.meta.preId = null;
  }
}

/** Pulls a visible, unanswered primary card back into the queue (gate pre-emption, undo, focus). */
export function demoteCard(s: TripState, card: CardRec): void {
  if (card.state !== "shown") return;
  card.state = "candidate";
  card.shownAt = null;
  if (card.meta.preId) {
    const pre = s.card(card.meta.preId);
    if (pre) pre.state = "retired";
    card.meta.preId = null;
  }
}

export const livePrimaryCards = (s: TripState, slotId: string): CardRec[] =>
  s.cards.filter((c) => c.slotId === slotId && PRIMARY.has(c.payload.type) && (c.state === "candidate" || c.state === "shown"));

/** Latest non-retired primary card for a slot (answered ones included). */
export function cardForSlot(s: TripState, slotId: string): CardRec | undefined {
  const cs = s.cards.filter((c) => c.slotId === slotId && PRIMARY.has(c.payload.type) && c.payload.type !== "gate" && c.state !== "retired");
  return cs[cs.length - 1];
}

/** Notices raised by a slot's research that were never shown are withdrawn (and may be raised again later). */
function dropPendingNotices(s: TripState, slotId: string): void {
  for (const c of s.cards) {
    if (c.slotId !== slotId || c.payload.type !== "notice" || c.state !== "candidate") continue;
    c.state = "retired";
    if (c.meta.key) s.meta.notices = s.meta.notices.filter((k) => k !== c.meta.key);
  }
}

export function retireSlotCards(s: TripState, slotId: string, includeAnswered = false): void {
  for (const c of s.cards) {
    if (c.slotId !== slotId || !PRIMARY.has(c.payload.type)) continue;
    if (c.state === "candidate" || c.state === "shown" || (includeAnswered && c.state === "answered")) retireCard(s, c);
  }
}

function markAnswered(s: TripState, card: CardRec, optionId: string | null, by: SlotDecision["by"]): void {
  const p = card.payload;
  if (p.type === "options") { p.chosenId = optionId; p.delegated = by !== "user"; }
  else if (p.type === "day_plan" || p.type === "dining" || p.type === "checklist") p.accepted = true;
  if (card.state === "candidate" || card.shownAt == null) card.shownAt = s.clock();
  card.state = "answered";
}

function unmarkAnswered(card: CardRec): void {
  const p = card.payload;
  if (p.type === "options") { p.chosenId = null; p.delegated = false; }
  else if (p.type === "day_plan" || p.type === "dining" || p.type === "checklist") p.accepted = false;
  if (card.state === "answered") card.state = "shown";
}

/* ------------------------------------------------------------------ */
/* Tasks, options, slots                                                */
/* ------------------------------------------------------------------ */

export function cancelTasks(s: TripState, pred: (t: TaskRec) => boolean): number {
  let n = 0;
  for (const t of s.tasks) {
    if (!isActive(t) || !pred(t)) continue;
    t.status = "cancelled";
    t.finishedAt = s.clock();
    s.event("task.cancelled", { taskId: t.id, agent: t.agent, slotId: t.slotId });
    n++;
  }
  return n;
}

/** Proposed options of a slot stop being offered. Speculative work is deleted outright; otherwise kept as history. */
export function clearOptions(s: TripState, slotId: string, o: { remove: boolean; includeChosen?: boolean }): void {
  const gone = (x: OptionRec): boolean => x.slotId === slotId && (x.status === "proposed" || (!!o.includeChosen && x.status === "chosen"));
  if (o.remove) s.options = s.options.filter((x) => !gone(x));
  else for (const x of s.options) if (gone(x)) { x.status = "expired"; x.role = null; }
}

/** Back to `empty`: research is cancelled, pending cards are pulled, the decision (if any) is dropped. */
export function resetSlot(s: TripState, slot: SlotRec, o: { remove?: boolean; keepTask?: (t: TaskRec) => boolean } = {}): void {
  cancelTasks(s, (t) => t.slotId === slot.slotId && !(o.keepTask?.(t) ?? false));
  retireSlotCards(s, slot.slotId);
  dropPendingNotices(s, slot.slotId);
  clearOptions(s, slot.slotId, { remove: o.remove ?? slot.speculative, includeChosen: true });
  slot.status = "empty";
  slot.inputsHash = null;
  slot.decision = null;
  s.slotMeta(slot.slotId).prior = null;
  s.meta.history = s.meta.history.filter((h) => h.slotId !== slot.slotId);
  if (slot.kind === "days") { s.meta.days = null; s.meta.findings.days = []; }
  if (slot.kind === "review") s.meta.findings.final = [];
}

export function removeSlot(s: TripState, slotId: string): void {
  cancelTasks(s, (t) => t.slotId === slotId);
  retireSlotCards(s, slotId, true);
  dropPendingNotices(s, slotId);
  s.options = s.options.filter((x) => x.slotId !== slotId);
  s.slots = s.slots.filter((x) => x.slotId !== slotId);
  s.meta.history = s.meta.history.filter((h) => h.slotId !== slotId);
  delete s.meta.slots[slotId];
}

/* ------------------------------------------------------------------ */
/* Decisions                                                            */
/* ------------------------------------------------------------------ */

export interface DecideArgs {
  optionId: string | null;
  by: SlotDecision["by"];
  reason?: string | null;
  external?: Record<string, unknown> | null;
  card?: CardRec | null;
  /** Quiet decisions (auto-restore, brief) are not undoable and do not count as an interaction. */
  quiet?: boolean;
}

export function decide(s: TripState, slot: SlotRec, d: DecideArgs): number {
  for (const o of s.options) if (o.slotId === slot.slotId && o.status === "chosen" && o.id !== d.optionId) o.status = "proposed";
  const opt = s.option(d.optionId);
  if (opt) opt.status = "chosen";
  slot.decision = { optionId: d.optionId, by: d.by, reason: d.reason ?? null, external: d.external ?? null, at: s.clock() };
  slot.status = "decided";
  s.slotMeta(slot.slotId).prior = null;
  const seq = s.event("decision.made", { slotId: slot.slotId, optionId: d.optionId, by: d.by, reason: d.reason ?? null, title: opt?.title ?? null });
  if (d.card) markAnswered(s, d.card, d.optionId, d.by);
  if (!d.quiet) {
    s.meta.history.push({ seq, slotId: slot.slotId, cardId: d.card?.id ?? null, optionId: d.optionId });
    if (s.meta.history.length > 50) s.meta.history.shift();
    // A duel left on screen when the traveler moves on counts as skipped.
    for (const c of s.cards) {
      if (c.payload.type === "duel" && c.state === "shown") { c.state = "retired"; s.meta.duels.skipsInRow++; }
      // A vibe board passed over the same way is not served again either.
      if (c.payload.type === "vibe_board" && c.state === "shown") { c.state = "retired"; s.meta.duels.skipsInRow += 2; }
    }
  }
  if (slot.kind !== "brief" && slot.kind !== "review" && s.trip.status === "draft") s.trip.status = "planning";
  if (s.meta.flags.focus === slot.slotId) s.meta.flags.focus = null;
  return seq;
}

/** Reverts a decision: the slot offers its options again and its card can be answered again. */
export function undecide(s: TripState, slot: SlotRec, cardId: string | null): void {
  const opt = s.option(slot.decision?.optionId);
  if (opt && opt.status === "chosen") opt.status = "proposed";
  slot.decision = null;
  slot.status = "options_ready";
  const card = (cardId ? s.card(cardId) : undefined) ?? cardForSlot(s, slot.slotId);
  if (card && card.state !== "retired") unmarkAnswered(card);
}

/** Small taste nudges from what was picked over the alternatives. */
export function learnFromChoice(s: TripState, chosen: OptionRec, alternatives: OptionRec[], seq: number): void {
  const tagsOf = (o: OptionRec): Partial<Record<Trait, number>> => ("traitTags" in o.data ? (o.data.traitTags as Partial<Record<Trait, number>>) : {});
  const mine = tagsOf(chosen);
  const deltas: { trait: Trait; delta: number }[] = [];
  for (const [trait, tag] of Object.entries(mine) as [Trait, number][]) {
    const others = alternatives.map((a) => tagsOf(a)[trait]).filter((v): v is number => typeof v === "number");
    if (others.length === 0) continue;
    const avg = others.reduce((a, b) => a + b, 0) / others.length;
    const gap = tag - avg;
    if (Math.abs(gap) >= 0.25) deltas.push({ trait, delta: Math.max(-0.12, Math.min(0.12, gap * 0.2)) });
  }
  deltas.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  for (const d of deltas.slice(0, 2)) {
    s.taste = algos.applyTasteEvidence(s.taste, { trait: d.trait, delta: Math.round(d.delta * 1000) / 1000, why: `Chose ${chosen.title}`, seq });
  }
  if (deltas.length > 0) s.event("taste.updated", { source: "choice", optionId: chosen.id, traits: deltas.slice(0, 2).map((d) => d.trait) });
}
