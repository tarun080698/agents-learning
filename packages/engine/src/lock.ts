import { totalText } from "./faults";
import { randomBytes } from "node:crypto";
import type { Dossier } from "@trip/protocol";
import { algos, inputsHash } from "./algos";
import { currentBudget } from "./cards";
import { conciergeIn } from "./context";
import { fmtRange } from "./dates";
import { EngineError } from "./errors";
import { airWording } from "@trip/knowledge";
import { planFaults, planTables } from "./faults";
import { wayOf } from "./journey";
import { lifecycleStatus } from "./lifecycle";
import { isMock } from "./mode";
import { afterPlan } from "./view";
import { cancelTasks, decide, emitCard, isExternal, resetSlot, say } from "./ops";
import { daysOf, chosenOption, markStale, orderedSlots, workingRoute } from "./slots";
import { optionToProtocol, type TripState } from "./state";
import { ensureTask } from "./tasks";
import { money, plural } from "./text";

/** Everything the locked-trip page renders, built in code from the current decisions. */
export function buildDossierFor(s: TripState, lockedAt: string | null = s.meta.lockedAt): Dossier {
  const budget = currentBudget(s);
  const way = wayOf(s);
  const diningOpt = chosenOption(s, "dining");
  const daysOpt = chosenOption(s, "days");
  const tables = diningOpt && daysOpt && daysOpt.data.kind === "days" ? planTables(s, daysOpt.data.days) : null;
  return { ...(way ? { way } : {}), ...algos.buildDossier({
    tripId: s.trip.id, title: s.trip.title, version: s.trip.version, lockedAt, brief: s.trip.brief, slots: orderedSlots(s),
    // The tables are the ones the plan shows today (a meal re-matched from the pool after the days changed included):
    // the dossier, the calendar and the screen never name different places for the same meal.
    options: s.options.filter((o) => o.status === "chosen" || o.status === "proposed").map((o) => (tables && o.id === diningOpt?.id && o.data.kind === "dining" ? { ...o, data: { ...o.data, picks: tables } } : o))
      // The route's notes are read with the way that was chosen: on a journey with no flight, what they say about flying is left out.
      .map((o) => (o.data.kind === "route" && way && way.source === "chosen" && way.in.mode !== "flight" && way.out.mode !== "flight" ? { ...o, data: { ...o.data, tradeoffs: { pros: o.data.tradeoffs.pros.filter((x) => airWording(x).length === 0), cons: o.data.tradeoffs.cons.filter((x) => airWording(x).length === 0) } } } : o))
      .map(optionToProtocol), budget,
  }) };
}

/** The owner's dossier: the plan plus what has happened since the lock (status, bookings, monitor updates). */
export function ownerDossier(s: TripState): Dossier {
  const status = lifecycleStatus(s);
  return { ...buildDossierFor(s), status, ...afterPlan(s, status) };
}

/** Prices older than this are checked again before a real-mode trip locks. */
export const PRICE_MAX_AGE_HOURS = 6;
const RECHECK = "recheck:";

function lockableReview(s: TripState): { review: NonNullable<ReturnType<TripState["slot"]>>; card: TripState["cards"][number] & { payload: { type: "review" } } } {
  const review = s.slot("review");
  const card = s.cards.find((c) => c.payload.type === "review" && c.state === "shown");
  if (!review || review.status !== "options_ready" || !card || card.payload.type !== "review") throw new EngineError("not_ready", "The plan is not ready to lock yet.");
  // Whatever the card said when it was drawn, the plan is checked again at the moment of locking.
  if (!card.payload.canLock || planFaults(s).some((f) => f.severity === "blocker")) throw new EngineError("blocked", "Resolve the blockers in the review before locking.");
  return { review, card: card as TripState["cards"][number] & { payload: { type: "review" } } };
}

/** Decided flights and stays whose price was last checked more than `PRICE_MAX_AGE_HOURS` ago (and not re-checked since). */
export function agedPrices(s: TripState, nowMs: number): string[] {
  const maxAge = PRICE_MAX_AGE_HOURS * 3_600_000;
  const out: string[] = [];
  for (const slot of s.slots) {
    if ((slot.kind !== "flights" && slot.kind !== "stay") || slot.status !== "decided" || isExternal(slot)) continue;
    const o = s.option(slot.decision?.optionId);
    if (!o || (o.data.kind !== "flights" && o.data.kind !== "stay")) continue;
    const checked = Date.parse(o.data.price.checkedAt);
    const nonce = s.meta.slots[slot.slotId]?.nonce ?? "";
    const rechecked = nonce.startsWith(RECHECK) ? Date.parse(nonce.slice(RECHECK.length)) : Number.NaN;
    const latest = Math.max(Number.isFinite(checked) ? checked : 0, Number.isFinite(rechecked) ? rechecked : 0);
    if (nowMs - latest > maxAge) out.push(slot.slotId);
  }
  return out;
}

/**
 * `lock` in real mode: prices that have gone stale are re-checked first, quietly. The scouts run again for those
 * slots; the picks are kept, a notice appears only when a price moved by more than 5%, and the trip then locks by
 * itself if nothing moved. Returns true when a re-check was started (the lock is pending). Mock mode: never.
 */
