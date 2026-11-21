import type { Activity, AgentOutput, DayPlan, Finding, FlightData, Price, RouteData, Source, StayData } from "@trip/protocol";
import { algos, inputsHash } from "./algos";
import { buildDayPlanCard, fallbackSource } from "./cards";
import { allActivities, composerIn, criticIn, likelyStays } from "./context";
import { clearOptions, decide, say } from "./ops";
import { asFlights, likelyOption, workingRoute } from "./slots";
import type { OptionRec, SolverHints, TripState } from "./state";
import { ensureTask, taskKey } from "./tasks";
import { frag, plural } from "./text";

type ComposerOut = AgentOutput<"composer">;

const numericKeys = (rec: Record<string, number>): Record<number, number> => {
  const out: Record<number, number> = {};
  for (const [k, v] of Object.entries(rec)) if (Number.isInteger(Number(k)) && typeof v === "number") out[Number(k)] = Math.max(0, v);
  return out;
};

/** What an activity costs the whole party: per-person prices are multiplied by the number of travelers (adults + children). */
export function groupCost(price: Price | null | undefined, travelers: number): number | null {
  if (!price) return null;
  const people = Math.max(1, Math.round(travelers));
  return Math.round((price.basis === "per_person" ? price.amount * people : price.amount) * 100) / 100;
}

/** Re-prices scheduled activities for the party (the solver copies the listed price as is). */
export function withGroupCosts(days: DayPlan[], activities: Activity[], travelers: number): DayPlan[] {
  const byId = new Map(activities.map((a) => [a.id, a] as const));
  return days.map((d) => ({ ...d, items: d.items.map((it) => {
    const a = it.activityId ? byId.get(it.activityId) : undefined;
    return a ? { ...it, cost: groupCost(a.price, travelers) } : it;
  }) }));
}

export const transferKey = (dir: "in" | "out", airport: string, baseId: string): string => `${dir}:${airport.trim().toUpperCase()}:${baseId}`;

/** Measured airport transfers for this route, when the host supplied a routing lookup (null = let the solver estimate from distance). */
function measuredTransfers(s: TripState, route: RouteData, flights: FlightData | null): { arrival: number | null; departure: number | null } {
  const first = route.bases[0];
  const last = route.bases[route.bases.length - 1];
  const entry = flights?.outbound.to ?? route.entryAirport;
  const exit = flights?.inbound.from ?? route.exitAirport;
  return {
    arrival: first ? s.meta.transfers[transferKey("in", entry, first.id)] ?? null : null,
    departure: last ? s.meta.transfers[transferKey("out", exit, last.id)] ?? null : null,
  };
}

/** Runs the solver with the trip's accumulated hints plus any extra ones. */
export function solve(s: TripState, route: RouteData, extra: Partial<SolverHints> = {}): { days: DayPlan[]; unusedActivityIds: string[] } {
  const brief = s.trip.brief;
  const sticky = s.meta.daysHints;
  const activities = allActivities(s);
  const known = new Set(activities.map((a) => a.id));
  const anchors = s.meta.discovery.accepted.filter((d) => known.has(d.id)).map((d) => ({ activityId: d.id, dayIndex: d.suggestedDayIndex }));
  const pin = [...sticky.pin, ...(extra.pin ?? [])].filter((p) => known.has(p.activityId));
  const flights = asFlights(likelyOption(s, "flights"));
  const stays: StayData[] = likelyStays(s, route);
  const solved = algos.solveDays({
    startDate: brief.dates.start ?? "",
    route,
    flights,
    stays,
    activities,
    anchors,
    pace: brief.pace ?? "moderate",
    energyBudgetByDay: numericKeys({ ...sticky.energyBudgetByDay, ...(extra.energyBudgetByDay ?? {}) }),
    drop: [...new Set([...sticky.drop, ...(extra.drop ?? [])])],
    pin,
    airportTransferMin: measuredTransfers(s, route, flights),
  });
  return { days: withGroupCosts(solved.days, activities, brief.travelers.adults + brief.travelers.children), unusedActivityIds: solved.unusedActivityIds };
}

/** Solver first, then the Composer narrates. Called by the planner when the days inputs are known. */
export function startCompose(s: TripState, hash: string): void {
  const R = workingRoute(s);
  const slot = s.slot("days");
  if (!R || !slot) return;
  const solved = solve(s, R.data);
  s.meta.days = { hash, schedule: solved.days, unused: solved.unusedActivityIds, refine: null, base: null };
  slot.inputsHash = hash;
  if (slot.status !== "stale") slot.status = "researching";
  const r = ensureTask(s, { agent: "composer", slotId: "days", hash, input: composerIn(s, R.data, solved.days, null), speculative: slot.speculative });
  if (r === "skipped") { slot.inputsHash = null; s.meta.days = null; }
}

