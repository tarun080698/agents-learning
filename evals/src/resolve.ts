import type { Db } from "@trip/engine";
import { AIRPORTS, costTier } from "@trip/knowledge";
import type { Activity, DayPlan, DiningCandidate } from "@trip/protocol";
import { readCarrier } from "../../packages/agents/src/flight_scout/run";
import { perHead } from "../../packages/agents/src/logistics_officer/run";
import { LONG_EXIT_MIN, longExitNote } from "../../packages/engine/src/results";
import { mealCost } from "../../packages/agents/src/food_scout/run";
import { mergeDining, reachablePicks, tablesFor } from "../../packages/engine/src/algos/meals";
import { allActivities } from "../../packages/engine/src/context";
import { carryOut, describeDay, planRebuilder, requestedOps, solve, titleDay } from "../../packages/engine/src/days";
import { totalText, truthful } from "../../packages/engine/src/faults";
import { loadState, type SolverHints } from "../../packages/engine/src/state";
import { money } from "../../packages/engine/src/text";
import { distanceKm } from "@trip/knowledge";
import { chosen, hopMinutes } from "./checks";
import type { JourneyResult } from "./traveler";

/**
 * Re-solves the days of a trip that already exists, with today's solver, from the trip's own stored state: the same
 * route, flights, stays, activity pool, accepted finds and refinements. Nothing is written and no model is called.
 * The journey's view and dossier are replaced in memory, so the checks and the judge read the plan as it would be
 * built now. Days whose stops did not move keep their written title and summary; the others get plain, true ones.
 * The tables chosen for meals are kept where the meal still exists; a meal that is new has no table yet.
 */
