import type { Activity, Base, DayItem, DayPlan, StayData } from "@trip/protocol";
import { AIRPORTS, airportTransferMinutes } from "@trip/knowledge";
import type { Algos } from "../contracts";
import { defaultTravelMinutes, haversineKm, type Point } from "./geo";
import { addDays, ceilTo, diffDays, fmtMin, MIN_PER_DAY, parseLocal, toMin, weekdayOf } from "./time";

/**
 * Itinerary solver. Three passes, all deterministic:
 *   1. Greedy assignment: anchors and pins first, then activities by priority, each to the day of its base where it
 *      adds the least travel (with a small penalty for already-full days).
 *   2. Local search: swap activities between days of the same base while total travel drops.
 *   3. Refill: one more greedy pass for anything the swaps made room for.
 * Every candidate day is checked by `sequenceDay`, a bounded depth-first search that orders the day's stops and
 * meals so that opening hours, best-time windows, travel legs and the day's start/end all hold.
 */

type Pace = "relaxed" | "moderate" | "packed";
type BestTime = Exclude<Activity["bestTime"], "any">;
type TravelFn = (a: Point, b: Point) => number;

/** Summed `activity.energy` a day may hold. */
export const PACE_ENERGY: Record<Pace, number> = { relaxed: 1.2, moderate: 1.8, packed: 2.5 };
/**
 * `energyBudgetByDay` overrides use the Composer's 0..1 scale, where 1 is a fully packed day whatever the trip's pace:
 * 0.35 is lighter than a relaxed day (0.88), 0.72 is a moderate day, 0.9 is nearly packed. Values above 1 are absolute.
 */
export const FULL_DAY_ENERGY = PACE_ENERGY.packed;
/** Day 0 keeps this share of the pace budget (jet lag). */
export const ARRIVAL_DAY_ENERGY_FACTOR = 0.5;

const hm = (h: number, m = 0): number => h * 60 + m;

/** Minute-of-day windows an activity must start in (at least half of it, capped at half the window, falls inside). */
export const BEST_TIME_WINDOWS: Record<BestTime, readonly [number, number]> = {
  sunrise: [hm(5, 30), hm(7, 30)],
  morning: [hm(8), hm(11, 30)],
  midday: [hm(11, 30), hm(14)],
  afternoon: [hm(14), hm(17)],
  sunset: [hm(17), hm(18, 30)],
  evening: [hm(18, 30), hm(21, 30)],
};

interface MealSpec { key: "lunch" | "dinner"; title: string; windowStart: number; windowEnd: number; durationMin: number }
/** Meal placeholders sit entirely inside their window. */
export const MEALS: readonly MealSpec[] = [
  { key: "lunch", title: "Lunch", windowStart: hm(12), windowEnd: hm(13, 30), durationMin: 60 },
  { key: "dinner", title: "Dinner", windowStart: hm(18, 30), windowEnd: hm(20), durationMin: 60 },
];

export const SOLVER = {
  assumedArrival: hm(10),
  arrivalBufferMin: 60, // immigration + bags
  airportTransferMin: 45, // airport <-> stay when the airport is not in the table and nothing was measured
  assumedDeparture: hm(18),
  airportCheckInMin: 135, // at the airport this long before the flight; the transfer comes on top
  dayEnd: hm(21, 30),
  earliestLeave: hm(7), // leaving the stay on an ordinary morning
  earliestStart: hm(8), // first non-sunrise stop
  sunriseLeave: hm(4, 30),
  baseChangeStart: hm(8, 30), // check out after breakfast, then move to the next base
  stepMin: 5,
  /** Search budget per day ordering; keeps worst-case days bounded and the result reproducible. */
  nodeLimit: 6000,
  /** Minutes of "virtual travel" a completely full day costs when choosing between days. */
  loadPenaltyMin: 40,
} as const;

const EPS = 1e-9;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/* ------------------------------------------------------------------ */
/* Day contexts                                                         */
/* ------------------------------------------------------------------ */

