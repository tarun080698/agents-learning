import { currentBudget } from "./cards";
import { overBudgetGate, savingsText } from "./faults";
import { Action } from "@trip/protocol";
import type { ActionType, Assumption, Brief, ImpactPreview, RefineOp } from "@trip/protocol";
import { algos, inputsHash } from "./algos";
import { resolveOrigin } from "./airports";
import { markBooked, removeBooking, resolveBooking, submitBooking } from "./booking";
import { BUDGET_Q, applyBrief, budgetPatch, changedFields, mergeBrief, parseBudgetAnswer, withoutDisplay } from "./brief";
import { rebuildSlotCard } from "./cards";
import { allActivities, composerIn, conciergeIn, curatorIn } from "./context";
import { UNMET, acknowledgeUnmet, dropUnmet, opsOfFixes, requestedHints } from "./days";
import { wayBreaksWish } from "./journey";
import { travelWishOf } from "@trip/knowledge";
import { defaultStartForMonth, fmtDay, fmtRange, monthLabel, parseDatesAnswer, todayIso } from "./dates";
import { EngineError } from "./errors";
import { answerDebrief, archiveTrip, startDebrief } from "./lifecycle";
import { amendTrip, beginAmend, lockTrip, startPriceRecheck } from "./lock";
import { memoryFromRejection, memoryFromStayChoice } from "./memory";
import { cancelTasks, cardForSlot, decide, emitCard, isDecided, isExternal, isLocked, learnFromChoice, resetSlot, retireCard, retireSlotCards, say, undecide, showCard } from "./ops";
import { rerankPending } from "./ranking";
import { affectedByBrief, chosenOption, expectedHash, workingRoute } from "./slots";
import type { CardRec, OptionRec, SlotRec, TripState } from "./state";
import { ensureTask } from "./tasks";
import { frag, lowerFirst, money, plural, scoreLine, sentence } from "./text";

type Of<T extends ActionType> = Extract<Action, { type: T }>;

const ALLOWED_WHEN_LOCKED: ReadonlySet<ActionType> = new Set<ActionType>([
  "say", "amend", "explain", "checklist_set", "memory_answer", "notice_choice", "gate",
  "booking_submit", "booking_mark", "booking_resolve", "booking_remove", "archive", "debrief_start", "debrief_answer", "hesitate",
]);
/** Edits that reopen a locked trip by themselves: everything stays editable, and re-locking bumps the version. */
const AMENDS_WHEN_LOCKED: ReadonlySet<ActionType> = new Set<ActionType>(["reopen", "edit_brief", "bring_own", "refine"]);
/** Actions that do not touch the plan, so a lock waiting on a price re-check stays pending through them. */
const PASSIVE: ReadonlySet<ActionType> = new Set<ActionType>([
  "say", "explain", "checklist_set", "memory_answer", "duel_pick", "notice_choice", "lock",
  "booking_submit", "booking_mark", "booking_resolve", "booking_remove", "archive", "debrief_start", "debrief_answer", "hesitate", "vibe_pick",
]);
/** Signals, not decisions: they leave no "action" line of their own in the ledger beyond what they cause. */
const UPDATES_PLAN_FROM_BOOKING = (a: Action): boolean => a.type === "booking_resolve" && a.choice === "update_plan";

/** Validates an edit on a locked trip before amend mode starts, so a refused action leaves the trip locked. Returns false for a no-op. */
function checkAmend(s: TripState, action: Action): boolean {
  if (action.type === "edit_brief") return changedFields(s.trip.brief, mergeBrief(s.trip.brief, action.patch)).length > 0;
  if (action.type === "reopen" || action.type === "bring_own" || action.type === "refine") {
    const slot = needSlot(s, action.slotId);
    if (slot.kind === "brief" || slot.kind === "review" || (action.type === "bring_own" && slot.kind === "route")) throw new EngineError("bad_slot", "That part of the trip cannot be changed this way.");
    if (action.type === "refine" && !action.text.trim()) throw new EngineError("invalid_refine", "Tell me what to change.");
  }
  return true;
}

function needSlot(s: TripState, slotId: string): SlotRec {
  const slot = s.slot(slotId);
  if (!slot) throw new EngineError("unknown_slot", `There is no "${slotId}" in this trip.`);
  return slot;
}

function needCard<T extends CardRec["payload"]["type"]>(s: TripState, cardId: string, type: T, states: CardRec["state"][] = ["shown"]): CardRec & { payload: Extract<CardRec["payload"], { type: T }> } {
  const card = s.card(cardId);
  if (!card || card.payload.type !== type) throw new EngineError("unknown_card", "That card does not exist.");
  if (!states.includes(card.state)) throw new EngineError("card_closed", "That card is no longer open.");
  return card as CardRec & { payload: Extract<CardRec["payload"], { type: T }> };
}

/** Applies one action to the in-memory state. Validates before mutating, so a thrown EngineError leaves the state untouched. */
export function applyAction(s: TripState, action: Action): void {
  if (s.trip.status === "archived" && action.type !== "archive") throw new EngineError("archived", "This trip is archived. Restore it to make changes.");
  // Showing prices in another currency changes no plan: it applies at once, on a locked trip too, with no amendment,
  // no gate and nothing reopened. (The rate itself is looked up outside the tick.)
  if (action.type === "edit_brief") {
    const next = mergeBrief(s.trip.brief, action.patch);
    if (changedFields(s.trip.brief, next).length > 0 && changedFields(withoutDisplay(s.trip.brief), withoutDisplay(next)).length === 0) {
      applyBrief(s, next);
      return;
    }
  }
  if (action.type === "reopen" && !action.confirmed && backtrackGate(s, action.slotId)) return;
  if (isLocked(s)) {
    if (AMENDS_WHEN_LOCKED.has(action.type)) {
      if (!checkAmend(s, action)) return;
      beginAmend(s, `Edit after lock: ${action.type}`);
      say(s, `Reopened for changes. Version ${s.trip.version} stays as it was until you lock again.`);
    } else if (!ALLOWED_WHEN_LOCKED.has(action.type)) throw new EngineError("locked", "This trip is locked. Amend it to make changes.");
  }
  if (!PASSIVE.has(action.type) || UPDATES_PLAN_FROM_BOOKING(action)) s.meta.lockRecheck = null;
  s.event(`action.${action.type}`, action);
  switch (action.type) {
    case "say": return onSay(s, action);
    case "answer": return onAnswer(s, action);
    case "edit_brief": return onEditBrief(s, action);
    case "duel_pick": return onDuelPick(s, action);
    case "choose": return onChoose(s, action);
    case "reject": return onReject(s, action);
    case "refine": return onRefine(s, action);
    case "delegate": return onDelegate(s, action);
    case "express": return onExpress(s);
    case "accept": return onAccept(s, action);
    case "discovery": return onDiscovery(s, action);
    case "notice_choice": return onNoticeChoice(s, action);
    case "checklist_set": return onChecklistSet(s, action);
    case "memory_answer": return onMemoryAnswer(s, action);
    case "gate": return onGate(s, action);
    case "reopen": return onReopen(s, action);
    case "waive": return onWaive(s, action);
    case "bring_own": return onBringOwn(s, action);
    case "undo": return onUndo(s);
    case "lock": return overBudgetGate(s) || startPriceRecheck(s) ? undefined : lockTrip(s);
    case "amend": return amendTrip(s, action.text);
    case "focus": return onFocus(s, action);
    case "explain": return onExplain(s, action);
    case "booking_submit": return submitBooking(s, action);
    case "booking_mark": return markBooked(s, action);
    case "booking_resolve": return resolveBooking(s, action);
    case "booking_remove": return removeBooking(s, action);
    case "archive": return archiveTrip(s, action);
    case "debrief_start": return startDebrief(s);
    case "debrief_answer": return answerDebrief(s, action);
    case "vibe_pick": return onVibePick(s, action);
    case "hesitate": return onHesitate(s, action);
  }
}

