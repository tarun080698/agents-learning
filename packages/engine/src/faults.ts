import type { DayPlan, Finding, FlightData } from "@trip/protocol";
import { algos } from "./algos";
import { costTier } from "@trip/knowledge";
import type { DiningPick } from "@trip/protocol";
import { AIRPORTS } from "./airports";
import { mergeDining, ON_THE_WAY, OPEN_MEAL, tablesFor, unreachableMeals } from "./algos/meals";
import { haversineKm } from "./algos/geo";
import { GENTLE_ARRIVAL_CAP } from "./algos/solver";
import { wayMismatches } from "@trip/knowledge";
import { describeDay, findDayIndex, statedHops } from "./days";
import { poolTwin } from "./context";
import { tripWish, wayBreaksWish, wayFacts, wayOf } from "./journey";
import { workingRoute } from "./slots";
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
  return tablesFor(days, dining.data.picks, { pool: dining.data.pool ?? [], budget: b.budget.level, dietary: b.hard.dietary, people: Math.max(1, b.travelers.adults + b.travelers.children), tier, now: s.clock(), signature: dining.data.signatureDishes ?? [] });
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
/** More than this share of lunches and dinners left as "your pick" is a fault of the plan, not a note on it. */
export const OPEN_MEAL_SHARE = 0.1;

export function faultsOf(days: DayPlan[], flights: FlightData | null, dates: { start: string | null; end: string | null }, diningDecided: boolean, o: { lookedAgain?: boolean } = {}): Finding[] {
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
      if (ON_THE_WAY.test(it.id)) continue; // eaten during the ride it sits inside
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
    const sitDown = meals.filter(({ i }) => /^(lunch|dinner)\b/i.test(i.title) && !/on the way|at the (airport|station)/i.test(i.title));
    const share = sitDown.length > 0 ? (open.length + bare.length) / sitDown.length : 0;
    if (open.length > 0) add("open-meal", share > OPEN_MEAL_SHARE && !o.lookedAgain ? "blocker" : "warning", "dining", `${plural(open.length, "meal")} without a table`, `No table within reach was found for ${open.map(({ d, i }) => `the day ${d.index + 1} ${i.title.split(" near ")[0]?.toLowerCase()}`).join(" and ")}. It is marked on the plan as yours to pick.`, { label: "Look again", instruction: `Find a table for ${open.map(({ d, i }) => `the day ${d.index + 1} ${i.title.split(" near ")[0]?.toLowerCase()}`).join(" and ")}.` });
  }
  return out;
}

/** A stop further than this from its day's base (and from the base the day came from) belongs to another place. */
export const FAR_STOP_KM = 60;

/**
 * Faults of a day plan that need to know the trip: who is travelling, what they asked for, what the route says. Each is
 * something a careful planner would refuse to hand over; each has the one-tap fix where the planner can carry it out. Pure.
 */
