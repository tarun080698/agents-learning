import type { DayPlan, Finding, FlightData } from "@trip/protocol";
import { algos } from "./algos";
import { costTier } from "@trip/knowledge";
import type { DiningPick } from "@trip/protocol";
import { AIRPORTS } from "./airports";
import { mergeDining, OPEN_MEAL, tablesFor } from "./algos/meals";
import { describeDay } from "./days";
import { chosenOption, likelyOption, orderedSlots } from "./slots";
import { EngineError } from "./errors";
import { emitCard, retireCard } from "./ops";
import { optionToProtocol, type TripState } from "./state";
import { money, plural } from "./text";

/**
 * What code can prove about a plan, whatever a model thought of it. These are the checks that decide whether a trip
 * may lock (a blocker) or must at least say something out loud (a warning): the day plan uses the airports of the
 * flights that were chosen, nothing overlaps, every day is inside the trip's dates, and every meal has a table or
 * says plainly that it has none.
 */

/** Finding ids from this file start with this, so a rebuilt review replaces them instead of stacking them. */
export const FAULT = "code:";

const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** The day plan as the traveler reads it: the chosen (or proposed) days with the chosen tables named on them. */
export function planDays(s: TripState): DayPlan[] {
  const days = chosenOption(s, "days") ?? likelyOption(s, "days");
  if (!days || days.data.kind !== "days") return [];
  const dining = chosenOption(s, "dining");
  return dining && dining.data.kind === "dining" ? truthful(mergeDining(days.data.days, planTables(s, days.data.days))) : days.data.days;
}

/** The tables for the days as they stand: the chosen picks still in reach, and open meals matched again from the pool. */
export function planTables(s: TripState, days: DayPlan[]): DiningPick[] {
  const dining = chosenOption(s, "dining");
  if (!dining || dining.data.kind !== "dining") return [];
  const route = chosenOption(s, "route");
  const b = s.trip.brief;
  const tier = costTier(route && route.data.kind === "route" ? AIRPORTS[route.data.entryAirport.trim().toUpperCase()]?.country ?? null : null);
  return tablesFor(days, dining.data.picks, { pool: dining.data.pool ?? [], budget: b.budget.level, dietary: b.hard.dietary, people: Math.max(1, b.travelers.adults + b.travelers.children), tier, now: s.clock() });
}

/**
 * A day's written summary and title are kept only while every clock time they mention is still one of the day's own
 * times; once tables or rides have moved things, the day is described from its items instead. Never a contradiction.
 */
export function truthful(days: DayPlan[]): DayPlan[] {
  return days.map((d) => {
    const clock = new Set(d.items.flatMap((i) => [i.start, i.end]).map((t) => t.replace(/^0/, "")));
    const times = `${d.title} ${d.summary}`.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g) ?? [];
    return times.every((t) => clock.has(t.replace(/^0/, ""))) ? d : { ...d, summary: describeDay(d) };
  });
}

/** Scheduled things that cost money and have no price: the stops whose note says so. */
export function unpriced(s: TripState): DayPlan["items"] {
  return planDays(s).flatMap((d) => d.items).filter((i) => (i.type === "activity" || i.type === "anchor") && i.cost == null && /price not confirmed/i.test(i.note ?? ""));
}

/** "$774 plus 5 tickets not priced" when anything priced is open; "$774 all in" only when nothing is. */
export function totalText(total: string, open: number): string {
  return open > 0 ? `${total} plus ${plural(open, "ticket")} not priced` : `${total} all in`;
}