/** When the Composer returns no solver hints for a one-day refine, read the obvious intent from the words. */
export function heuristicHints(text: string, dayIndex: number | null): SolverHints {
  const hints: SolverHints = { energyBudgetByDay: {}, drop: [], pin: [] };
  if (dayIndex == null) return hints;
  const t = text.toLowerCase();
  if (/\b(slow|slower|relax|relaxed|easy|easier|light|lighter|less|chill|calm|rest)\b/.test(t)) hints.energyBudgetByDay[String(dayIndex)] = 0.35;
  else if (/\b(more|pack|packed|busy|busier|fuller|add)\b/.test(t)) hints.energyBudgetByDay[String(dayIndex)] = 0.9;
  return hints;
}

function narrate(days: DayPlan[], out: ComposerOut, only: number | null): DayPlan[] {
  return days.map((d) => {
    const fallbackTitle = d.title?.trim() ? d.title : `Day ${d.index + 1}`;
    if (only != null && d.index !== only) return { ...d, title: fallbackTitle };
    const n = out.days.find((x) => x.index === d.index);
    if (!n) return { ...d, title: fallbackTitle };
    return {
      ...d,
      title: n.title.trim() || fallbackTitle,
      summary: n.summary.trim() || d.summary,
      items: d.items.map((it) => ({ ...it, note: n.itemNotes[it.id] ?? it.note })),
    };
  });
}

/** Used when the Composer fails: plain titles so the journey continues on the solver's schedule. */
export function fallbackNarrative(s: TripState): ComposerOut {
  const R = workingRoute(s);
  const days = s.meta.days?.schedule ?? [];
  return {
    days: days.map((d) => {
      const base = R?.data.bases.find((b) => b.id === d.baseId)?.name ?? "";
      const stops = d.items.filter((i) => i.type === "activity" || i.type === "anchor").map((i) => i.title);
      return { index: d.index, title: d.title?.trim() || `Day ${d.index + 1}${base ? ` · ${base}` : ""}`, summary: d.summary?.trim() || stops.slice(0, 3).join(", "), itemNotes: {} };
    }),
    solverHints: null,
  };
}

function daysSources(s: TripState, days: DayPlan[]): Source[] {
  const byId = new Map(allActivities(s).map((a) => [a.id, a] as const));
  const seen = new Set<string>();
  const out: Source[] = [];
  for (const d of days) for (const it of d.items) {
    for (const src of (it.activityId ? byId.get(it.activityId)?.sources : undefined) ?? []) {
      if (seen.has(src.url) || out.length >= 8) continue;
      seen.add(src.url);
      out.push(src);
    }
  }
  if (out.length === 0) out.push(...(workingRoute(s)?.sources.slice(0, 2) ?? []));
  if (out.length === 0) out.push(fallbackSource(s, "Scheduled by the itinerary solver"));
  return out;
}

const mergeHints = (a: SolverHints, b: SolverHints | null | undefined): SolverHints => {
  if (!b) return a;
  const pinned = new Map([...a.pin, ...b.pin].map((p) => [p.activityId, p] as const));
  return { energyBudgetByDay: { ...a.energyBudgetByDay, ...b.energyBudgetByDay }, drop: [...new Set([...a.drop, ...b.drop])], pin: [...pinned.values()] };
};