export function tripFaults(days: DayPlan[], t: {
  bases: { id: string; name: string; lat: number; lng: number }[];
  /** Children along or a relaxed pace, and the hours of the journey in (null when unknown). */
  gentle: boolean; journeyHours: number | null; slowMornings: boolean;
  /** Stops the traveler added or pinned themselves (never counted against the planner). */
  asked: ReadonlySet<string>;
  /** Dated finds: activity id -> the day (0-based) it happens on, and its title. */
  dated: { id: string; dayIndex: number; title: string }[];
  /** Minutes the route itself states for the ride between consecutive bases. */
  hops: Record<string, number>;
}): Finding[] {
  const out: Finding[] = [];
  const add = (id: string, severity: Finding["severity"], slotId: string, title: string, detail: string, fix: Finding["fix"]): void => { out.push({ id: `${FAULT}${id}`, severity, slotId, title, detail, fix, sources: [] }); };
  if (days.length === 0) return out;
  const stops = (d: DayPlan): DayPlan["items"] => d.items.filter((i) => i.type === "activity" || i.type === "anchor");

  // Every stop is in the place its day is in.
  const far: { d: DayPlan; i: DayPlan["items"][number]; km: number }[] = [];
  for (const d of days) {
    const base = t.bases.find((b) => b.id === d.baseId);
    const prev = t.bases.find((b) => b.id === days.find((x) => x.index === d.index - 1)?.baseId);
    if (!base || (base.lat === 0 && base.lng === 0)) continue;
    for (const i of stops(d)) {
      if (i.lat == null || i.lng == null || (i.lat === 0 && i.lng === 0)) continue;
      const km = Math.min(haversineKm(base, { lat: i.lat, lng: i.lng }), prev ? haversineKm(prev, { lat: i.lat, lng: i.lng }) : Number.POSITIVE_INFINITY);
      if (km > FAR_STOP_KM && !t.asked.has(i.activityId ?? "")) far.push({ d, i, km });
    }
  }
  if (far.length > 0) {
    add("far-stop", "blocker", "days", far.length === 1 ? "A stop is in a different place from its day" : `${far.length} stops are in a different place from their day`,
      far.slice(0, 3).map(({ d, i, km }) => `${i.title} on day ${d.index + 1} is about ${Math.round(km)} km from ${t.bases.find((b) => b.id === d.baseId)?.name ?? "that day's base"}`).join("; "),
      { label: far.length === 1 ? `Remove ${far[0]?.i.title}`.slice(0, 44) : "Remove them", instruction: far.map(({ d, i }) => `Remove ${i.title} from day ${d.index + 1}`).join("; "), ops: far.flatMap(({ d, i }) => (i.activityId ? [{ op: "remove" as const, target: i.activityId, with: null, dayIndex: d.index }] : [])) });
  }

  // The day of arriving: with children or at a relaxed pace, after a real journey, one short easy stop at most; and for
  // a traveler who keeps slow mornings nothing optional before 10:00 or within two and a half hours of arriving.
  const first = days[0];
  const arrival = first?.items.find((i) => i.type === "arrival");
  if (first && arrival) {
    const mine = stops(first).filter((i) => !t.asked.has(i.activityId ?? ""));
    const landed = toMin(arrival.start);
    const heavy = t.gentle && (t.journeyHours === null || t.journeyHours >= 4) && (stops(first).length > GENTLE_ARRIVAL_CAP.stops && mine.length > 0 || mine.some((i) => toMin(i.end) - toMin(i.start) > GENTLE_ARRIVAL_CAP.minutes));
    const early = t.slowMornings ? mine.filter((i) => toMin(i.start) < Math.max(10 * 60, landed + 150) - 1) : [];
    if (heavy || early.length > 0) {
      add("arrival-day", "blocker", "days", "The day you arrive is too full",
        [heavy ? `After the journey, day 1 still has ${plural(stops(first).length, "stop")} (${stops(first).map((i) => `${i.title} at ${i.start}`).join(", ")}): for this party it should be check-in, a meal nearby and one short, easy stop at most.` : "", early.length > 0 ? `${early.map((i) => `${i.title} at ${i.start}`).join(", ")} ${early.length === 1 ? "is" : "are"} before 10:00 or within two and a half hours of arriving at ${arrival.start}.` : ""].filter(Boolean).join(" "),
        { label: "Make day 1 lighter", instruction: "Make day 1 lighter", ops: [{ op: "lighten", target: null, with: null, dayIndex: 0 }] });
    }
  }

  // A find that happens on one date is on that date.
  const wrongDay = t.dated.flatMap((f) => {
    const on = days.find((d) => d.items.some((i) => i.activityId === f.id));
    return on && on.index !== f.dayIndex && days.some((d) => d.index === f.dayIndex) ? [{ f, on }] : [];
  });
  if (wrongDay.length > 0) {
    add("find-date", "blocker", "days", "Something is planned on the wrong date",
      wrongDay.map(({ f, on }) => `${f.title} happens on ${days.find((d) => d.index === f.dayIndex)?.date ?? `day ${f.dayIndex + 1}`} (day ${f.dayIndex + 1}), but the plan has it on day ${on.index + 1}`).join("; "),
      { label: "Put it on its date", instruction: wrongDay.map(({ f }) => `Move ${f.title} to day ${f.dayIndex + 1}`).join("; "), ops: wrongDay.map(({ f }) => ({ op: "move" as const, target: f.id, with: null, dayIndex: null, toDayIndex: f.dayIndex })) });
  }

  // A move between bases takes at least what the route's own notes say the ride takes.
  const short: string[] = [];
  for (const d of days) {
    const prev = days.find((x) => x.index === d.index - 1);
    if (!prev || prev.baseId === d.baseId) continue;
    const stated = t.hops[`${prev.baseId}>${d.baseId}`];
    const move = d.items.find((i) => i.type === "transfer" && i.lat != null);
    if (typeof stated !== "number" || !move) continue;
    const took = toMin(move.end) - toMin(move.start);
    if (took < stated - 5) short.push(`day ${d.index + 1}: "${move.title}" is timed at ${took} min, and the route says the ride alone takes about ${stated}`);
  }
  if (short.length > 0) add("hop-time", "warning", "days", "A transfer is shorter than the route says", short.join("; "), null);

  // Every full day eats twice; a meal reached from where the traveler really is.
  const hungry: string[] = [];
  for (const d of days) {
    if (d.index === 0 || d.index === days.length - 1) continue;
    for (const meal of ["lunch", "dinner"] as const) {
      const has = d.items.some((i) => (i.type === "meal" && new RegExp(`^${meal}\\b`, "i").test(i.title)) || new RegExp(`\\b${meal} is part of\\b`, "i").test(i.note ?? ""));
      if (!has) hungry.push(`day ${d.index + 1} has no ${meal}`);
    }
  }
  if (hungry.length > 0) add("meal-missing", "warning", "days", hungry.length === 1 ? "A day is missing a meal" : `${hungry.length} meals are missing`, `${hungry.join("; ")}: what is fixed on the day leaves no hour for it.`, null);
  const cannot = unreachableMeals(days);
  if (cannot.length > 0) {
    add("meal-reach", "blocker", "dining", cannot.length === 1 ? "A meal cannot be reached in time" : `${cannot.length} meals cannot be reached in time`,
      cannot.slice(0, 3).map((m) => `day ${m.dayIndex + 1}: ${m.title} is about ${m.needs} min from ${m.from}, and the plan leaves ${Math.max(0, m.gap)}`).join("; "),
      { label: "Match the meals again", instruction: `Find a table near where I am for ${cannot.map((m) => `the day ${m.dayIndex + 1} ${/^dinner/i.test(m.title) ? "dinner" : "lunch"}`).join(" and ")}.` });
  }
  return out;
}

