import { FAULT, planFaults, unpriced } from "./faults";
import { displayOf } from "./fx";
import type { Finding, OptionRole, Source } from "@trip/protocol";
import { algos } from "./algos";
import { emitCard, retireSlotCards } from "./ops";
import { GETTING_THERE, groundInPlay, kindOf, orderedSlots, stayWindow, workingRoute, STAY } from "./slots";
import { optionToProtocol, type CardMeta, type CardRec, type OptionRec, type TripState } from "./state";
import { plural } from "./text";

const ROLE_ORDER: Record<OptionRole, number> = { best_fit: 0, best_value: 1, wildcard: 2 };
const LEVERAGE: Record<string, number> = { brief: 1, route: 0.9, flights: 0.8, stay: 0.7, days: 0.6, logistics: 0.4, dining: 0.3, review: 1 };
const REFINE_CHIPS: Record<string, string[]> = {
  route: ["Slower pace", "More beach", "Fewer moves"],
  flights: ["Cheaper", "Fewer stops", "Earlier arrival"],
  getting: ["Cheaper", "Faster door to door", "Earlier arrival"],
  stay: ["Cheaper", "Closer to the center", "More local"],
};

export const fallbackSource = (s: TripState, title = "Assembled by the trip engine from researched options"): Source => ({ url: "about:trip-engine", title, retrievedAt: s.clock() });

export function currentBudget(s: TripState): ReturnType<typeof algos.computeBudget> {
  const budget = algos.computeBudget({ brief: s.trip.brief, slots: orderedSlots(s), options: s.options.filter((o) => o.status !== "expired").map(optionToProtocol) });
  // The home-currency view rides along when a rate is known for it; every amount itself stays as computed.
  const display = displayOf(s.trip.brief.budget, s.meta.fx);
  const unpricedCount = unpriced(s).length;
  return { ...budget, ...(display ? { display } : {}), ...(unpricedCount > 0 ? { unpricedCount } : {}) };
}

/** The (at most three) options a slot offers, in card order: best fit, best value, wildcard. */
export function offered(s: TripState, slotId: string): OptionRec[] {
  const open = s.optionsOf(slotId).filter((o) => o.status === "proposed" || o.status === "chosen");
  const withRole = open.filter((o) => o.role).sort((a, b) => ROLE_ORDER[a.role as OptionRole] - ROLE_ORDER[b.role as OptionRole]);
  const seen = new Set<string>();
  const picks = withRole.filter((o) => (seen.has(o.role as string) ? false : (seen.add(o.role as string), true)));
  return (picks.length > 0 ? picks : open).slice(0, 3);
}

function optionsTitle(s: TripState, slotId: string): string {
  const kind = kindOf(slotId);
  const R = workingRoute(s);
  if (kind === "route") return "Route shape";
  if (kind === "flights") {
    const from = s.trip.brief.origin?.airport ?? s.trip.brief.origin?.city ?? "Home";
    if (R && groundInPlay(s.trip.brief, R.data)) return `${GETTING_THERE} · ${s.trip.brief.origin?.city ?? from} ⇄ ${R.data.bases[0]?.name ?? R.data.entryAirport}`;
    return R ? `Flights · ${from} ⇄ ${R.data.entryAirport}` : "Flights";
  }
  if (kind === "stay" && R) {
    const w = stayWindow(s.trip.brief, R.data, slotId.slice(STAY.length));
    const base = R.data.bases.find((b) => b.id === slotId.slice(STAY.length));
    if (base) return `Stays · ${base.name} · ${plural(w?.base.nights ?? base.nights, "night")}`;
  }
  return s.slotMeta(slotId).label;
}

/** Candidate options card for a slot. Replaces any card still pending for the same slot. */
export function buildOptionsCard(s: TripState, slotId: string, meta: CardMeta = {}): CardRec | null {
  const picks = offered(s, slotId);
  const pick = picks[0];
  if (!pick) return null;
  retireSlotCards(s, slotId);
  return emitCard(
    s,
    { type: "options", title: optionsTitle(s, slotId), slotId, optionIds: picks.map((o) => o.id), pickId: pick.id, because: pick.because ?? "", refineChips: (kindOf(slotId) === "flights" && s.slotMeta(slotId).label === GETTING_THERE ? REFINE_CHIPS.getting : REFINE_CHIPS[kindOf(slotId)]) ?? [] },
    { slotId, meta, score: { readiness: 1, leverage: LEVERAGE[kindOf(slotId)] ?? 0.5 } },
  );
}