/** Runs an engine-originated action (gate confirmation, notice choice). A rejected action is logged, not thrown. */
function applyInternal(s: TripState, raw: unknown, via: string): void {
  const parsed = Action.safeParse(raw);
  if (!parsed.success) return;
  const mark = s.events.length;
  try {
    applyAction(s, parsed.data);
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    s.events.length = mark;
    s.event("action.rejected", { action: parsed.data, error: err.code, via });
  }
}

/* ------------------------------------------------------------------ */
/* Conversation                                                         */
/* ------------------------------------------------------------------ */

/** "compare": the options on the table, side by side in one line. Built from the options themselves, no model call. */
function compareLine(s: TripState): string | null {
  const card = s.cards.find((c) => c.state === "shown" && c.payload.type === "options");
  if (!card || card.payload.type !== "options") return null;
  const parts = card.payload.optionIds.map((id) => s.option(id)).filter((o): o is OptionRec => !!o).map((o) => {
    const d = o.data;
    if (d.kind === "stay") return `${o.title}: ${money(d.price.amount, d.price.currency)} a night${d.walkMinToCenter != null ? `, ${Math.round(d.walkMinToCenter)} min walk to the centre` : ""}${d.rating != null ? `, rated ${d.rating.toFixed(1)}` : ""}`;
    if (d.kind === "flights") return `${o.title}: ${money(d.price.amount, d.price.currency)}, ${d.outbound.stops === 0 ? "nonstop" : plural(d.outbound.stops, "stop")}${d.outbound.durationHours != null ? `, ${Math.round(d.outbound.durationHours)} h out` : ""}`;
    if (d.kind === "route") return `${o.title}: ${d.bases.map((b) => `${b.name} ${b.nights}N`).join(" + ")}`;
    return o.title;
  });
  return parts.length >= 2 ? `Side by side: ${parts.join("; ")}.` : null;
}

function onSay(s: TripState, a: Of<"say">): void {
  emitCard(s, { type: "user_message", text: a.text }, { state: "shown" });
  if (/^\s*compare\b/i.test(a.text)) {
    const line = compareLine(s);
    if (line) { emitCard(s, { type: "message", text: line }, { state: "shown" }); return; }
  }
  ensureTask(s, { agent: "concierge", slotId: null, hash: inputsHash({ text: a.text, seq: s.trip.lastSeq + s.events.length }), input: conciergeIn(s, a.text) });
}

function onAnswer(s: TripState, a: Of<"answer">): void {
  const card = needCard(s, a.cardId, "ask");
  const today = todayIso();
  const patch: Record<string, unknown> = {};
  const answered: [string, string][] = [];
  let monthStart: string | null = null;
  let budget: ReturnType<typeof budgetPatch> | null = null;
  for (const [qid, raw] of Object.entries(a.answers)) {
    const q = card.payload.questions.find((x) => x.id === qid);
    if (!q) throw new EngineError("unknown_question", `There is no question "${qid}" on that card.`);
    const value = raw.trim();
    if (!value) continue;
    if (qid === "dates") {
      const d = parseDatesAnswer(value, today);
      if (!d) throw new EngineError("invalid_answer", "I couldn't read those dates. Pick a month or give a range like 2027-02-22..2027-02-26.");
      if (d.kind === "range") patch.dates = { start: d.start, end: d.end, hint: null };
      else if (d.kind === "start") patch.dates = { start: d.start, end: null, hint: null };
      else { monthStart = defaultStartForMonth(d.month, today, s.trip.brief.nights, s.trip.brief.dates.hint); patch.dates = { start: monthStart, end: null, hint: monthLabel(d.month) }; }
    } else if (qid === "origin") {
      patch.origin = resolveOrigin(value);
    } else if (qid === "destination") {
      patch.destination = { query: value, country: null, packId: null };
    } else if (qid === "nights") {
      const n = Number.parseInt(value, 10);
      if (!Number.isInteger(n) || n < 1 || n > 60) throw new EngineError("invalid_answer", "Nights should be a number between 1 and 60.");
      patch.nights = n;
    } else if (qid === BUDGET_Q) {
      // Optional: a chip, a free amount, or "skip". The amount is for the whole trip and every traveler.
      const read = parseBudgetAnswer(value, s.trip.brief, s.meta.fx);
      if (read === undefined) throw new EngineError("invalid_answer", "I couldn't read that amount. Tap a range, or type a number for the whole trip, like 2000.");
      budget = budgetPatch(s.trip.brief, read);
    }
    answered.push([qid, value]);
  }
  if (answered.length === 0) throw new EngineError("invalid_answer", "No answer given.");
  let next = mergeBrief(s.trip.brief, patch);
  if (budget) {
    // The level follows the amount for the trip as it now stands (the same answer may also have set dates or nights).
    const settled = Object.keys(budget.patch).length > 0 ? budgetPatch(next, parseBudgetAnswer(a.answers[BUDGET_Q] ?? "", next, s.meta.fx) ?? null) : budget;
    next = mergeBrief(next, settled.patch);
    next = { ...next, assumptions: [...next.assumptions.filter((x) => x.field !== "budget"), settled.assumption] };
  }
  if (monthStart && next.dates.start) {
    // A month chip is not a date: the engine picks a default start and says so as an editable assumption.
    const label = next.dates.end ? fmtRange(next.dates.start, next.dates.end) : `From ${fmtDay(next.dates.start)}`;
    const assumption: Assumption = { field: "dates", label, confidence: 0.5, source: "default" };
    next = { ...next, assumptions: [...next.assumptions.filter((x) => x.field !== "dates"), assumption] };
  }
  for (const [qid, value] of answered) {
    const q = card.payload.questions.find((x) => x.id === qid);
    if (q) q.answer = value;
  }
  if (card.payload.questions.every((q) => q.answer != null)) card.state = "answered";
  applyBrief(s, next);
  if (budget) {
    s.event("budget.answered", { cap: next.budget.cap, level: next.budget.level, skipped: Object.keys(budget.patch).length === 0 });
    // What is already stored and not yet on screen is ranked again for the budget that was just given.
    rerankPending(s);
  }
}