const SLOW = /slow morning|late start|lazy morning|sleep(ing)? in|lie[- ]ins?|not (a |an )?(morning|early)|no early (start|morning)|nothing (too )?early|no mornings? before/i;

export function planFaults(s: TripState): Finding[] {
  const flights = chosenOption(s, "flights");
  const b = s.trip.brief;
  const days = planDays(s);
  const out = faultsOf(days, flights && flights.data.kind === "flights" ? flights.data : null, { start: b.dates.start, end: b.dates.end }, !!chosenOption(s, "dining"), { lookedAgain: (s.slotMeta("dining").refines ?? 0) > 0 });
  const R = workingRoute(s);
  if (R && days.length > 0) {
    const asked = new Set<string>([...s.meta.discovery.accepted.map((d) => poolTwin(s, d)?.id ?? d.id), ...s.meta.daysHints.pin.map((p) => p.activityId)]);
    const dated = s.meta.discovery.accepted.flatMap((d) => { const on = findDayIndex(d, b.dates.start, b.dates.end); return on === null ? [] : [{ id: poolTwin(s, d)?.id ?? d.id, dayIndex: on, title: d.title }]; });
    out.push(...tripFaults(days, {
      bases: R.data.bases, gentle: b.travelers.children > 0 || b.pace === "relaxed", journeyHours: flights && flights.data.kind === "flights" ? flights.data.outbound.durationHours ?? null : 0,
      slowMornings: SLOW.test(`${b.rawPrompt} ${b.interests.join(" ")} ${(s.meta.slots.days?.constraints ?? []).join(" ")}`), asked, dated, hops: statedHops(R.data),
    }));
  }
  out.push(...wayFaults(s), ...unmetFaults(s));
  // A plan far below the budget the traveler gave is said too: there is room for a better stay or more to do.
  const total = budgetNow(s);
  const stated = b.assumptions.some((x) => x.field === "budget" && x.source === "stated");
  if (stated && total.cap != null && total.cap > 0 && total.total > 0 && total.total < total.cap * UNDER_BUDGET_SHARE && s.slots.filter((x) => x.required && x.kind !== "review").every((x) => x.status === "decided" || x.status === "locked" || x.status === "waived")) {
    out.push({ id: `${FAULT}under-budget`, severity: "info", slotId: "review", title: "Well under your budget", detail: `The plan comes to ${money(total.total)} of the ${money(total.cap)} budget you gave. There is room for a better stay or more to do: say the word and I will look.`, fix: null, sources: [] });
  }
  const open = unpriced(s);
  if (open.length > 0) {
    out.push({ id: `${FAULT}unpriced`, severity: "info", slotId: "days", title: `${plural(open.length, "ticket")} not priced`, detail: `The total does not include ${open.map((i) => i.title).slice(0, 5).join(", ")}${open.length > 5 ? " and more" : ""}: no price could be confirmed for ${open.length === 1 ? "it" : "them"}.`, fix: null, sources: [] });
  }
  return out;
}