/** Pure: the faults of a day plan against the flights chosen for it and the dates of the trip. */
export function faultsOf(days: DayPlan[], flights: FlightData | null, dates: { start: string | null; end: string | null }, diningDecided: boolean): Finding[] {
  const out: Finding[] = [];
  const add = (id: string, severity: Finding["severity"], slotId: string, title: string, detail: string, fix: Finding["fix"]): void => {
    out.push({ id: `${FAULT}${id}`, severity, slotId, title, detail, fix, sources: [] });
  };
  if (days.length === 0) return out;

  // The airports on the day plan are the airports of the flights that were chosen.
  if (flights) {
    const first = days[0];
    const last = days[days.length - 1];
    const arrival = first?.items.find((i) => i.type === "arrival");
    const leaving = last?.items.filter((i) => i.type === "departure" || (i.type === "transfer" && /airport/i.test(i.title))) ?? [];
    // A flight is held to its airport code; a train, coach or ferry to the station it names; a car has no terminal to get wrong.
    const expects = (leg: FlightData["outbound"], end: "to" | "from"): string | null => {
      const mode = leg.mode ?? "flight";
      if (mode === "flight") return (end === "to" ? leg.to : leg.from).toUpperCase();
      const station = (end === "to" ? leg.toStation : leg.fromStation) ?? "";
      return mode === "drive" || !station.trim() ? null : station.trim().toUpperCase();
    };
    const inAt = expects(flights.outbound, "to");
    const outAt = expects(flights.inbound, "from");
    const wrongIn = arrival && inAt !== null && !arrival.title.toUpperCase().includes(inAt);
    const wrongOut = outAt === null ? [] : leaving.filter((i) => !i.title.toUpperCase().includes(outAt));
    if (wrongIn || wrongOut.length > 0) {
      add("airports", "blocker", "days", (flights.outbound.mode ?? "flight") === "flight" && (flights.inbound.mode ?? "flight") === "flight" ? "The day plan uses a different airport from your flight" : "The day plan uses a different station from your journey",
        [wrongIn ? `You land at ${flights.outbound.to}, but day 1 says "${arrival?.title}".` : "", wrongOut.length ? `Your flight home leaves from ${flights.inbound.from}, but the last day says "${wrongOut.map((i) => i.title).join('", "')}".` : ""].filter(Boolean).join(" "),
        { label: "Rebuild the days around the flights", instruction: `Rebuild the arrival and departure days around the chosen flights (arriving at ${flights.outbound.to}, leaving from ${flights.inbound.from}).` });
    }
  }

  // Nothing overlaps.
  const clashes: string[] = [];
  for (const d of days) {
    let prev: DayPlan["items"][number] | null = null;
    for (const it of d.items) {
      if (prev && toMin(it.start) < toMin(prev.end) - 1 && toMin(it.end) >= toMin(it.start)) clashes.push(`day ${d.index + 1}: "${prev.title}" runs to ${prev.end} and "${it.title}" starts at ${it.start}`);
      prev = it;
    }
  }
  if (clashes.length > 0) add("overlap", "blocker", "days", "Two things are planned for the same time", clashes.slice(0, 3).join("; "), { label: "Fix the timings", instruction: `Fix the overlapping times: ${clashes.slice(0, 3).join("; ")}.` });

  // Every day is inside the trip.
  if (dates.start && dates.end) {
    const outside = days.filter((d) => d.date < dates.start! || d.date > dates.end!);
    if (outside.length > 0) add("dates", "blocker", "days", "Part of the plan is outside your dates", `Your trip runs ${dates.start} to ${dates.end}, but the plan has ${outside.map((d) => d.date).join(", ")}.`, { label: "Rebuild the days", instruction: `Rebuild the days for ${dates.start} to ${dates.end}.` });
  }

  // Once dining is decided, every lunch and dinner has a table or says it has none.
  if (diningDecided) {
    const meals = days.flatMap((d) => d.items.filter((i) => i.type === "meal").map((i) => ({ d, i })));
    const bare = meals.filter(({ i }) => /^(lunch|dinner)$/i.test(i.title.trim()));
    const open = meals.filter(({ i }) => i.title.includes(OPEN_MEAL));
    if (bare.length > 0) add("bare-meal", "blocker", "dining", "A meal has no place", bare.map(({ d, i }) => `day ${d.index + 1} ${i.title.toLowerCase()} at ${i.start}`).join("; "), { label: "Find tables", instruction: `Find a table for ${bare.map(({ d, i }) => `the day ${d.index + 1} ${i.title.toLowerCase()}`).join(" and ")}.` });
    if (open.length > 0) add("open-meal", "warning", "dining", `${plural(open.length, "meal")} without a table`, `No table within reach was found for ${open.map(({ d, i }) => `the day ${d.index + 1} ${i.title.split(" near ")[0]?.toLowerCase()}`).join(" and ")}. It is marked on the plan as yours to pick.`, { label: "Look again", instruction: `Find a table for ${open.map(({ d, i }) => `the day ${d.index + 1} ${i.title.split(" near ")[0]?.toLowerCase()}`).join(" and ")}.` });
  }
  return out;
}

export function planFaults(s: TripState): Finding[] {
  const flights = chosenOption(s, "flights");
  const b = s.trip.brief;
  const out = faultsOf(planDays(s), flights && flights.data.kind === "flights" ? flights.data : null, { start: b.dates.start, end: b.dates.end }, !!chosenOption(s, "dining"));
  const open = unpriced(s);
  if (open.length > 0) {
    out.push({ id: `${FAULT}unpriced`, severity: "info", slotId: "days", title: `${plural(open.length, "ticket")} not priced`, detail: `The total does not include ${open.map((i) => i.title).slice(0, 5).join(", ")}${open.length > 5 ? " and more" : ""}: no price could be confirmed for ${open.length === 1 ? "it" : "them"}.`, fix: null, sources: [] });
  }
  return out;
}