function impactFor(s: TripState, next: Brief, fields: string[], affected: SlotRec[]): ImpactPreview {
  const fromAlgos = algos.previewImpact({ slots: s.slots, changed: { slotId: "brief", fields } });
  const label = (slot: SlotRec): string => s.slotMeta(slot.slotId).label;
  const hit = new Set(affected.map(label));
  const reopens = new Set(fromAlgos.reopens);
  const rechecks = new Set(fromAlgos.rechecks);
  // The engine's own hashes are the ground truth for what will actually go stale.
  for (const slot of affected) {
    if (reopens.has(label(slot)) || rechecks.has(label(slot))) continue;
    // A route only reopens when the destination or the trip length changes; a new month is a quiet season re-check.
    const reshapes = slot.kind === "route" && (fields.includes("destination") || fields.includes("nights"));
    if (slot.kind === "flights" || slot.kind === "stay" || reshapes) reopens.add(label(slot));
    else rechecks.add(label(slot));
  }
  const touchesUpstream = affected.some((x) => x.kind === "route" || x.kind === "flights" || x.kind === "stay");
  for (const slot of s.slots) {
    if (!isDecided(slot) || hit.has(label(slot)) || reopens.has(label(slot))) continue;
    if ((slot.kind === "days" && touchesUpstream) || (slot.kind === "dining" && affected.some((x) => x.kind === "days"))) rechecks.add(label(slot));
  }
  const keeps = s.slots.filter((x) => isDecided(x) && x.kind !== "brief" && !reopens.has(label(x)) && !rechecks.has(label(x))).map(label);
  void next;
  return { reopens: [...reopens], rechecks: [...rechecks], keeps: [...new Set(keeps)] };
}

function gateTitle(next: Brief, fields: string[]): string {
  if (fields.includes("dates") && next.dates.start) return `Move the trip to ${fmtRange(next.dates.start, next.dates.end)}?`;
  if (fields.includes("nights") && next.nights != null) return `Make it ${plural(next.nights, "night")}?`;
  if (fields.includes("travelers")) return `Change to ${plural(next.travelers.adults + next.travelers.children, "traveler")}?`;
  if (fields.includes("destination") && next.destination) return `Switch the trip to ${next.destination.query}?`;
  if (fields.includes("origin") && next.origin) return `Fly from ${next.origin.airport ?? next.origin.city}?`;
  return `Change ${fields.join(", ")}?`;
}

function onEditBrief(s: TripState, a: Of<"edit_brief">): void {
  const next = mergeBrief(s.trip.brief, a.patch);
  const fields = changedFields(s.trip.brief, next);
  if (fields.length === 0) return;
  const affected = affectedByBrief(s, next);
  if (affected.length > 0 && !a.confirmed) {
    // Consequential: show what it touches first. Accepting the gate re-dispatches this action with confirmed = true.
    for (const c of s.cards) if (c.payload.type === "gate" && (c.state === "shown" || c.state === "candidate")) retireCard(s, c);
    emitCard(
      s,
      {
        type: "gate", gate: "change_brief", title: gateTitle(next, fields),
        detail: "Prices are re-checked and your current picks are tried first. You are only asked again if something no longer holds.",
        impact: impactFor(s, next, fields, affected), pendingAction: { type: "edit_brief", patch: a.patch, confirmed: true },
        confirmLabel: fields.includes("dates") ? "Move dates" : "Apply change", cancelLabel: "Cancel",
      },
      { slotId: "brief", score: { readiness: 1, urgency: 1 } },
    );
    s.event("gate.opened", { gate: "change_brief", fields, affected: affected.map((x) => x.slotId) });
    return;
  }
  // Applied (confirmed, or nothing decided depends on it): an older gate about the brief is moot.
  for (const c of s.cards) if (c.payload.type === "gate" && c.payload.gate === "change_brief" && (c.state === "shown" || c.state === "candidate")) retireCard(s, c);
  applyBrief(s, next);
}

function onGate(s: TripState, a: Of<"gate">): void {
  const card = needCard(s, a.cardId, "gate");
  card.payload.accepted = a.accept;
  card.state = "answered";
  s.event("gate.resolved", { cardId: card.id, accepted: a.accept });
  if (card.payload.gate === "lock") {
    // Over budget: "lock anyway" records the total agreed to; the other answer lists where the money could come from.
    if (a.accept) {
      s.meta.overBudgetOk = currentBudget(s).total;
      // The review stepped back while the question was on screen: it is the card the lock is made from, so it returns first.
      const review = [...s.cards].reverse().find((c) => c.payload.type === "review" && c.state === "candidate");
      if (review && !s.cards.some((c) => c.payload.type === "review" && c.state === "shown")) showCard(s, review);
    } else say(s, savingsText(s));
  }
  if (a.accept && card.payload.pendingAction != null) applyInternal(s, card.payload.pendingAction, "gate");
}

/* ------------------------------------------------------------------ */
/* Taste                                                                */
/* ------------------------------------------------------------------ */

function onDuelPick(s: TripState, a: Of<"duel_pick">): void {
  const card = needCard(s, a.cardId, "duel");
  const p = card.payload;
  p.picked = a.choice;
  card.state = "answered";
  if (a.choice === "skip") { s.meta.duels.skipsInRow++; return; }
  s.meta.duels.skipsInRow = 0;
  const side = a.choice === "a" ? p.a : p.b;
  const seq = s.event("taste.updated", { source: "duel", trait: p.trait, delta: side.delta, label: side.label });
  s.taste = algos.applyTasteEvidence(s.taste, { trait: p.trait, delta: side.delta, why: `Picked "${side.label}"`, seq });
  // What was just learned shapes the cards that have not been shown yet.
  rerankPending(s);
}

