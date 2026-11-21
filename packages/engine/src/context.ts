import { findPack } from "@trip/knowledge";
import type { AgentInput, Brief, DayPlan, DestinationPack, RouteData, StayData } from "@trip/protocol";
import { algos } from "./algos";
import { ROUTE_CHECK_PREFIX } from "./airports";
import { todayIso } from "./dates";
import { flightBriefing } from "./flights";
import { PRIMARY } from "./ops";
import { asFlights, asStay, chosenOption, likelyOption, orderedSlots, rejectedNames, staySlotId, stayWindow } from "./slots";
import { optionToProtocol, type TripState } from "./state";

/**
 * Builds each agent's input (AGENT_IO[agent].in). Agents only ever see this: the brief, upstream decisions,
 * taste, constraints and a pack excerpt. Never the raw conversation.
 */

export function packFor(brief: Brief): DestinationPack | null {
  if (!brief.destination) return null;
  try {
    return findPack(brief.destination.query) ?? null;
  } catch {
    return null;
  }
}

/** Agents without a `constraints` field receive refinements appended to the brief's prompt text. */
function briefFor(s: TripState, slotId: string): Brief {
  const c = s.meta.slots[slotId]?.constraints ?? [];
  if (c.length === 0) return s.trip.brief;
  return { ...s.trip.brief, rawPrompt: `${s.trip.brief.rawPrompt}\n\nRefinements for ${s.slotMeta(slotId).label}: ${c.join("; ")}` };
}

const memoriesFor = (s: TripState): AgentInput<"intake">["memories"] =>
  s.memories.map((m) => ({ key: m.key, value: m.value, hard: m.hard, confidence: m.confidence }));

export const intakeIn = (s: TripState, prompt: string): AgentInput<"intake"> => ({ prompt, today: todayIso(), memories: memoriesFor(s) });

export function conciergeIn(s: TripState, message: string): AgentInput<"concierge"> {
  const visibleCards: AgentInput<"concierge">["visibleCards"] = [];
  for (const c of s.cards) {
    if (c.state !== "shown") continue;
    const p = c.payload;
    const open = PRIMARY.has(p.type) || p.type === "duel" || p.type === "discovery" || p.type === "memory_prompt" || (p.type === "notice" && p.choices.length > 0 && p.choice == null);
    if (!open) continue;
    let summary: string = p.type;
    let options: { optionId: string; title: string; role: string | null }[] = [];
    if (p.type === "options") {
      summary = `${p.title ?? s.slotMeta(p.slotId).label}: recommended ${s.option(p.pickId)?.title ?? "the first"} because ${p.because}`;
      options = p.optionIds.map((id) => s.option(id)).filter((o) => !!o).map((o) => ({ optionId: o.id, title: o.title, role: o.role }));
    } else if (p.type === "ask") summary = p.questions.filter((q) => q.answer == null).map((q) => `${q.id}: ${q.prompt}`).join(" | ");
    else if (p.type === "duel") summary = `This or that: (a) ${p.a.label} / (b) ${p.b.label}`;
    else if (p.type === "day_plan") summary = `Day plan: ${p.days.map((d) => `Day ${d.index + 1} ${d.title}`).join("; ")}`;
    else if (p.type === "dining") summary = p.summary;
    else if (p.type === "checklist") summary = `Checklist: ${p.items.map((i) => `${i.id}=${i.title}`).join("; ")}`;
    else if (p.type === "notice") summary = `${p.title}: ${p.detail} [${p.choices.map((ch) => ch.value).join(", ")}]`;
    else if (p.type === "discovery") summary = `${p.title}: ${p.addLabel}?`;
    else if (p.type === "gate") summary = `${p.title} (${p.confirmLabel} / ${p.cancelLabel})`;
    else if (p.type === "review") summary = `Review: ${p.findings.length} findings, total ${p.budget.total} ${p.budget.currency}, canLock=${p.canLock}`;
    else if (p.type === "memory_prompt") summary = p.label;
    visibleCards.push({ cardId: c.id, type: p.type, slotId: c.slotId, summary, options });
  }
  return {
    message,
    brief: s.trip.brief,
    slots: s.slots.map((x) => ({ slotId: x.slotId, label: s.slotMeta(x.slotId).label, status: x.status, decisionTitle: s.option(x.decision?.optionId)?.title ?? null })),
    visibleCards,
    today: todayIso(),
  };
}

export const strategistIn = (s: TripState): AgentInput<"strategist"> => ({ brief: briefFor(s, "route"), taste: s.taste, pack: packFor(s.trip.brief) });

/**
 * The Flight Scout gets the route's distance, expected nonstop time and the sanity limits up front (lines starting
 * with "Route check:"), then the traveler's own refinements, then whatever got its last answer thrown out.
 */