export function startPriceRecheck(s: TripState): boolean {
  if (isMock()) return false;
  lockableReview(s);
  const now = s.clock();
  const aged = agedPrices(s, Date.parse(now));
  if (aged.length === 0) return false;
  for (const slotId of aged) {
    const slot = s.slot(slotId);
    if (!slot) continue;
    markStale(s, slot);
    const meta = s.slotMeta(slotId);
    if (meta.prior) meta.prior.recheck = true;
    meta.nonce = `${RECHECK}${now}`;
  }
  s.meta.lockRecheck = { at: now, slots: aged, moved: [] };
  s.event("lock.recheck", { slots: aged, maxAgeHours: PRICE_MAX_AGE_HOURS });
  say(s, `Prices were last checked over ${PRICE_MAX_AGE_HOURS} hours ago, so I'm re-checking ${aged.length === 1 ? "one" : "them"} before locking. I'll lock as soon as they hold.`);
  return true;
}

/**
 * Finishes a lock that was waiting on a price re-check: once every re-checked slot is settled and the review is
 * back, the trip locks by itself when no price moved; otherwise the traveler sees the notice and locks again.
 * Returns true when it changed something.
 */
export function resumeLock(s: TripState): boolean {
  const pending = s.meta.lockRecheck;
  if (!pending) return false;
  if (pending.slots.some((id) => s.slot(id)?.status === "stale")) return false;
  const review = s.slot("review");
  const card = s.cards.find((c) => c.payload.type === "review" && c.state === "shown");
  if (!review || review.status !== "options_ready" || !card || card.payload.type !== "review") return false;
  s.meta.lockRecheck = null;
  if (pending.moved.length > 0 || !card.payload.canLock) return true;
  const actor = s.actor;
  s.actor = { kind: "user", id: s.trip.ownerId };
  try { lockTrip(s); } finally { s.actor = actor; }
  return true;
}

/** Enters amend mode on a locked trip: slots become editable again, the review must pass again, re-locking bumps the version. */
export function beginAmend(s: TripState, why: string): boolean {
  if (s.meta.flags.amending) return false;
  s.meta.flags.amending = true;
  for (const slot of s.slots) if (slot.status === "locked" && slot.kind !== "review") slot.status = "decided";
  const review = s.slot("review");
  if (review) resetSlot(s, review, { remove: false });
  s.event("trip.amending", { version: s.trip.version, text: why });
  return true;
}

/** `lock`: zero blockers required. Status ready, version + 1, slots locked, share token, reveal card. */
export function lockTrip(s: TripState): void {
  const { review, card } = lockableReview(s);

  const now = s.clock();
  const budget = currentBudget(s);
  s.trip.version += 1;
  s.trip.status = "ready";
  s.meta.flags = { express: false, focus: null, amending: false };
  s.meta.lockRecheck = null;
  if (!s.trip.shareToken) s.trip.shareToken = randomBytes(16).toString("base64url");
  s.meta.lockedAt = now;
  s.meta.versions.push({ version: s.trip.version, lockedAt: now, total: budget.total });

  card.payload.locked = true;
  card.payload.budget = budget;
  card.state = "answered";
  decide(s, review, { optionId: null, by: "user", quiet: true });
  for (const slot of s.slots) if (slot.status === "decided") slot.status = "locked";
  for (const c of s.cards) if ((c.payload.type === "duel" || c.payload.type === "discovery" || c.payload.type === "vibe_board") && (c.state === "shown" || c.state === "candidate")) c.state = "retired";
  cancelTasks(s, (t) => t.agent !== "concierge" && t.agent !== "booking_assistant");
  for (const r of s.runs) if (r.status === "running" || r.status === "queued") r.status = "done";

  const R = workingRoute(s);
  const b = s.trip.brief;
  const nDays = daysOf(chosenOption(s, "days")).length || (b.nights != null ? b.nights + 1 : 0);
  // The title already carries the dates once they are known; the line under it does not repeat them.
  const range = b.dates.start ? fmtRange(b.dates.start, b.dates.end) : null;
  const parts = [range && !s.trip.title.includes(range) ? range : null, R ? plural(R.data.bases.length, "base") : null, nDays > 0 ? plural(nDays, "day") : null].filter((x): x is string => !!x);
  const dossier = buildDossierFor(s, now);
  // The calendar file is rebuilt from the days when the snapshot is read: it is large and adds nothing to the ledger.
  s.event("trip.locked", { version: s.trip.version, lockedAt: now, total: budget.total, currency: budget.currency, dossier: { ...dossier, ics: "" } });
  emitCard(s, { type: "reveal", title: s.trip.title, subtitle: parts.join(" · "), version: s.trip.version, total: budget.total, currency: budget.currency, shareToken: s.trip.shareToken }, { state: "shown" });
  say(s, `Locked as v${s.trip.version}: ${totalText(money(budget.total, budget.currency), budget.unpricedCount ?? 0)}. Your itinerary, checklist and share link are ready.`);
}

/** `amend`: a locked trip becomes editable again; the review must pass again and re-locking bumps the version. */
export function amendTrip(s: TripState, text: string): void {
  const lockedStatus = s.trip.status !== "draft" && s.trip.status !== "planning";
  if (!lockedStatus) throw new EngineError("not_locked", "Only a locked trip can be amended.");
  beginAmend(s, text);
  emitCard(s, { type: "user_message", text }, { state: "shown" });
  ensureTask(s, { agent: "concierge", slotId: null, hash: inputsHash({ text, seq: s.trip.lastSeq + s.events.length }), input: conciergeIn(s, text) });
}