interface Home extends Point { name: string; placeId: string | null }
interface DayCtx {
  index: number;
  date: string;
  weekday: number;
  base: Base;
  home: Home;
  /** Fixed items before / after the flexible part of the day. */
  before: DayItem[];
  after: DayItem[];
  /** Earliest minute the traveller is free to leave `home`. */
  leave: number;
  /** Ordinary morning: sunrise activities may leave earlier than `leave`. */
  flexibleMorning: boolean;
  /** Latest minute a stop or meal may end. */
  end: number;
  last: boolean;
  meals: MealSpec[];
  energyBudget: number;
}

function item(partial: Pick<DayItem, "id" | "type" | "title" | "start" | "end"> & Partial<DayItem>): DayItem {
  return { activityId: null, placeId: null, lat: null, lng: null, travelMinFromPrev: null, note: null, cost: null, ...partial };
}

function homeOf(base: Base, stays: StayData[]): Home {
  const stay = stays.find((s) => s.baseId === base.id);
  return stay
    ? { lat: stay.lat, lng: stay.lng, name: stay.name, placeId: stay.placeId }
    : { lat: base.lat, lng: base.lng, name: base.name, placeId: null };
}

type SolveArgs = Parameters<Algos["solveDays"]>[0];

/** Road minutes between an airport and a stay: the measured value when given, else from the distance, else a flat default. */
export function transferMinutes(measured: number | null | undefined, airportCode: string, stay: Point): number {
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) return Math.max(5, Math.min(360, Math.round(measured)));
  const airport = AIRPORTS[airportCode.trim().toUpperCase()];
  if (airport && !(stay.lat === 0 && stay.lng === 0)) return Math.min(360, airportTransferMinutes(airport, stay));
  return SOLVER.airportTransferMin;
}