/** A plan this far over the traveler's own budget is not locked without asking. */
export const OVER_BUDGET_SHARE = 0.05;

function budgetNow(s: TripState): ReturnType<typeof algos.computeBudget> {
  return algos.computeBudget({ brief: s.trip.brief, slots: orderedSlots(s), options: s.options.filter((o) => o.status !== "expired").map(optionToProtocol) });
}

/** The three biggest savings available from what has already been researched, computed in code. */
export function savings(s: TripState): { label: string; saves: number }[] {
  const out: { label: string; saves: number }[] = [];
  const nightsOf = (baseId: string): number => {
    const route = chosenOption(s, "route");
    return route && route.data.kind === "route" ? route.data.bases.find((b) => b.id === baseId)?.nights ?? 1 : 1;
  };
  for (const slot of s.slots) {
    const picked = chosenOption(s, slot.slotId);
    if (!picked) continue;
    if (picked.data.kind === "stay") {
      const mine = picked.data;
      const cheaper = s.optionsOf(slot.slotId).filter((o) => o.id !== picked.id && o.status !== "expired" && o.status !== "rejected" && o.data.kind === "stay" && o.data.price.amount < mine.price.amount).sort((a, b) => (a.data.kind === "stay" && b.data.kind === "stay" ? a.data.price.amount - b.data.price.amount : 0))[0];
      if (cheaper && cheaper.data.kind === "stay") out.push({ label: `Stay at ${cheaper.data.name} instead of ${mine.name}`, saves: Math.round((mine.price.amount - cheaper.data.price.amount) * nightsOf(mine.baseId)) });
    } else if (picked.data.kind === "flights") {
      const mine = picked.data;
      const cheaper = s.optionsOf(slot.slotId).filter((o) => o.id !== picked.id && o.status !== "expired" && o.status !== "rejected" && o.data.kind === "flights" && o.data.price.amount < mine.price.amount).sort((a, b) => (a.data.kind === "flights" && b.data.kind === "flights" ? a.data.price.amount - b.data.price.amount : 0))[0];
      if (cheaper && cheaper.data.kind === "flights") out.push({ label: `Fly ${cheaper.data.summary} instead`, saves: Math.round(mine.price.amount - cheaper.data.price.amount) });
    }
  }
  const dearest = planDays(s).flatMap((d) => d.items).filter((i) => (i.type === "activity" || i.type === "anchor") && (i.cost ?? 0) > 0).sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0))[0];
  if (dearest) out.push({ label: `Drop ${dearest.title}`, saves: Math.round(dearest.cost ?? 0) });
  return out.filter((x) => x.saves > 0).sort((a, b) => b.saves - a.saves).slice(0, 3);
}

export function savingsText(s: TripState): string {
  const list = savings(s);
  if (list.length === 0) return "Nothing I have already looked at would bring the price down. Tell me what matters least and I will look for cheaper.";
  return `Where the money could come from: ${list.map((x) => `${x.label} (saves about ${money(x.saves)})`).join("; ")}. Tell me which to take, or lock as it is.`;
}

/**
 * Locking a plan more than 5% over the traveler's own budget asks first: lock anyway, or see the savings. Returns
 * true when the question was put (the lock does not go ahead), false when there is nothing to ask.
 */
export function overBudgetGate(s: TripState): boolean {
  const b = budgetNow(s);
  if (b.cap == null || b.cap <= 0 || b.total <= b.cap * (1 + OVER_BUDGET_SHARE)) return false;
  if (typeof s.meta.overBudgetOk === "number" && b.total <= s.meta.overBudgetOk + 1) return false;
  const review = s.cards.find((c) => c.payload.type === "review" && c.state === "shown");
  if (!review || review.payload.type !== "review") return false; // not at the lock step: the usual error says so
  if (!review.payload.canLock) throw new EngineError("blocked", "Resolve the blockers in the review before locking.");
  for (const c of s.cards) if (c.payload.type === "gate" && c.payload.gate === "lock" && (c.state === "shown" || c.state === "candidate")) retireCard(s, c);
  const over = Math.round(b.total - b.cap);
  emitCard(s, {
    type: "gate", gate: "lock", title: `This plan is ${money(over)} over your ${money(b.cap)} budget`,
    detail: savingsText(s), pendingAction: { type: "lock" }, confirmLabel: "Lock anyway", cancelLabel: "Show me savings",
  }, { slotId: "review", score: { readiness: 1, urgency: 1 } });
  s.event("gate.opened", { gate: "lock", over, cap: b.cap, total: b.total });
  return true;
}