/** A plan below this share of a budget the traveler stated is told so (it is not a fault, but it is worth a line). */
export const UNDER_BUDGET_SHARE = 0.6;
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

/** What the traveler asked of the days and did not get, until they have seen each one: the plan is not locked past it. */
export function unmetFaults(s: TripState): Finding[] {
  return (s.meta.unmet ?? []).filter((u) => !u.acknowledged).map((u) => ({
    id: `${FAULT}unmet:${u.id}`, severity: "blocker" as const, slotId: "days", title: "A change you asked for was not made",
    detail: `${u.asked ? `You asked: "${u.asked}". ` : ""}${u.reason[0]?.toUpperCase()}${u.reason.slice(1)}. Say what to do instead, or choose "Keep the plan as it is" on the note above.`, fix: null, sources: [],
  }));
}

/**
 * The way in and out against what the traveler said and against everything written for it: a journey that breaks
 * "no flights" is a blocker, a checklist that speaks of flying on a trip with no flight is a blocker (with "rewrite
 * it" as the fix), and a plan that does not yet say how the traveler gets there says so, total included.
 */
export function wayFaults(s: TripState): Finding[] {
  const out: Finding[] = [];
  const way = wayOf(s);
  if (!way) return out;
  const broken = wayBreaksWish(s);
  if (broken) {
    out.push({ id: `${FAULT}no-fly`, severity: "blocker", slotId: "flights", title: "The journey breaks what you asked for", detail: `${broken} Choose another way, or say you are happy to after all.`, fix: { label: "Look again without it", instruction: tripWish(s).noFly ? "No flights: by train, coach or car only" : "No car: by train, coach or plane only" }, sources: [] });
  }
  const slot = s.slot("flights");
  if (way.source === "none" && slot && slot.status !== "decided" && slot.status !== "locked") {
    out.push({ id: `${FAULT}way-open`, severity: "warning", slotId: "flights", title: "How you get there is not in the plan", detail: `Nothing is chosen for getting there and back, so the first and last day are planned around a guess and the total does not include the fare${way.noFly ? " (flights are left out, as you asked)" : ""}.`, fix: null, sources: [] });
  }
  const checklist = chosenOption(s, "logistics") ?? likelyOption(s, "logistics");
  if (checklist && checklist.data.kind === "logistics" && way.source !== "none") {
    const facts = wayFacts(s, way);
    const wrong = checklist.data.items.flatMap((i) => wayMismatches(i, facts).slice(0, 1).map((why) => `"${i.title}" ${why}`));
    if (wrong.length > 0) out.push({ id: `${FAULT}way-checklist`, severity: "blocker", slotId: "logistics", title: "The checklist is written for a different journey", detail: wrong.slice(0, 3).join("; "), fix: { label: "Rewrite the checklist", instruction: `Rewrite the checklist for the journey as chosen: by ${way.in.mode}, arriving at ${way.in.name} and leaving from ${way.out.name}.` }, sources: [] });
  }
  // A must-have the sources do not confirm for the chosen stay is said, never counted as met.
  for (const sl of s.slots) {
    if (sl.kind !== "stay") continue;
    const o = chosenOption(s, sl.slotId);
    if (!o || o.data.kind !== "stay" || !(o.data.unconfirmed ?? []).length) continue;
    out.push({ id: `${FAULT}stay-unconfirmed:${o.data.baseId}`, severity: "warning", slotId: sl.slotId, title: `Not confirmed for ${o.data.name}`.slice(0, 60), detail: `You asked for ${(o.data.unconfirmed ?? []).join(" and ")}. Nothing I found confirms ${o.data.name} has ${(o.data.unconfirmed ?? []).length === 1 ? "it" : "them"}: ask the property before you book, or pick a stay that confirms it.`, fix: { label: "Find one that confirms it", instruction: `Must be confirmed by the property's own listing: ${(o.data.unconfirmed ?? []).join(", ")}` }, sources: [] });
  }
  return out;
}