/** Composer result: apply solver hints by re-solving, merge the narrative, store the plan, send it to the Critic. */
export function applyComposer(s: TripState, hash: string, out: ComposerOut): void {
  const dm = s.meta.days;
  const slot = s.slot("days");
  const R = workingRoute(s);
  if (!dm || !slot || !R || dm.hash !== hash || slot.inputsHash !== hash) return;

  let days: DayPlan[];
  if (dm.refine && dm.refine.dayIndex != null && dm.base) {
    // One-day refine: every other day is pinned and copied over untouched.
    const idx = dm.refine.dayIndex;
    const hints = out.solverHints ?? heuristicHints(dm.refine.text, idx);
    const others = dm.base.filter((d) => d.index !== idx);
    const elsewhere = new Set(others.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
    const pins = others.flatMap((d) => d.items.filter((i) => i.activityId).map((i) => ({ activityId: i.activityId as string, dayIndex: d.index })));
    const energy = Object.fromEntries(Object.entries(hints.energyBudgetByDay).filter(([k]) => Number(k) === idx));
    const solved = solve(s, R.data, { energyBudgetByDay: energy, drop: hints.drop.filter((id) => !elsewhere.has(id)), pin: [...pins, ...hints.pin.filter((p) => p.dayIndex === idx && !elsewhere.has(p.activityId))] });
    const fresh = solved.days.find((d) => d.index === idx);
    const cleaned = fresh ? { ...fresh, items: fresh.items.filter((i) => !i.activityId || !elsewhere.has(i.activityId)) } : null;
    days = dm.base.map((d) => (d.index === idx && cleaned ? narrate([cleaned], out, idx)[0] ?? cleaned : d));
    s.meta.daysHints = mergeHints(s.meta.daysHints, { energyBudgetByDay: energy, drop: hints.drop.filter((id) => !elsewhere.has(id)), pin: hints.pin.filter((p) => p.dayIndex === idx && !elsewhere.has(p.activityId)) });
  } else {
    let schedule = dm.schedule;
    const hints = out.solverHints ?? (dm.refine ? heuristicHints(dm.refine.text, null) : null);
    if (hints && (Object.keys(hints.energyBudgetByDay).length > 0 || hints.drop.length > 0 || hints.pin.length > 0)) {
      s.meta.daysHints = mergeHints(s.meta.daysHints, hints);
      schedule = solve(s, R.data).days;
    }
    days = narrate(schedule, out, null);
  }

  const used = new Set(days.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
  const unused = allActivities(s).map((a) => a.id).filter((id) => !used.has(id));
  dm.schedule = days;
  dm.unused = unused;

  // The previous plan stays chosen while a decided slot is being re-checked; otherwise it is replaced now.
  clearOptions(s, "days", { remove: false });
  const ord = Math.max(-1, ...s.options.map((o) => o.ord)) + 1;
  const opt: OptionRec = {
    id: s.uuid(), slotId: "days", role: "best_fit", title: `${plural(days.length, "day")} in ${R.data.name}`,
    because: `Built around ${s.meta.discovery.accepted[0]?.title ?? "your must-sees"} at a ${s.trip.brief.pace ?? "moderate"} pace`,
    data: { kind: "days", days, unusedActivityIds: unused }, scores: null, sources: daysSources(s, days), status: "proposed", rejection: null,
    runId: null, srcId: hash, ord, createdAt: s.clock(),
  };
  s.options.push(opt);
  s.event("options.proposed", { slotId: "days", optionIds: [opt.id], days: days.length });

  const r = ensureTask(s, { agent: "critic", slotId: "days", hash: inputsHash(days), input: criticIn(s, R.data, "days", days), speculative: slot.speculative });
  if (r === "skipped") finishDays(s, s.meta.findings.days);
}

export const criticDaysKey = (days: DayPlan[]): string => taskKey("critic", "days", inputsHash(days));

/** Critic (scope "days") is back: either re-decide quietly (refine / re-check of a decided plan) or offer the plan. */
export function finishDays(s: TripState, findings: Finding[]): void {
  const slot = s.slot("days");
  const dm = s.meta.days;
  if (!slot || !dm) return;
  const opt = s.optionsOf("days").filter((o) => o.status === "proposed").pop();
  if (!opt || opt.data.kind !== "days") return;
  s.meta.findings.days = findings;
  const prior = s.slotMeta("days").prior;
  const blocked = findings.some((f) => f.severity === "blocker");

  if (prior && !blocked) {
    for (const o of s.options) if (o.slotId === "days" && o.id !== opt.id && (o.status === "chosen" || o.status === "proposed")) { o.status = "expired"; o.role = null; }
    if (dm.refine) {
      const idx = dm.refine.dayIndex;
      const day = idx != null ? opt.data.days.find((d) => d.index === idx) : undefined;
      say(s, day ? `Day ${day.index + 1} now: ${frag(day.summary || day.title)}. Nothing else changed.` : "Your days are updated. Have a look.");
      const card = buildDayPlanCard(s, opt, findings, {}, "answered");
      decide(s, slot, { optionId: opt.id, by: prior.by, reason: prior.reason, card, quiet: true });
    } else {
      // Quiet re-check after an upstream change: refresh the plan in place.
      const old = [...s.cards].reverse().find((c) => c.payload.type === "day_plan" && c.state === "answered");
      if (old && old.payload.type === "day_plan") { old.payload.optionId = opt.id; old.payload.days = opt.data.days; old.payload.findings = findings; }
      decide(s, slot, { optionId: opt.id, by: prior.by, reason: prior.reason, quiet: true });
      s.event("decision.restored", { slotId: "days", optionId: opt.id });
    }
    dm.refine = null;
    dm.base = null;
    return;
  }

  if (prior) {
    // The re-check found a blocker: the traveler has to look at it.
    for (const o of s.options) if (o.slotId === "days" && o.id !== opt.id && o.status === "chosen") { o.status = "expired"; o.role = null; }
    slot.decision = null;
    s.slotMeta("days").prior = null;
    s.event("slot.reopened", { slotId: "days", reason: "recheck_failed" });
  }
  slot.status = "options_ready";
  dm.refine = null;
  dm.base = null;
  buildDayPlanCard(s, opt, findings);
}