/** `vibe_pick`: every tile tapped on the vibe board is a small piece of taste evidence. No taps = skipped. */
function onVibePick(s: TripState, a: Of<"vibe_pick">): void {
  const card = needCard(s, a.cardId, "vibe_board");
  const p = card.payload;
  const picks = [...new Set(a.picks)].filter((id) => p.tiles.some((t) => t.id === id));
  p.picked = picks;
  card.state = "answered";
  if (picks.length === 0) { s.meta.duels.skipsInRow += 2; return; } // skipping the board is as clear as skipping two duels
  for (const id of picks) {
    const tile = p.tiles.find((t) => t.id === id);
    if (!tile) continue;
    const seq = s.event("taste.updated", { source: "vibe_board", trait: tile.trait, delta: tile.delta, label: tile.label });
    s.taste = algos.applyTasteEvidence(s.taste, { trait: tile.trait, delta: tile.delta, why: `Tapped "${tile.label}"`, seq });
  }
  rerankPending(s);
}

/**
 * `hesitate`: the traveler has been looking at a card for a while. The Concierge says one helpful thing, once per
 * card: why the pick, and how to see the options side by side. Templates only; nothing is searched or asked.
 */
function onHesitate(s: TripState, a: Of<"hesitate">): void {
  const card = s.card(a.cardId);
  if (!card || card.state !== "shown" || card.meta.hesitated) return;
  const p = card.payload;
  let line: string | null = null;
  if (p.type === "options" && p.chosenId == null) {
    const pick = s.option(p.pickId);
    const why = frag(p.because || pick?.because);
    if (pick) line = `No rush: my pick is ${pick.title}${why ? `, ${lowerFirst(why)}` : ""}. ${p.optionIds.length >= 2 ? 'Say "compare" and I\'ll line the options up side by side.' : 'Tap "You pick" and I\'ll take it for you.'}`;
  } else if (p.type === "day_plan" && !p.accepted) line = "No rush. Tell me what to change on any day, or accept it now and adjust later.";
  else if (p.type === "dining" && !p.accepted) line = "No rush. These are suggestions near each day's route; accept them and swap any of them later.";
  else if (p.type === "checklist" && !p.accepted) line = "No rush. Nothing here is urgent today; accept the list and I'll keep the reminders.";
  else if (p.type === "review" && !p.locked) line = p.canLock ? "No rush. Locking keeps everything editable: you can amend any part afterwards." : "No rush. Clear the blockers above and the plan can lock.";
  else if (p.type === "ask") line = "No rush. A rough answer is enough to start; everything stays editable.";
  if (!line) return;
  card.meta.hesitated = true;
  say(s, line);
  s.event("engagement.hesitate", { cardId: card.id, type: p.type, slotId: card.slotId });
}

/* ------------------------------------------------------------------ */
/* Decisions                                                            */
/* ------------------------------------------------------------------ */

function usableOption(s: TripState, slot: SlotRec, optionId: string): OptionRec {
  const opt = s.option(optionId);
  if (!opt || opt.slotId !== slot.slotId) throw new EngineError("unknown_option", "That option is not part of this decision.");
  if (opt.status === "rejected" || opt.status === "expired") throw new EngineError("option_gone", "That option is no longer on offer.");
  return opt;
}

function needOpen(s: TripState, slot: SlotRec, allowDecided = true): void {
  if (slot.kind === "brief" || slot.kind === "review") throw new EngineError("bad_slot", "That is not something to choose.");
  if (slot.speculative && slot.kind !== "route") throw new EngineError("not_ready", `${s.slotMeta(slot.slotId).label} comes after the decisions before it.`);
  if (!(slot.status === "options_ready" || (allowDecided && slot.status === "decided"))) throw new EngineError("not_ready", `${s.slotMeta(slot.slotId).label} has no options to choose from yet.`);
}

function onChoose(s: TripState, a: Of<"choose">): void {
  const slot = needSlot(s, a.slotId);
  needOpen(s, slot);
  const opt = usableOption(s, slot, a.optionId);
  if (slot.status === "decided" && slot.decision?.optionId === opt.id) return;
  const card = cardForSlot(s, slot.slotId) ?? null;
  const shownIds = card?.payload.type === "options" ? card.payload.optionIds : [];
  const alternatives = s.optionsOf(slot.slotId).filter((o) => o.id !== opt.id && shownIds.includes(o.id) && o.status !== "rejected");
  const seq = decide(s, slot, { optionId: opt.id, by: "user", reason: a.reason ?? null, card });
  learnFromChoice(s, opt, alternatives, seq);
  rerankPending(s);
  s.meta.delegatesInRow = 0;
  if (slot.kind === "stay") memoryFromStayChoice(s, opt, alternatives);
}

function onAccept(s: TripState, a: Of<"accept">): void {
  const card = s.card(a.cardId);
  if (!card) throw new EngineError("unknown_card", "That card does not exist.");
  if (card.state !== "shown") throw new EngineError("card_closed", "That card is no longer open.");
  const p = card.payload;
  if (p.type === "options") return onChoose(s, { type: "choose", slotId: p.slotId, optionId: p.pickId });
  if (p.type !== "day_plan" && p.type !== "dining" && p.type !== "checklist") throw new EngineError("bad_card", "That card cannot be accepted.");
  const slot = needSlot(s, p.slotId);
  needOpen(s, slot, false);
  usableOption(s, slot, p.optionId);
  decide(s, slot, { optionId: p.optionId, by: "user", card });
  s.meta.delegatesInRow = 0;
}