export const flightScoutIn = (s: TripState, route: RouteData): AgentInput<"flight_scout"> => ({
  brief: s.trip.brief, route,
  constraints: [
    ...flightBriefing(s.trip.brief, route),
    ...(s.meta.slots.flights?.constraints ?? []),
    ...(s.meta.slots.flights?.guard ?? []).map((reason) => `${ROUTE_CHECK_PREFIX} your previous answer was rejected: ${reason}`),
  ],
});

const BAND: Record<Brief["budget"]["level"], { min: number; max: number }> = { low: { min: 15, max: 60 }, mid: { min: 40, max: 140 }, high: { min: 120, max: 450 } };

export function stayScoutIn(s: TripState, route: RouteData, baseId: string): AgentInput<"stay_scout"> | null {
  const w = stayWindow(s.trip.brief, route, baseId);
  if (!w) return null;
  const slotId = staySlotId(baseId);
  return {
    brief: s.trip.brief, taste: s.taste, base: w.base, checkIn: w.checkIn, checkOut: w.checkOut, budgetPerNight: BAND[s.trip.brief.budget.level],
    constraints: [...(s.meta.slots[slotId]?.constraints ?? [])], excludeNames: rejectedNames(s, slotId),
  };
}

export const curatorIn = (s: TripState, route: RouteData): AgentInput<"experience_curator"> => ({ brief: s.trip.brief, taste: s.taste, route, pack: packFor(s.trip.brief) });
export const discoveryIn = (s: TripState, route: RouteData): AgentInput<"discovery_scout"> => ({ brief: s.trip.brief, taste: s.taste, route });
export const logisticsIn = (s: TripState, route: RouteData): AgentInput<"logistics_officer"> => ({ brief: briefFor(s, "logistics"), route });
export const foodScoutIn = (s: TripState, route: RouteData, days: DayPlan[]): AgentInput<"food_scout"> => ({ brief: briefFor(s, "dining"), taste: s.taste, route, days });

/** Stays in route order, using the decision or (speculatively) the best fit. */
export function likelyStays(s: TripState, route: RouteData): StayData[] {
  const out: StayData[] = [];
  for (const b of route.bases) {
    const d = asStay(likelyOption(s, staySlotId(b.id)));
    if (d) out.push(d);
  }
  return out;
}

export function composerIn(s: TripState, route: RouteData, schedule: DayPlan[], refine: { text: string; dayIndex: number | null } | null): AgentInput<"composer"> {
  return {
    brief: s.trip.brief, taste: s.taste, route, flights: asFlights(likelyOption(s, "flights")), stays: likelyStays(s, route), schedule,
    activities: allActivities(s), refine,
  };
}

/** Curated pool plus accepted discoveries (as anchors the solver plans around). */
export function allActivities(s: TripState): AgentInput<"composer">["activities"] {
  const pool = s.meta.activities?.items ?? [];
  const ids = new Set(pool.map((a) => a.id));
  const extra = s.meta.discovery.accepted.filter((d) => !ids.has(d.id)).map((d) => discoveryActivity(s, d));
  return [...pool, ...extra];
}

function discoveryActivity(s: TripState, d: TripState["meta"]["discovery"]["accepted"][number]): AgentInput<"composer">["activities"][number] {
  const route = s.options.find((o) => o.data.kind === "route" && o.data.bases.some((b) => b.id === d.baseId));
  const base = route && route.data.kind === "route" ? route.data.bases.find((b) => b.id === d.baseId) : undefined;
  return {
    id: d.id, baseId: d.baseId, placeId: null, name: d.title, blurb: d.detail, lat: d.location?.lat ?? base?.lat ?? 0, lng: d.location?.lng ?? base?.lng ?? 0,
    durationMin: d.durationMin, bestTime: d.bestTime, openDays: null, openHours: null, price: d.price, needsBooking: false, priority: 1, energy: 0.3,
    indoor: false, photos: d.image ? [d.image] : [], traitTags: d.traitTags, sources: d.sources,
  };
}

export function criticIn(s: TripState, route: RouteData, scope: "days" | "final", days: DayPlan[]): AgentInput<"critic"> {
  const dining = chosenOption(s, "dining");
  const logistics = chosenOption(s, "logistics") ?? likelyOption(s, "logistics");
  const budget = algos.computeBudget({ brief: s.trip.brief, slots: orderedSlots(s), options: s.options.filter((o) => o.status !== "expired").map(optionToProtocol) });
  return {
    brief: s.trip.brief, route, flights: asFlights(likelyOption(s, "flights")), stays: likelyStays(s, route), days,
    dining: dining && dining.data.kind === "dining" ? dining.data.picks : [],
    logistics: logistics && logistics.data.kind === "logistics" ? logistics.data.items : [],
    budget: { total: budget.total, cap: budget.cap }, scope,
  };
}
