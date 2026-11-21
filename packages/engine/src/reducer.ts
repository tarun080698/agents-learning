import { Action } from "@trip/protocol";
import type { ActionType, Assumption, Brief, ImpactPreview } from "@trip/protocol";
import { algos, inputsHash } from "./algos";
import { resolveOrigin } from "./airports";
import { applyBrief, changedFields, mergeBrief, withoutDisplay } from "./brief";
import { rebuildSlotCard } from "./cards";
import { composerIn, conciergeIn } from "./context";
import { defaultStartForMonth, fmtDay, fmtRange, monthLabel, parseDatesAnswer, todayIso } from "./dates";
import { EngineError } from "./errors";
import { amendTrip, beginAmend, lockTrip, startPriceRecheck } from "./lock";
import { memoryFromRejection, memoryFromStayChoice } from "./memory";
import {
  cancelTasks, cardForSlot, decide, emitCard, isDecided, isExternal, isLocked, learnFromChoice, resetSlot, retireCard, retireSlotCards, say, undecide,
} from "./ops";
import { rerankPending } from "./ranking";
import { affectedByBrief, chosenOption, expectedHash, workingRoute } from "./slots";
import type { CardRec, OptionRec, SlotRec, TripState } from "./state";
import { ensureTask } from "./tasks";
import { frag, lowerFirst, money, plural, scoreLine, sentence } from "./text";

type Of<T extends ActionType> = Extract<Action, { type: T }>;

const ALLOWED_WHEN_LOCKED: ReadonlySet<ActionType> = new Set<ActionType>(["say", "amend", "explain", "checklist_set", "memory_answer"]);
/** Edits that reopen a locked trip by themselves: everything stays editable, and re-locking bumps the version. */
const AMENDS_WHEN_LOCKED: ReadonlySet<ActionType> = new Set<ActionType>(["reopen", "edit_brief", "bring_own", "refine"]);
/** Actions that do not touch the plan, so a lock waiting on a price re-check stays pending through them. */
const PASSIVE: ReadonlySet<ActionType> = new Set<ActionType>(["say", "explain", "checklist_set", "memory_answer", "duel_pick", "notice_choice", "lock"]);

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
  // Showing prices in another currency changes no plan: it applies at once, on a locked trip too, with no amendment,
  // no gate and nothing reopened. (The rate itself is looked up outside the tick.)
  if (action.type === "edit_brief") {
    const next = mergeBrief(s.trip.brief, action.patch);
    if (changedFields(s.trip.brief, next).length > 0 && changedFields(withoutDisplay(s.trip.brief), withoutDisplay(next)).length === 0) {
      applyBrief(s, next);
      return;
    }
  }
  if (isLocked(s)) {
    if (AMENDS_WHEN_LOCKED.has(action.type)) {
      if (!checkAmend(s, action)) return;
      beginAmend(s, `Edit after lock: ${action.type}`);
      say(s, `Reopened for changes. Version ${s.trip.version} stays as it was until you lock again.`);
    } else if (!ALLOWED_WHEN_LOCKED.has(action.type)) throw new EngineError("locked", "This trip is locked. Amend it to make changes.");
  }
  if (!PASSIVE.has(action.type)) s.meta.lockRecheck = null;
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
    case "lock": return startPriceRecheck(s) ? undefined : lockTrip(s);
    case "amend": return amendTrip(s, action.text);
    case "focus": return onFocus(s, action);
    case "explain": return onExplain(s, action);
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

function onSay(s: TripState, a: Of<"say">): void {
  emitCard(s, { type: "user_message", text: a.text }, { state: "shown" });
  ensureTask(s, { agent: "concierge", slotId: null, hash: inputsHash({ text: a.text, seq: s.trip.lastSeq + s.events.length }), input: conciergeIn(s, a.text) });
}

function onAnswer(s: TripState, a: Of<"answer">): void {
  const card = needCard(s, a.cardId, "ask");
  const today = todayIso();
  const patch: Record<string, unknown> = {};
  const answered: [string, string][] = [];
  let monthStart: string | null = null;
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
    }
    answered.push([qid, value]);
  }
  if (answered.length === 0) throw new EngineError("invalid_answer", "No answer given.");
  let next = mergeBrief(s.trip.brief, patch);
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
  if (s.meta.delegatesInRow >= 2 && !s.meta.expressOffered) {
    s.meta.expressOffered = true;
    say(s, `${lead} Want me to finish the rest? Tap "Plan it for me".`);
  } else {
    say(s, slot.kind === "route" && because ? `${lead} ${sentence(because)}` : `${lead} Easy to change.`);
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
  if (slot.kind === "days") return refineDays(s, slot, text, a.dayIndex ?? null);
  // "Closer" and "cheaper" mean closer and cheaper than the pick that was on the table: the search is told what that was.
  const card = cardForSlot(s, slot.slotId);
  const pick = s.option(slot.decision?.optionId) ?? (card?.payload.type === "options" ? s.option(card.payload.pickId) : undefined);
  let versus = "";
  if (pick?.data.kind === "stay") versus = ` (compared with ${pick.data.name}: ${money(pick.data.price.amount)} a night${pick.data.walkMinToCenter != null ? `, a ${Math.round(pick.data.walkMinToCenter)}-minute walk from the centre` : ""}; offer places that beat it on this)`;
  else if (pick?.data.kind === "flights") versus = ` (compared with ${pick.title}: leaves ${pick.data.outbound.departLocal?.slice(11, 16) ?? "?"}, returns ${pick.data.inbound.departLocal?.slice(11, 16) ?? "?"}, ${money(pick.data.price.amount)})`;
  s.slotMeta(slot.slotId).constraints.push(`${text}${versus}`);
  const wants = /\b(closer|nearer|more central|walkable)\b/i.test(text) ? "closer" : /\b(cheaper|less expensive|lower price)\b/i.test(text) ? "cheaper" : null;
  s.slotMeta(slot.slotId).compare = pick && pick.data.kind === "stay" && wants ? { optionId: pick.id, wants } : null;
  resetSlot(s, slot, { remove: false });
  s.event("slot.refined", { slotId: slot.slotId, text });
}

/** Days are refined in place: the Composer gets the current plan and (optionally) the one day that may change. */
function refineDays(s: TripState, slot: SlotRec, text: string, dayIndex: number | null): void {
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
  s.meta.days = { hash, schedule: cur.data.days, unused: cur.data.unusedActivityIds, refine: { text, dayIndex }, base: cur.data.days };
  ensureTask(s, { agent: "composer", slotId: "days", hash, input: composerIn(s, R.data, cur.data.days, { text, dayIndex }), speculative: slot.speculative });
  s.event("slot.refined", { slotId: "days", text, dayIndex });
}

function onExpress(s: TripState): void {
  if (s.meta.flags.express) return;
  s.meta.flags.express = true;
  for (const c of s.cards) {
    if (c.state !== "shown") continue;
    if (c.payload.type === "duel" || c.payload.type === "discovery") c.state = "retired";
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
    s.memoryOps.push({ key: card.payload.key, label: card.payload.label, value: card.payload.value });
    s.event("memory.saved", { key: card.payload.key });
  }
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