function onDelegate(s: TripState, a: Of<"delegate">): void {
  const slot = needSlot(s, a.slotId);
  needOpen(s, slot, false);
  const card = cardForSlot(s, slot.slotId);
  if (!card || (card.state !== "shown" && card.state !== "candidate")) throw new EngineError("not_ready", "Nothing to pick from yet.");
  const p = card.payload;
  const optionId = p.type === "options" ? p.pickId : p.type === "day_plan" || p.type === "dining" || p.type === "checklist" ? p.optionId : null;
  if (!optionId) throw new EngineError("bad_slot", "That is not something I can pick for you.");
  const opt = usableOption(s, slot, optionId);
  const because = frag(p.type === "options" ? p.because || opt.because : opt.because);
  decide(s, slot, { optionId: opt.id, by: "delegated", reason: because || "Best fit for your brief", card });
  s.meta.delegatesInRow++;
  // Free-form reasons (the strategist's) read better as their own sentence than spliced after a comma.
  const lead = slot.kind === "route" || !because ? `Done: ${opt.title}.` : `Done: ${opt.title}, ${lowerFirst(because)}.`;
  say(s, slot.kind === "route" && because ? `${lead} ${sentence(because)}` : `${lead} Easy to change.`);
  // Two "you pick" in a row (the number is a flag): offer to finish the rest, one tap, once per trip.
  const after = s.flags["express.offer_after_delegations"];
  const left = s.slots.some((x) => x.required && x.kind !== "review" && !isDecided(x) && x.status !== "waived");
  if (after > 0 && s.meta.delegatesInRow >= after && !s.meta.expressOffered && !s.meta.flags.express && left) {
    s.meta.expressOffered = true;
    emitCard(
      s,
      { type: "notice", severity: "info", title: "Want me to finish the rest?", detail: "I'll take the best fit for everything still open and bring you one plan to review. Every pick stays easy to change.", choices: [{ value: "express", label: "Plan it for me" }, { value: "keep", label: "I'll keep choosing" }] },
      { meta: { key: "express_offer", defaultChoice: "keep", actions: { express: { type: "express" } } }, score: { urgency: 0.6 } },
    );
    s.event("engagement.express_offered", { after });
  }
}

function onReject(s: TripState, a: Of<"reject">): void {
  const slot = needSlot(s, a.slotId);
  if (slot.kind === "brief" || slot.kind === "review") throw new EngineError("bad_slot", "That is not something to reject.");
  const opt = usableOption(s, slot, a.optionId);
  const reason = a.reason?.trim() || null;
  if (slot.kind === "days" || slot.kind === "dining" || slot.kind === "logistics") {
    return onRefine(s, { type: "refine", slotId: slot.slotId, text: reason ?? "Try a different take on this." });
  }
  const wasChosen = slot.decision?.optionId === opt.id && isDecided(slot);
  opt.status = "rejected";
  opt.rejection = reason;
  opt.role = null;
  // Rejection reasons are hard filters for this slot from now on.
  s.slotMeta(slot.slotId).constraints.push(reason ? `Not like "${opt.title}": ${reason}` : `Not "${opt.title}"`);
  s.event("option.rejected", { slotId: slot.slotId, optionId: opt.id, reason });
  memoryFromRejection(s, opt, reason);
  if (wasChosen) undecide(s, slot, null);

  const card = cardForSlot(s, slot.slotId);
  const open = card && (card.state === "shown" || card.state === "candidate") && card.payload.type === "options" ? card : null;
  const rest = open && open.payload.type === "options" ? open.payload.optionIds.filter((id) => id !== opt.id && s.option(id)?.status === "proposed") : [];
  if (open && open.payload.type === "options" && rest.length > 0) {
    open.payload.optionIds = rest;
    if (open.payload.pickId === opt.id) {
      const pick = s.option(rest[0]);
      open.payload.pickId = rest[0] as string;
      open.payload.because = pick?.because ?? "";
    }
    // The remaining options were researched without that one in mind and still stand.
    slot.inputsHash = expectedHash(s, slot.slotId) ?? slot.inputsHash;
    return;
  }
  // Nothing left to show: look again with the rejection as a constraint.
  resetSlot(s, slot, { remove: false });
  s.event("slot.refined", { slotId: slot.slotId, text: reason, auto: true });
}

function onRefine(s: TripState, a: Of<"refine">): void {
  const slot = needSlot(s, a.slotId);
  const text = a.text.trim();
  if (!text) throw new EngineError("invalid_refine", "Tell me what to change.");
  if (slot.kind === "brief" || slot.kind === "review") throw new EngineError("bad_slot", "That cannot be refined. Change the brief instead.");
  // What a refine says about how the traveler travels ("no flight legs", "by train") is a rule for getting there,
  // whichever card it was typed on: it is kept with the brief and the journey is looked at again under it.
  const rest = noteTravelWish(s, slot, text);
  if (rest === null) return;
  if (slot.kind === "days") return refineDays(s, slot, rest, a.dayIndex ?? null, a.ops ?? null);
  // "Closer" and "cheaper" mean closer and cheaper than the pick that was on the table: the search is told what that was.
  const card = cardForSlot(s, slot.slotId);
  const pick = s.option(slot.decision?.optionId) ?? (card?.payload.type === "options" ? s.option(card.payload.pickId) : undefined);
  let versus = "";
  if (pick?.data.kind === "stay") versus = ` (compared with ${pick.data.name}: ${money(pick.data.price.amount)} a night${pick.data.walkMinToCenter != null ? `, a ${Math.round(pick.data.walkMinToCenter)}-minute walk from the centre` : ""}; offer places that beat it on this)`;
  else if (pick?.data.kind === "flights") versus = ` (compared with ${pick.title}: leaves ${pick.data.outbound.departLocal?.slice(11, 16) ?? "?"}, returns ${pick.data.inbound.departLocal?.slice(11, 16) ?? "?"}, ${money(pick.data.price.amount)})`;
  const meta = s.slotMeta(slot.slotId);
  meta.refines = (meta.refines ?? 0) + 1;
  meta.constraints.push(`${text}${versus}`);
  // Three refines on one slot: the options keep missing. Widen the search and ask one sharper question, once.
  if (meta.refines >= 3 && !meta.sharpAsked && SHARP[slot.kind]) {
    meta.sharpAsked = true;
    meta.constraints.push("Earlier results kept missing: widen the search (other areas, other providers, other styles) rather than more of the same");
    const sharp = SHARP[slot.kind] as { ask: string; chips: { value: string; label: string; text: string }[] };
    emitCard(
      s,
      { type: "notice", severity: "info", title: sharp.ask, detail: `That is ${plural(meta.refines, "change")} to ${lowerFirst(meta.label)}, so I'm searching wider this time. One answer here tells me what to put first.`, choices: sharp.chips.map((c) => ({ value: c.value, label: c.label })) },
      { meta: { key: `sharp:${slot.slotId}`, actions: Object.fromEntries(sharp.chips.map((c) => [c.value, { type: "refine", slotId: slot.slotId, text: c.text }])) }, score: { urgency: 0.7 } },
    );
    s.event("engagement.sharper_question", { slotId: slot.slotId, refines: meta.refines });
  }
  const wants = /\b(closer|nearer|more central|walkable)\b/i.test(text) ? "closer" : /\b(cheaper|less expensive|lower price)\b/i.test(text) ? "cheaper" : null;
  s.slotMeta(slot.slotId).compare = pick && pick.data.kind === "stay" && wants ? { optionId: pick.id, wants } : null;
  resetSlot(s, slot, { remove: false });
  s.event("slot.refined", { slotId: slot.slotId, text });
}