function buildDays(args: SolveArgs, tm: TravelFn): DayCtx[] {
  const bases = args.route.bases;
  const lastBase = bases[bases.length - 1];
  if (!lastBase) return [];
  const baseByDay: Base[] = [];
  for (const b of bases) for (let n = 0; n < Math.max(0, b.nights); n++) baseByDay.push(b);
  baseByDay.push(lastBase); // departure day
  const count = baseByDay.length;
  const paceBudget = PACE_ENERGY[args.pace];
  const out: DayCtx[] = [];

  for (let i = 0; i < count; i++) {
    const base = baseByDay[i] ?? lastBase;
    const prevBase = i > 0 ? baseByDay[i - 1] ?? base : base;
    const date = addDays(args.startDate, i);
    const home = homeOf(base, args.stays);
    const before: DayItem[] = [];
    const after: DayItem[] = [];
    let leave: number = SOLVER.earliestLeave;
    let flexibleMorning = true;
    let end: number = SOLVER.dayEnd;

    if (i === 0) {
      const arr = parseLocal(args.flights?.outbound.arriveLocal ?? null);
      const landedEarlier = arr !== null && diffDays(args.startDate, arr.date) < 0; // slept there already: a normal morning
      if (!landedEarlier) {
        const at = arr?.min ?? SOLVER.assumedArrival;
        const cleared = Math.min(MIN_PER_DAY - 1, at + SOLVER.arrivalBufferMin);
        const airport = args.flights?.outbound.to ?? args.route.entryAirport;
        const transfer = transferMinutes(args.airportTransferMin?.arrival, airport, home);
        const atStay = Math.min(MIN_PER_DAY - 1, cleared + transfer);
        before.push(item({ id: "d0-arrival", type: "arrival", title: `Arrive at ${airport}`, start: fmtMin(at), end: fmtMin(cleared) }));
        before.push(item({
          id: "d0-transfer", type: "transfer", title: `Transfer to ${home.name}`, start: fmtMin(cleared), end: fmtMin(atStay),
          lat: home.lat, lng: home.lng, placeId: home.placeId, note: `About ${transfer} min from the airport.`,
        }));
        leave = atStay;
        flexibleMorning = false;
      }
    } else if (prevBase.id !== base.id) {
      const from = homeOf(prevBase, args.stays);
      const start = SOLVER.baseChangeStart;
      const arrive = Math.min(MIN_PER_DAY - 1, start + tm(from, home));
      before.push(item({
        id: `d${i}-transfer`, type: "transfer", title: `Transfer to ${base.name}`, start: fmtMin(start), end: fmtMin(arrive),
        lat: home.lat, lng: home.lng, placeId: home.placeId, note: `${from.name} to ${home.name}`,
      }));
      leave = arrive;
      flexibleMorning = false;
    }

    const last = i === count - 1;
    if (last) {
      const dep = parseLocal(args.flights?.inbound.departLocal ?? null);
      let depAbs: number = dep?.min ?? SOLVER.assumedDeparture;
      if (dep !== null && dep.min !== null && diffDays(date, dep.date) === 1) depAbs += MIN_PER_DAY; // leaves after midnight
      const airport = args.flights?.inbound.from ?? args.route.exitAirport;
      const transfer = transferMinutes(args.airportTransferMin?.departure, airport, home);
      // Leave the stay early enough to drive to the airport and still be there well before the flight.
      const cutoff = Math.floor((depAbs - SOLVER.airportCheckInMin - transfer) / SOLVER.stepMin) * SOLVER.stepMin;
      end = Math.min(SOLVER.dayEnd, cutoff);
      const fixedEnd = before.length > 0 ? leave : 0;
      const start = Math.max(Math.min(cutoff, MIN_PER_DAY - 1), fixedEnd, 0);
      after.push(item({
        id: `d${i}-departure`, type: "departure", title: `Depart from ${airport}`, start: fmtMin(start), end: fmtMin(Math.max(start, Math.min(depAbs, MIN_PER_DAY - 1))),
        note: `About ${transfer} min to the airport. ${depAbs >= MIN_PER_DAY ? `Flight leaves at ${fmtMin(depAbs - MIN_PER_DAY)} the next day` : `Flight leaves at ${fmtMin(depAbs)}`}.`,
      }));
    }

    const meals = MEALS.filter((m) => {
      const start = ceilTo(Math.max(leave, m.windowStart), SOLVER.stepMin);
      return start + m.durationMin <= Math.min(m.windowEnd, end);
    });

    const override = args.energyBudgetByDay?.[i];
    const energyBudget = typeof override === "number" && Number.isFinite(override)
      ? (override <= 1 ? FULL_DAY_ENERGY * Math.max(0, override) : override) // 0..1 = share of a fully packed day; above 1 = absolute
      : i === 0 ? paceBudget * ARRIVAL_DAY_ENERGY_FACTOR : paceBudget;

    out.push({ index: i, date, weekday: weekdayOf(date), base, home, before, after, leave, flexibleMorning, end, last, meals, energyBudget });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* One day: order stops and meals                                       */
/* ------------------------------------------------------------------ */

type SeqNode =
  | { kind: "act"; id: string; act: Activity; relaxed: boolean }
  | { kind: "meal"; id: string; meal: MealSpec };
interface Placed { node: SeqNode; start: number; end: number; travel: number | null }
interface SeqResult { placed: Placed[]; travel: number; finish: number }

function openWindow(a: Activity): { open: number; close: number } | null {
  if (!a.openHours) return null;
  const open = toMin(a.openHours.open);
  let close = toMin(a.openHours.close);
  if (close <= open) close += MIN_PER_DAY; // "18:00"-"02:00", or "00:00" meaning midnight
  return { open, close };
}

function slotFor(day: DayCtx, node: SeqNode, t: number, loc: Point, nothingPlaced: boolean, tm: TravelFn): { start: number; end: number; travel: number | null } | null {
  if (node.kind === "meal") {
    const m = node.meal;
    const start = ceilTo(Math.max(t, m.windowStart), SOLVER.stepMin);
    return start + m.durationMin <= Math.min(m.windowEnd, day.end) ? { start, end: start + m.durationMin, travel: null } : null;
  }
  const a = node.act;
  const travel = tm(loc, a);
  const strictWindow = a.bestTime !== "any" && !node.relaxed;
  let earliest: number;
  if (nothingPlaced && day.flexibleMorning && strictWindow && a.bestTime === "sunrise") earliest = SOLVER.sunriseLeave + travel;
  else earliest = Math.max(t + travel, SOLVER.earliestStart);
  let latest = day.end - a.durationMin;
  if (strictWindow && a.bestTime !== "any") {
    const [ws, we] = BEST_TIME_WINDOWS[a.bestTime];
    earliest = Math.max(earliest, ws);
    latest = Math.min(latest, we - Math.min(a.durationMin, we - ws) / 2);
  }
  const hours = openWindow(a);
  if (hours) {
    earliest = Math.max(earliest, hours.open);
    latest = Math.min(latest, hours.close - a.durationMin);
  }
  const start = ceilTo(earliest, SOLVER.stepMin);
  return start <= latest ? { start, end: start + a.durationMin, travel } : null;
}

/** Best feasible order for one day (least travel, then earliest finish), or null when the set cannot fit. */
function sequenceDay(day: DayCtx, acts: Activity[], relaxed: ReadonlySet<string>, tm: TravelFn): SeqResult | null {
  const nodes: SeqNode[] = [...acts].sort((a, b) => cmp(a.id, b.id)).map((act) => ({ kind: "act", id: act.id, act, relaxed: relaxed.has(act.id) }));
  for (const meal of day.meals) nodes.push({ kind: "meal", id: meal.key, meal });
  const n = nodes.length;
  const used: boolean[] = new Array<boolean>(n).fill(false);
  const stack: Placed[] = [];
  let best: SeqResult | null = null;
  let visits = 0;

  const dfs = (t: number, loc: Point, travelSum: number, lastActEnd: number | null): void => {
    if (++visits > SOLVER.nodeLimit) return;
    if (stack.length === n) {
      const back = lastActEnd !== null ? tm(loc, day.home) : 0;
      // Departure day: the traveller must be back at the stay for the bags before the airport cut-off.
      if (day.last && lastActEnd !== null && lastActEnd + back > day.end) return;
      const total = travelSum + (day.last ? 0 : back);
      if (best === null || total < best.travel || (total === best.travel && t < best.finish)) best = { placed: stack.slice(), travel: total, finish: t };
      return;
    }
    if (best !== null && travelSum > best.travel) return;
    const options: { i: number; node: SeqNode; start: number; end: number; travel: number | null }[] = [];
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const node = nodes[i];
      if (!node) continue;
      const slot = slotFor(day, node, t, loc, stack.length === 0, tm);
      if (!slot) return; // time only moves forward: a stop that cannot go next can never go later
      options.push({ i, node, ...slot });
    }
    options.sort((a, b) => a.start - b.start || cmp(a.node.id, b.node.id));
    for (const o of options) {
      used[o.i] = true;
      stack.push({ node: o.node, start: o.start, end: o.end, travel: o.travel });
      dfs(o.end, o.node.kind === "act" ? o.node.act : loc, travelSum + (o.travel ?? 0), o.node.kind === "act" ? o.end : lastActEnd);
      stack.pop();
      used[o.i] = false;
    }
  };
  dfs(day.leave, day.home, 0, null);
  return best;
}

/* ------------------------------------------------------------------ */
/* Solve                                                                */
/* ------------------------------------------------------------------ */

export interface SolveOptions {
  /** Pass 2 (swap activities between days of the same base to cut travel). On by default; off is for diagnostics and tests. */
  localSearch?: boolean;
}

export const solveDays: Algos["solveDays"] = (args) => solveDaysWith(args, {});

export function solveDaysWith(args: SolveArgs, options: SolveOptions): { days: DayPlan[]; unusedActivityIds: string[] } {
  const travelCache = new Map<string, number>();
  const rawTravel = args.travelMinutes ?? defaultTravelMinutes;
  const tm: TravelFn = (a, b) => {
    const key = `${a.lat},${a.lng}|${b.lat},${b.lng}`;
    const hit = travelCache.get(key);
    if (hit !== undefined) return hit;
    const v = rawTravel({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng });
    const minutes = Number.isFinite(v) ? Math.max(0, Math.ceil(v)) : 0;
    travelCache.set(key, minutes);
    return minutes;
  };

  const days = buildDays(args, tm);
  const dropped = new Set(args.drop ?? []);
  const byId = new Map<string, Activity>();
  for (const a of args.activities) if (!byId.has(a.id)) byId.set(a.id, a);
  const order = [...byId.keys()];
  if (days.length === 0) return { days: [], unusedActivityIds: order };

  const baseIds = new Set(args.route.bases.map((b) => b.id));
  const baseOf = (a: Activity): string => {
    if (baseIds.has(a.baseId)) return a.baseId;
    let nearest = args.route.bases[0];
    for (const b of args.route.bases) if (nearest && haversineKm(a, b) < haversineKm(a, nearest)) nearest = b;
    return nearest?.id ?? a.baseId;
  };
  const openOn = (a: Activity, d: DayCtx): boolean => a.openDays === null || a.openDays.includes(d.weekday);

  // Fixed days: pins first, anchors override. `drop` wins over both.
  const fixed = new Map<string, { dayIndex: number; type: "anchor" | "activity" }>();
  const validDay = (i: number): boolean => Number.isInteger(i) && i >= 0 && i < days.length;
  for (const p of args.pin ?? []) if (byId.has(p.activityId) && !dropped.has(p.activityId) && validDay(p.dayIndex)) fixed.set(p.activityId, { dayIndex: p.dayIndex, type: "activity" });
  for (const p of args.anchors) if (byId.has(p.activityId) && !dropped.has(p.activityId) && validDay(p.dayIndex)) fixed.set(p.activityId, { dayIndex: p.dayIndex, type: "anchor" });

  const assigned: Activity[][] = days.map(() => []);
  const energy: number[] = days.map(() => 0);
  const placedIds = new Set<string>();
  const relaxed = new Set<string>();
  const seqCache = new Map<string, SeqResult | null>();
  const seq = (d: DayCtx, acts: Activity[]): SeqResult | null => {
    const ids = acts.map((a) => (relaxed.has(a.id) ? `${a.id}~` : a.id)).sort(cmp);
    const key = `${d.index}|${ids.join("|")}`;
    const hit = seqCache.get(key);
    if (hit !== undefined) return hit;
    const r = sequenceDay(d, acts, relaxed, tm);
    seqCache.set(key, r);
    return r;
  };
  const put = (a: Activity, d: DayCtx): void => {
    assigned[d.index]?.push(a);
    energy[d.index] = (energy[d.index] ?? 0) + a.energy;
    placedIds.add(a.id);
  };

  // 1a. Anchors and pins: the day is fixed and they are never refused for energy. Opening days and hours still hold;
  //     if the preferred time-of-day window cannot be met on that day, it is relaxed for this stop only.
  const fixedOrder = [...fixed.entries()].sort((x, y) => x[1].dayIndex - y[1].dayIndex || (x[1].type === y[1].type ? 0 : x[1].type === "anchor" ? -1 : 1) || cmp(x[0], y[0]));
  for (const [id, f] of fixedOrder) {
    const a = byId.get(id);
    const d = days[f.dayIndex];
    if (!a || !d || !openOn(a, d)) continue;
    const current = assigned[d.index] ?? [];
    if (seq(d, [...current, a])) { put(a, d); continue; }
    relaxed.add(a.id);
    if (seq(d, [...current, a])) put(a, d);
    else relaxed.delete(a.id);
  }

  // 1b / 3. Everything else by priority.
  const greedy = (): void => {
    const pool = [...byId.values()]
      .filter((a) => !dropped.has(a.id) && !placedIds.has(a.id) && !fixed.has(a.id))
      .sort((a, b) => b.priority - a.priority || cmp(a.id, b.id));
    for (const a of pool) {
      const home = baseOf(a);
      let pick: { d: DayCtx; score: number } | null = null;
      for (const d of days) {
        if (d.base.id !== home || !openOn(a, d) || d.energyBudget <= 0) continue;
        const used = energy[d.index] ?? 0;
        if (used + a.energy > d.energyBudget + EPS) continue;
        const current = assigned[d.index] ?? [];
        const withA = seq(d, [...current, a]);
        if (!withA) continue;
        const added = withA.travel - (seq(d, current)?.travel ?? 0);
        const score = added + SOLVER.loadPenaltyMin * ((used + a.energy) / d.energyBudget);
        if (pick === null || score < pick.score - EPS) pick = { d, score };
      }
      if (pick) put(a, pick.d);
    }
  };
  greedy();

  // 2. Local search: swap two free activities between days of the same base when total travel drops.
  const totalTravel = (i: number, acts: Activity[]): number | null => {
    const d = days[i];
    const r = d ? seq(d, acts) : null;
    return r ? r.travel : null;
  };
  let improved = options.localSearch !== false;
  for (let round = 0; improved && round < 25; round++) {
    improved = false;
    search: for (let i = 0; i < days.length; i++) {
      for (let j = i + 1; j < days.length; j++) {
        const di = days[i];
        const dj = days[j];
        const actsI = assigned[i];
        const actsJ = assigned[j];
        if (!di || !dj || !actsI || !actsJ || di.base.id !== dj.base.id) continue;
        const before = (totalTravel(i, actsI) ?? 0) + (totalTravel(j, actsJ) ?? 0);
        for (const a of [...actsI].sort((x, y) => cmp(x.id, y.id))) {
          if (fixed.has(a.id) || !openOn(a, dj)) continue;
          for (const b of [...actsJ].sort((x, y) => cmp(x.id, y.id))) {
            if (fixed.has(b.id) || !openOn(b, di)) continue;
            const ei = (energy[i] ?? 0) - a.energy + b.energy;
            const ej = (energy[j] ?? 0) - b.energy + a.energy;
            if (ei > Math.max(di.energyBudget, energy[i] ?? 0) + EPS || ej > Math.max(dj.energyBudget, energy[j] ?? 0) + EPS) continue;
            const nextI = actsI.map((x) => (x.id === a.id ? b : x));
            const nextJ = actsJ.map((x) => (x.id === b.id ? a : x));
            const ti = totalTravel(i, nextI);
            const tj = totalTravel(j, nextJ);
            if (ti === null || tj === null || ti + tj > before - 1 + EPS) continue;
            assigned[i] = nextI;
            assigned[j] = nextJ;
            energy[i] = ei;
            energy[j] = ej;
            improved = true;
            break search;
          }
        }
      }
    }
  }

  greedy();

  // Emit.
  const plans: DayPlan[] = days.map((d) => {
    const acts = assigned[d.index] ?? [];
    const r = seq(d, acts) ?? seq(d, []) ?? { placed: [], travel: 0, finish: d.leave };
    const scheduled = new Set(r.placed.filter((p) => p.node.kind === "act").map((p) => p.node.id));
    for (const a of acts) if (!scheduled.has(a.id)) placedIds.delete(a.id); // defensive: never claim an unscheduled stop
    const flexible: DayItem[] = r.placed.map((p) => {
      if (p.node.kind === "meal") return item({ id: `d${d.index}-${p.node.meal.key}`, type: "meal", title: p.node.meal.title, start: fmtMin(p.start), end: fmtMin(p.end) });
      const a = p.node.act;
      return item({
        id: `d${d.index}-${a.id}`,
        type: fixed.get(a.id)?.type === "anchor" ? "anchor" : "activity",
        title: a.name, start: fmtMin(p.start), end: fmtMin(p.end),
        activityId: a.id, placeId: a.placeId, lat: a.lat, lng: a.lng,
        travelMinFromPrev: p.travel,
        note: [a.needsBooking ? "Book ahead." : null, relaxed.has(a.id) ? `Outside its usual ${a.bestTime} window to fit this day.` : null].filter((x) => x !== null).join(" ") || null,
        cost: a.price ? a.price.amount : null,
      });
    });
    const items = [...d.before, ...flexible, ...d.after];
    const names = r.placed.filter((p) => p.node.kind === "act").map((p) => (p.node.kind === "act" ? p.node.act.name : ""));
    const title = d.index === 0 && d.before.length > 0 ? `Arrival in ${d.base.name}`
      : d.last ? `Departure from ${d.base.name}`
      : d.before.length > 0 ? `On to ${d.base.name}`
      : `Day ${d.index + 1} in ${d.base.name}`;
    const summary = names.length > 0 ? names.join(", ") : d.last ? "Pack up and head to the airport." : "Free time to settle in and wander.";
    return { index: d.index, date: d.date, baseId: d.base.id, title, summary, items };
  });

  return { days: plans, unusedActivityIds: order.filter((id) => !placedIds.has(id)) };
}