export function buildDayPlanCard(s: TripState, option: OptionRec, findings: Finding[], meta: CardMeta = {}, state: "candidate" | "answered" = "candidate", reopened: { days: number[]; reason: string } | null = null): CardRec | null {
  if (option.data.kind !== "days") return null;
  retireSlotCards(s, "days", state === "answered");
  const n = option.data.days.length;
  return emitCard(
    s,
    { type: "day_plan", title: `Your ${plural(n, "day")}`, slotId: "days", optionId: option.id, days: option.data.days, findings, accepted: state === "answered", ...(reopened ? { reopened } : {}), ...((s.meta.unmet ?? []).some((u) => !u.acknowledged) ? { unmet: (s.meta.unmet ?? []).filter((u) => !u.acknowledged) } : {}) },
    { slotId: "days", state, meta, score: { readiness: 1, leverage: LEVERAGE.days } },
  );
}

export function buildDiningCard(s: TripState, option: OptionRec, summary: string, meta: CardMeta = {}): CardRec | null {
  if (option.data.kind !== "dining") return null;
  retireSlotCards(s, "dining");
  return emitCard(s, { type: "dining", slotId: "dining", optionId: option.id, picks: option.data.picks, summary }, { slotId: "dining", meta, score: { readiness: 1, leverage: LEVERAGE.dining } });
}

export function buildChecklistCard(s: TripState, option: OptionRec, meta: CardMeta = {}): CardRec | null {
  if (option.data.kind !== "logistics") return null;
  retireSlotCards(s, "logistics");
  return emitCard(s, { type: "checklist", slotId: "logistics", optionId: option.id, items: option.data.items }, { slotId: "logistics", meta, score: { readiness: 1, leverage: LEVERAGE.logistics } });
}

export function buildReviewCard(s: TripState, given: Finding[]): CardRec {
  retireSlotCards(s, "review");
  // What code can prove about the plan comes first and decides whether it may lock: the Critic's reading follows.
  const findings = [...planFaults(s), ...given.filter((f) => !f.id.startsWith(FAULT))];
  const canLock = !findings.some((f) => f.severity === "blocker");
  return emitCard(s, { type: "review", findings, budget: currentBudget(s), canLock }, { slotId: "review", score: { readiness: 1, leverage: LEVERAGE.review, urgency: 1 } });
}

/**
 * The review card on screen always says what is true now: its findings from code are worked out again whenever the
 * trip changes (an unmet change acknowledged, a checklist rewritten), and so is whether the plan may lock.
 */
export function refreshReview(s: TripState): void {
  const card = s.cards.find((c) => c.payload.type === "review" && (c.state === "shown" || c.state === "candidate"));
  if (!card || card.payload.type !== "review" || card.payload.locked) return;
  const findings = [...planFaults(s), ...card.payload.findings.filter((f) => !f.id.startsWith(FAULT))];
  card.payload.findings = findings;
  card.payload.canLock = !findings.some((f) => f.severity === "blocker");
}

/** Rebuilds the pending card of a slot from what it currently holds (reopen, undo of a waive, ...). */
export function rebuildSlotCard(s: TripState, slotId: string, meta: CardMeta = {}): CardRec | null {
  const kind = kindOf(slotId);
  if (kind === "route" || kind === "flights" || kind === "stay") return buildOptionsCard(s, slotId, meta);
  const opt = s.optionsOf(slotId).filter((o) => o.status === "proposed" || o.status === "chosen").pop();
  if (!opt) return null;
  if (kind === "days") return buildDayPlanCard(s, opt, s.meta.findings.days, meta);
  if (kind === "logistics") return buildChecklistCard(s, opt, meta);
  if (kind === "dining" && opt.data.kind === "dining") return buildDiningCard(s, opt, diningSummary(opt), meta);
  return null;
}

export function diningSummary(opt: OptionRec, fromAgent?: string): string {
  if (fromAgent && fromAgent.trim()) return fromAgent.trim();
  if (opt.data.kind !== "dining") return "";
  const n = opt.data.picks.length;
  const book = opt.data.picks.filter((p) => p.needsBooking).length;
  return `${plural(n, "place")} woven into your days, all on your route.${book > 0 ? ` ${book} ${book === 1 ? "needs" : "need"} booking ahead.` : ""}`;
}