/** The one sharper question for a slot whose options keep missing the mark. */
const SHARP: Partial<Record<SlotRec["kind"], { ask: string; chips: { value: string; label: string; text: string }[] }>> = {
  stay: { ask: "What matters most for this stay?", chips: [
    { value: "price", label: "Price", text: "Price matters most: put the cheapest good places first" },
    { value: "location", label: "Location", text: "Location matters most: closest to the centre first" },
    { value: "character", label: "Character", text: "Character matters most: distinctive, well-reviewed places first" },
  ] },
  flights: { ask: "What matters most for the flights?", chips: [
    { value: "price", label: "Price", text: "Price matters most: cheapest sensible itinerary first" },
    { value: "time", label: "Shortest trip", text: "Total travel time matters most: fewest stops and shortest duration first" },
    { value: "schedule", label: "Good hours", text: "Departure and arrival hours matter most: no red-eyes, daytime arrivals first" },
  ] },
  route: { ask: "What should this trip be about?", chips: [
    { value: "slow", label: "Fewer moves", text: "Fewer bases matter most: one or two places, no rushing" },
    { value: "variety", label: "See more", text: "Variety matters most: cover more ground" },
    { value: "easy", label: "Easy logistics", text: "Easy logistics matter most: short transfers, simple flights" },
  ] },
};

/**
 * Takes what a refine says about the way of travelling out of it and makes it a rule: "flying" joins the brief's
 * avoid list, the words are kept for the journey search, and a journey already chosen that breaks the rule is put
 * back on the table (researched again without flights). Returns the rest of the request for the slot it was typed
 * on, or null when the request was only about travelling and has been dealt with.
 */
function noteTravelWish(s: TripState, slot: SlotRec, text: string): string | null {
  if (slot.kind === "flights") {
    // On the journey card itself the words are already a constraint of the search; "no flights" also joins the brief.
    if (travelWishOf(text).noFly && !s.trip.brief.hard.avoid.some((x) => /^fly/i.test(x))) s.trip.brief = { ...s.trip.brief, hard: { ...s.trip.brief.hard, avoid: [...s.trip.brief.hard.avoid, "flying"] } };
    return text;
  }
  const clauses = text.split(/;\s*|\n+|(?<=[.!?])\s+/).map((c) => c.trim()).filter(Boolean);
  const about = clauses.filter((c) => { const w = travelWishOf(c); return w.noFly || w.wanted !== null; });
  if (about.length === 0) return text;
  const wish = travelWishOf(about.join(". "));
  s.meta.travelSaid = [...(s.meta.travelSaid ?? []), ...about].slice(-6);
  if (wish.noFly && !s.trip.brief.hard.avoid.some((x) => /^fly/i.test(x))) s.trip.brief = { ...s.trip.brief, hard: { ...s.trip.brief.hard, avoid: [...s.trip.brief.hard.avoid, "flying"] } };
  s.event("brief.updated", { fields: ["travel"], noFly: wish.noFly, wanted: wish.wanted, from: "refine" });
  const getting = s.slot("flights");
  if (getting && !isLocked(s)) {
    const broken = wayBreaksWish(s);
    const open = getting.status === "waived" || getting.status === "failed" || (isDecided(getting) && broken !== null) || (!isDecided(getting) && getting.status !== "empty");
    if (open) {
      s.slotMeta("flights").guard = [];
      resetSlot(s, getting, { remove: false });
      say(s, wish.noFly ? "No flying, understood: I'm looking at the ways to get there by land, and the days will follow whichever you pick." : `Understood: I'm looking at getting there by ${wish.wanted ?? "that way"}, and the days will follow.`);
      s.event("slot.refined", { slotId: "flights", text: about.join("; "), auto: true });
    }
  }
  const rest = clauses.filter((c) => !about.includes(c)).join("; ");
  return rest.trim() ? rest : null;
}

/** Days are refined in place: the Composer gets the current plan and (optionally) the one day that may change. */
function refineDays(s: TripState, slot: SlotRec, text: string, dayIndex: number | null, given: RefineOp[] | null = null): void {
  const R = workingRoute(s);
  const cur = chosenOption(s, "days") ?? s.optionsOf("days").filter((o) => o.status === "proposed").pop() ?? null;
  if (!R || !cur || cur.data.kind !== "days" || s.meta.days == null) throw new EngineError("not_ready", "The day plan is not ready to refine yet.");
  if (dayIndex != null && !cur.data.days.some((d) => d.index === dayIndex)) throw new EngineError("invalid_refine", `There is no day ${dayIndex + 1} in this plan.`);
  const wasDecided = isDecided(slot);
  const before = s.slotMeta("days").constraints.length;
  s.slotMeta("days").constraints.push(dayIndex != null ? `Day ${dayIndex + 1}: ${text}` : text);
  const hash = expectedHash(s, "days");
  if (!hash) {
    s.slotMeta("days").constraints.length = before;
    throw new EngineError("not_ready", "Something the day plan depends on is still being worked out.");
  }
  cancelTasks(s, (t) => t.slotId === "days" && t.agent !== "experience_curator");
  if (wasDecided) {
    s.slotMeta("days").prior = { optionId: cur.id, by: slot.decision?.by ?? "user", reason: `Refined: ${text}`, name: null, amount: null };
  } else {
    retireSlotCards(s, "days");
  }
  slot.decision = null;
  cur.status = "proposed";
  slot.status = "researching";
  slot.inputsHash = hash;
  s.meta.history = s.meta.history.filter((h) => h.slotId !== "days");
  // A request that is word for word one or more fix buttons carries the operations those buttons were made from.
  const ops = given && given.length > 0 ? given : opsOfFixes(s, text);
  dropUnmet(s);
  s.meta.days = { hash, schedule: cur.data.days, unused: cur.data.unusedActivityIds, refine: { text, dayIndex, ...(ops ? { ops } : {}) }, base: cur.data.days };
  s.event("slot.refined", { slotId: "days", text, dayIndex });
  // Something asked for by name that is not among what was researched is looked up first (one search for one base,
  // no model call); the refine carries on when the answer is back, found or not.
  const want = requestedHints(text, cur.data.days, allActivities(s), dayIndex).find?.[0];
  if (want) {
    const onDay = want.dayIndex ?? dayIndex;
    const baseId = (onDay != null ? cur.data.days.find((d) => d.index === onDay)?.baseId : null) ?? R.data.bases[0]?.id ?? "";
    const key = `find:${inputsHash({ name: want.name.toLowerCase(), baseId, hash, n: s.slotMeta("days").constraints.length })}`;
    s.meta.days.finding = { key, name: want.name, dayIndex: want.dayIndex, baseId };
    const known = (s.meta.activities?.items ?? []).filter((x) => x.baseId === baseId);
    ensureTask(s, { agent: "experience_curator", slotId: "days", hash: key, input: { ...curatorIn(s, R.data), find: { name: want.name, baseId, known } }, speculative: slot.speculative });
    return;
  }
  ensureTask(s, { agent: "composer", slotId: "days", hash, input: composerIn(s, R.data, cur.data.days, { text, dayIndex }), speculative: slot.speculative });
}