export async function resolveDays(db: Db, journey: JourneyResult, o: { pool?: Activity[]; tables?: DiningCandidate[] } = {}): Promise<{ changedDays: number[]; before: DayPlan[]; after: DayPlan[]; droppedTables: number }> {
  const view = journey.view;
  if (!view) throw new Error("no trip view to re-solve");
  const routeOpt = chosen(view, "route");
  const daysOpt = chosen(view, "days");
  if (!routeOpt || routeOpt.data.kind !== "route" || !daysOpt || daysOpt.data.kind !== "days") throw new Error("the trip has no decided route and day plan to re-solve");
  const route = routeOpt.data;
  const before = daysOpt.data.days;

  const s = await db.begin("isolation level repeatable read read only", async (tx) => loadState(tx as never, journey.tripId));
  if (!s) throw new Error("trip state not found");
  // The flight as the Flight Scout now returns it: a clean carrier name, and the airport the flight really uses.
  const flightOpt = s.options.find((x) => x.data.kind === "flights" && x.status === "chosen");
  const viewFlight = chosen(view, "flights");
  if (flightOpt && flightOpt.data.kind === "flights") {
    const f = flightOpt.data;
    const out = readCarrier(f.outbound.airline ?? "", f.outbound.from, f.outbound.to);
    const back = readCarrier(f.inbound.airline ?? "", f.inbound.from, f.inbound.to);
    flightOpt.data = { ...f, outbound: { ...f.outbound, airline: out.airline || f.outbound.airline, to: out.to }, inbound: { ...f.inbound, airline: back.airline || f.inbound.airline, from: back.from } };
    if (viewFlight) viewFlight.data = flightOpt.data;
  }
  // A pool from a fresh Curator run (today's coverage rules) replaces the stored one when given.
  if (o.pool && s.meta.activities) s.meta.activities = { ...s.meta.activities, items: o.pool };
  // What the engine now says at the route stage about a last base far from the airport home.
  const lastBase = route.bases[route.bases.length - 1];
  const exitMin = lastBase ? s.meta.transfers[`out:${route.exitAirport.trim().toUpperCase()}:${lastBase.id}`] : undefined;
  if (lastBase && typeof exitMin === "number" && exitMin > LONG_EXIT_MIN && !route.tradeoffs.cons.some((c) => c.includes("fly home"))) route.tradeoffs.cons = [...route.tradeoffs.cons, longExitNote(lastBase.name, route.exitAirport, exitMin)];
  // And at the checklist stage about a fee charged per traveler.
  const logistics = chosen(view, "logistics");
  const people = Math.max(1, view.trip.brief.travelers.adults + view.trip.brief.travelers.children);
  if (logistics && logistics.data.kind === "logistics") logistics.data = { ...logistics.data, items: logistics.data.items.map((i) => ({ ...i, detail: perHead(i.detail, i.category, i.cost ?? -1, people) })) };

  // What the traveler asked of the days is carried out again the way the engine now does it: the plan is built with
  // no request applied, then each request (in the order it was made) is read into operations and carried out with the
  // engine's own carryOut and its own rebuild, alternatives and all. Nothing of the stored trip's old hints is reused.
  const none: SolverHints = { energyBudgetByDay: {}, drop: [], pin: [] };
  s.meta.daysHints = none;
  let current = solve(s, route);
  let sticky: SolverHints = none;
  const acts = allActivities(s);
  for (const st of journey.steps) {
    if (st.kind !== "refine" || !/^days\b/.test(st.detail)) continue;
    const text = /"([\s\S]*)"/.exec(st.detail)?.[1] ?? st.detail;
    const ops = requestedOps(text, current.days, acts);
    if (ops.length === 0) continue;
    const run = carryOut(ops, current.days, acts, planRebuilder(s, route, current.days, current.unusedActivityIds, sticky));
    sticky = { ...sticky, energyBudgetByDay: { ...sticky.energyBudgetByDay, ...run.hints.energyBudgetByDay }, maxStops: { ...(sticky.maxStops ?? {}), ...(run.hints.maxStops ?? {}) }, drop: [...new Set([...sticky.drop, ...run.hints.drop])].filter((id) => !run.hints.pin.some((p) => p.activityId === id)), pin: [...sticky.pin.filter((p) => !run.hints.pin.some((q) => q.activityId === p.activityId) && !run.hints.drop.includes(p.activityId)), ...run.hints.pin] };
    const on = new Set(run.days.flatMap((d) => d.items.map((i) => i.activityId)).filter((x): x is string => !!x));
    current = { days: run.days, unusedActivityIds: acts.map((a) => a.id).filter((id) => !on.has(id)) };
    for (const u of run.unmet) console.log(`  not made: ${u.asked}: ${u.reason}`);
  }
  const solved = current;
  const dining = chosen(view, "dining");
  // A table picked for the old shape of a day, which the new shape cannot reach in the time it leaves, is dropped:
  // that meal goes back to being a plain "Lunch" until the Food Scout is asked again (the checks say which).
  let picks = dining && dining.data.kind === "dining" ? dining.data.picks : [];
  const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const first = mergeDining(solved.days, picks);
  const stale = new Set<string>();
  for (const d of first) {
    const located = d.items.filter((i) => i.lat != null && i.lng != null && i.type !== "transfer");
    located.forEach((it, k) => {
      if (it.type !== "meal") return;
      const prev = located[k - 1];
      const next = located[k + 1];
      const far = (a: typeof it, b: typeof it): boolean => toMin(b.start) - toMin(a.end) + 5 < hopMinutes(distanceKm({ lat: a.lat as number, lng: a.lng as number }, { lat: b.lat as number, lng: b.lng as number }));
      if ((prev && prev.type !== "arrival" && far(prev, it)) || (next && next.type !== "departure" && far(it, next))) {
        const pick = picks.find((x) => x.dayIndex === d.index && it.title.endsWith(x.name));
        if (pick) stale.add(pick.id);
      }
    });
  }
  if (stale.size > 0) {
    picks = picks.filter((x) => !stale.has(x.id));
    if (dining && dining.data.kind === "dining") dining.data = { ...dining.data, picks };
  }
  // What a meal costs a head, as the Food Scout now caps it; and only the tables the new days still reach.
  const tier = costTier(AIRPORTS[route.entryAirport.trim().toUpperCase()]?.country ?? null);
  const tablePool = o.tables ?? (dining && dining.data.kind === "dining" ? dining.data.pool ?? [] : []);
  picks = tablesFor(solved.days, picks, { pool: tablePool, budget: view.trip.brief.budget.level, dietary: view.trip.brief.hard.dietary, people, tier, now: new Date().toISOString() });
  picks = reachablePicks(solved.days, picks.map((x) => ({ ...x, estCost: x.estCost == null ? x.estCost : mealCost(x.estCost, x.priceLevel, people, route.entryAirport, view.trip.brief.budget.level) })));
  if (dining && dining.data.kind === "dining") dining.data = { ...dining.data, picks };
  const merged = mergeDining(solved.days, picks);
  const stops = (d: DayPlan | undefined): string => (d ? d.items.filter((i) => i.type === "activity" || i.type === "anchor").map((i) => i.activityId ?? i.title).join("|") : "");
  const after = truthful(merged.map((d) => {
    const old = before.find((x) => x.index === d.index);
    return old && stops(old) === stops(d) ? { ...d, title: old.title, summary: old.summary } : { ...d, title: titleDay(d), summary: describeDay(d) };
  }));
  const sig = (d: DayPlan | undefined): string => (d ? d.items.map((i) => `${i.type}:${i.title}@${i.start}-${i.end}:${i.cost ?? ""}`).join("|") : "");
  const changedDays = after.filter((d) => sig(d) !== sig(before.find((x) => x.index === d.index))).map((d) => d.index + 1);

  daysOpt.data = { ...daysOpt.data, days: after, unusedActivityIds: solved.unusedActivityIds };
  const cost = (days: DayPlan[]): number => days.reduce((sum, d) => sum + d.items.reduce((t, i) => t + (i.cost ?? 0), 0), 0);
  const line = view.budget.lines.find((l) => l.slotId === "days");
  if (line) {
    const now = Math.round(cost(after) * 100) / 100;
    view.budget.total = Math.round((view.budget.total - line.amount + now) * 100) / 100;
    line.amount = now;
  }
  const open = after.flatMap((d) => d.items).filter((i) => (i.type === "activity" || i.type === "anchor") && i.cost == null && /price not confirmed/i.test(i.note ?? "")).length;
  if (open > 0) view.budget.unpricedCount = open; else delete view.budget.unpricedCount;
  // The sentence said at the lock, as the engine now words it: never "all in" while tickets are unpriced.
  for (const c of view.feed) {
    if (c.payload.type === "message" && /^Locked as v\d+: .* all in\./.test(c.payload.text)) c.payload.text = c.payload.text.replace(/^(Locked as v\d+: )(.*?) all in\./, (_m, head: string) => `${head}${totalText(money(view.budget.total, view.budget.currency), open)}.`);
  }
  for (const c of journey.cards) if (c.type === "message") c.summary = c.summary.replace(/^(Locked as v\d+: )(.*?) all in\./, (_m, head: string) => `${head}${totalText(money(view.budget.total, view.budget.currency), open)}.`);
  if (journey.dossier) {
    journey.dossier.days = after;
    journey.dossier.budget = view.budget;
  }
  return { changedDays, before, after, droppedTables: stale.size };
}