function onExpress(s: TripState): void {
  if (s.meta.flags.express) return;
  s.meta.flags.express = true;
  for (const c of s.cards) {
    // "Plan it for me" does not wait on an optional question: the budget stays as assumed.
    if ((c.state === "shown" || c.state === "candidate") && c.payload.type === "ask" && c.payload.questions.every((q) => q.id === BUDGET_Q)) {
      for (const q of c.payload.questions) q.answer = q.answer ?? "skip";
      if (c.state === "shown") c.state = "answered"; else retireCard(s, c);
      continue;
    }
    if (c.state !== "shown") continue;
    if (c.payload.type === "duel" || c.payload.type === "discovery" || c.payload.type === "vibe_board") c.state = "retired";
    else if (c.payload.type === "notice" && c.payload.choices.length > 0 && c.payload.choice == null && c.meta.defaultChoice) {
      c.payload.choice = c.meta.defaultChoice;
      c.state = "answered";
    }
  }
  say(s, "On it. I'll take the best fit for everything that's open and bring you one plan to review.");
}

function onDiscovery(s: TripState, a: Of<"discovery">): void {
  const card = needCard(s, a.cardId, "discovery");
  card.payload.accepted = a.accept;
  card.state = "answered";
  if (!a.accept) {
    // "No thanks" also keeps the same thing out of the day plan when the curated pool happens to contain it.
    const declined = s.meta.discovery.declined ?? [];
    if (!declined.some((x) => x.id === card.payload.discoveryId)) s.meta.discovery.declined = [...declined, { id: card.payload.discoveryId, title: card.payload.title }];
    s.event("discovery.declined", { discoveryId: card.payload.discoveryId, title: card.payload.title });
    return;
  }
  const d = s.meta.discovery.pool.find((x) => x.id === card.payload.discoveryId);
  if (!d) return;
  if (!s.meta.discovery.accepted.some((x) => x.id === d.id)) s.meta.discovery.accepted.push(d);
  s.event("discovery.added", { discoveryId: d.id, dayIndex: d.suggestedDayIndex, title: d.title });
}

function onNoticeChoice(s: TripState, a: Of<"notice_choice">): void {
  const card = needCard(s, a.cardId, "notice");
  if (!card.payload.choices.some((c) => c.value === a.choice)) throw new EngineError("invalid_choice", "That is not one of the choices.");
  if (card.payload.choice != null) throw new EngineError("card_closed", "That was already answered.");
  card.payload.choice = a.choice;
  card.state = "answered";
  // "Keep the plan as it is" on what could not be done: the traveler has seen it, so it no longer holds up the lock.
  const key = card.meta.key ?? "";
  if (key.startsWith(UNMET)) acknowledgeUnmet(s, key.slice(UNMET.length).split(",").filter(Boolean));
  const clash = card.meta.clash;
  if (clash) {
    if (a.choice === "skip") {
      const d = s.meta.discovery.accepted.find((x) => x.id === clash.discoveryId);
      s.meta.discovery.accepted = s.meta.discovery.accepted.filter((x) => x.id !== clash.discoveryId);
      if (d && !(s.meta.discovery.declined ?? []).some((x) => x.id === d.id)) s.meta.discovery.declined = [...(s.meta.discovery.declined ?? []), { id: d.id, title: d.title }];
      s.meta.findClash = { ...(s.meta.findClash ?? {}), [clash.discoveryId]: "skipped" };
      s.event("discovery.declined", { discoveryId: clash.discoveryId, reason: "clash" });
    } else {
      const meta = s.slotMeta("flights");
      if (clash.returnNotBefore) meta.returnNotBefore = clash.returnNotBefore;
      if (clash.arriveNotAfter) meta.arriveNotAfter = clash.arriveNotAfter;
      s.meta.findClash = { ...(s.meta.findClash ?? {}), [clash.discoveryId]: "asked" };
    }
  }
  const follow = card.meta.actions?.[a.choice];
  if (follow != null) applyInternal(s, follow, "notice");
}

function onChecklistSet(s: TripState, a: Of<"checklist_set">): void {
  const card = needCard(s, a.cardId, "checklist", ["shown", "answered"]);
  const item = card.payload.items.find((i) => i.id === a.itemId);
  if (!item) throw new EngineError("unknown_item", "That checklist item does not exist.");
  if (item.choices.length > 0 && !item.choices.includes(a.choice)) throw new EngineError("invalid_choice", "That is not one of the choices for this item.");
  item.choice = a.choice;
  const opt = s.option(card.payload.optionId);
  if (opt && opt.data.kind === "logistics") {
    const it = opt.data.items.find((i) => i.id === a.itemId);
    if (it) it.choice = a.choice;
  }
}

function onMemoryAnswer(s: TripState, a: Of<"memory_answer">): void {
  const card = needCard(s, a.cardId, "memory_prompt");
  card.payload.choice = a.choice;
  card.state = "answered";
  if (a.choice === "remember") {
    s.memoryOps.push({ key: card.payload.key, label: card.payload.label, value: card.payload.value, drop: card.meta.drop, from: card.meta.from });
    s.event("memory.saved", { key: card.payload.key, ...(card.meta.from ? { from: card.meta.from } : {}) });
  }
}

/**
 * Backtracking: going back to an earlier decision shows what it touches before anything is reopened (and before a
 * locked trip is put into amend mode). Returns true when the gate was shown instead of reopening.
 */
function backtrackGate(s: TripState, slotId: string): boolean {
  const slot = s.slot(slotId);
  if (!slot || !isDecided(slot) || isExternal(slot) || slot.kind === "brief" || slot.kind === "review") return false;
  const impact = algos.previewImpact({ slots: s.slots, changed: { slotId } });
  if (impact.reopens.length + impact.rechecks.length === 0) return false;
  for (const c of s.cards) if (c.payload.type === "gate" && (c.state === "shown" || c.state === "candidate")) retireCard(s, c);
  const label = s.slotMeta(slotId).label;
  emitCard(
    s,
    {
      type: "gate", gate: "change_brief", title: `Reopen ${lowerFirst(label)}?`,
      detail: "Later decisions were made around this one. Your current picks are tried first; you are only asked again if something no longer holds.",
      impact, pendingAction: { type: "reopen", slotId, confirmed: true }, confirmLabel: `Reopen ${lowerFirst(label)}`, cancelLabel: "Keep it",
    },
    // On a locked trip the Director is not queueing anything, so the gate is shown at once.
    { slotId, score: { readiness: 1, urgency: 1 }, ...(isLocked(s) ? { state: "shown" as const } : {}) },
  );
  s.event("gate.opened", { gate: "reopen", slotId, reopens: impact.reopens, rechecks: impact.rechecks });
  return true;
}

function onReopen(s: TripState, a: Of<"reopen">): void {
  const slot = needSlot(s, a.slotId);
  if (slot.kind === "brief" || slot.kind === "review") throw new EngineError("bad_slot", "Change the brief to revisit that.");
  s.event("slot.reopened", { slotId: slot.slotId, reason: "user" });
  if (slot.status === "waived" || slot.status === "failed" || slot.status === "empty" || isExternal(slot)) {
    const meta = s.slotMeta(slot.slotId);
    if (slot.status === "failed" && (meta.guard ?? []).length > 0) {
      // The answers that failed the sanity checks are stored: "Try again" must mean a fresh search, not a replay of them.
      meta.guard = [];
      meta.nonce = `retry:${s.trip.lastSeq + s.events.length}`;
    }
    resetSlot(s, slot, { remove: false });
    return;
  }
  if (!isDecided(slot)) {
    if (slot.status === "stale") { resetSlot(s, slot, { remove: false }); return; }
    throw new EngineError("not_decided", `${s.slotMeta(slot.slotId).label} is already open.`);
  }
  const opt = s.option(slot.decision?.optionId);
  if (opt && opt.status === "chosen") opt.status = "proposed";
  slot.decision = null;
  slot.status = "options_ready";
  s.meta.history = s.meta.history.filter((h) => h.slotId !== slot.slotId);
  retireSlotCards(s, slot.slotId, true);
  const card = rebuildSlotCard(s, slot.slotId, { pre: `Reopened ${lowerFirst(s.slotMeta(slot.slotId).label)}. Here is what's on the table.` });
  if (!card) resetSlot(s, slot, { remove: false });
}

function onWaive(s: TripState, a: Of<"waive">): void {
  const slot = needSlot(s, a.slotId);
  if (slot.kind === "brief" || slot.kind === "route" || slot.kind === "review") throw new EngineError("bad_slot", "That part of the trip cannot be skipped.");
  resetSlot(s, slot, { remove: false });
  slot.status = "waived";
  s.event("slot.waived", { slotId: slot.slotId });
  if (s.trip.status === "draft") s.trip.status = "planning";
}

function onBringOwn(s: TripState, a: Of<"bring_own">): void {
  const slot = needSlot(s, a.slotId);
  if (slot.kind === "brief" || slot.kind === "route" || slot.kind === "review") throw new EngineError("bad_slot", "That cannot be brought from outside.");
  resetSlot(s, slot, { remove: false });
  decide(s, slot, { optionId: null, by: "external", reason: "Booked outside the planner", external: a.details, quiet: true });
}

function onUndo(s: TripState): void {
  const h = s.meta.history[s.meta.history.length - 1];
  const slot = h ? s.slot(h.slotId) : undefined;
  if (!h || !slot || !isDecided(slot)) {
    if (h) s.meta.history.pop();
    throw new EngineError("nothing_to_undo", "There is nothing to undo.");
  }
  s.meta.history.pop();
  undecide(s, slot, h.cardId);
  const card = cardForSlot(s, slot.slotId);
  if (!card || !(card.state === "shown" || card.state === "candidate")) rebuildSlotCard(s, slot.slotId);
  s.meta.delegatesInRow = 0;
  s.event("decision.undone", { slotId: slot.slotId, seq: h.seq, optionId: h.optionId });
}

function onFocus(s: TripState, a: Of<"focus">): void {
  const slot = needSlot(s, a.slotId);
  if (slot.kind === "brief" || slot.kind === "review") throw new EngineError("bad_slot", "That cannot be brought forward.");
  s.meta.flags.focus = slot.slotId;
}

function onExplain(s: TripState, a: Of<"explain">): void {
  const slot = needSlot(s, a.slotId);
  const label = s.slotMeta(slot.slotId).label;
  const card = cardForSlot(s, slot.slotId);
  const pickId = slot.decision?.optionId ?? (card?.payload.type === "options" ? card.payload.pickId : null);
  const opt = s.option(pickId) ?? s.optionsOf(slot.slotId).find((o) => o.status === "proposed" || o.status === "chosen");
  if (!opt) { say(s, `Nothing to explain for ${lowerFirst(label)} yet. I'm still working on it.`); return; }
  const others = s.optionsOf(slot.slotId).filter((o) => o.id !== opt.id && o.scores && (o.status === "proposed" || o.status === "chosen"));
  const runner = others.sort((x, y) => (y.scores?.total ?? 0) - (x.scores?.total ?? 0))[0];
  const why = frag(opt.because) || frag(slot.decision?.reason) || "it was the strongest overall match for your brief";
  const first = `${opt.title}: ${lowerFirst(why)}.`;
  const scores = scoreLine(opt.scores);
  let second = "";
  if (scores && runner?.scores && opt.scores) {
    const gap = Math.round((opt.scores.total - runner.scores.total) * 100);
    second = gap >= 0 ? ` It scored ${scores}, ${gap} ${gap === 1 ? "point" : "points"} ahead of ${runner.title}.` : ` It scored ${scores}; ${runner.title} scored higher overall, and this was the call made.`;
  } else if (scores) second = ` It scored ${scores}.`;
  else if (slot.decision?.by === "external") second = " You brought this one yourself.";
  say(s, first + second);
}
