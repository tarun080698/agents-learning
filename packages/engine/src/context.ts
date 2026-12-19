import { AIRPORTS, findPack, nightlyBand, nightlyBandForCap } from "@trip/knowledge";
import type { AgentInput, Brief, DayPlan, DestinationPack, RouteData, StayData } from "@trip/protocol";
import { algos } from "./algos";
import { ROUTE_CHECK_PREFIX } from "./airports";
import { todayIso } from "./dates";
import { flightBriefing, flightCheckContext, modesFor } from "./flights";
import { wayOf } from "./journey";
import { PRIMARY } from "./ops";
import { asFlights, asStay, chosenOption, currentOption, likelyOption, orderedSlots, rejectedNames, staySlotId, stayWindow, wishTexts } from "./slots";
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
  // The only ways that may come back, best first: what the traveler ruled out is not in the list.
  modes: modesFor(flightCheckContext(s.trip.brief, route, wishTexts(s))),
  constraints: [
    ...flightBriefing(s.trip.brief, route, wishTexts(s)),
    ...(s.meta.slots.flights?.constraints ?? []),
    ...(s.meta.slots.flights?.guard ?? []).map((reason) => `${ROUTE_CHECK_PREFIX} your previous answer was rejected: ${reason}`),
    ...(s.meta.slots.flights?.returnNotBefore ? [`${ROUTE_CHECK_PREFIX} the journey home must leave at or after ${s.meta.slots.flights.returnNotBefore.slice(11, 16)} on ${s.meta.slots.flights.returnNotBefore.slice(0, 10)}: earlier departures are rejected.`] : []),
    ...(s.meta.slots.flights?.arriveNotAfter ? [`${ROUTE_CHECK_PREFIX} the journey out must arrive by ${s.meta.slots.flights.arriveNotAfter.slice(11, 16)} on ${s.meta.slots.flights.arriveNotAfter.slice(0, 10)}: later arrivals are rejected.`] : []),
  ],
});

/** The nightly band for this trip: by the destination country's cost level, the budget level and the size of the party. */
export function stayBand(brief: Brief, route: RouteData): { min: number; max: number } {
  const country = AIRPORTS[route.entryAirport.toUpperCase()]?.country ?? null;
  // An amount the traveler gave for the whole trip sets the band: what is left for rooms after the fare and the days.
  const cap = brief.budget.cap;
  if (cap != null && cap > 0 && brief.nights != null && brief.nights > 0 && brief.assumptions.some((x) => x.field === "budget" && x.source === "stated" && /\d/.test(x.label))) {
    const origin = brief.origin?.airport ? AIRPORTS[brief.origin.airport.toUpperCase()] : undefined;
    const entry = AIRPORTS[route.entryAirport.toUpperCase()];
    const km = origin && entry ? Math.hypot((origin.lat - entry.lat) * 111, (origin.lng - entry.lng) * 111 * Math.cos((entry.lat * Math.PI) / 180)) : null;
    return nightlyBandForCap(cap, brief.nights, brief.budget.level, brief.travelers, { km, country, children: brief.travelers.children });
  }
  return nightlyBand(country, brief.budget.level, brief.travelers);
}

export function stayScoutIn(s: TripState, route: RouteData, baseId: string): AgentInput<"stay_scout"> | null {
  const w = stayWindow(s.trip.brief, route, baseId);
  if (!w) return null;
  const slotId = staySlotId(baseId);
  return {
    brief: s.trip.brief, taste: s.taste, base: w.base, checkIn: w.checkIn, checkOut: w.checkOut, budgetPerNight: stayBand(s.trip.brief, route),
    constraints: [...(s.meta.slots[slotId]?.constraints ?? [])], excludeNames: rejectedNames(s, slotId),
  };
}

export const curatorIn = (s: TripState, route: RouteData): AgentInput<"experience_curator"> => ({ brief: s.trip.brief, taste: s.taste, route, pack: packFor(s.trip.brief) });
export const discoveryIn = (s: TripState, route: RouteData): AgentInput<"discovery_scout"> => ({ brief: s.trip.brief, taste: s.taste, route });
export const logisticsIn = (s: TripState, route: RouteData): AgentInput<"logistics_officer"> => ({ brief: briefFor(s, "logistics"), route, travel: wayOf(s) });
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

const NAME_NOISE = new Set(["the", "a", "an", "of", "on", "in", "at", "to", "and", "by", "for", "with", "tour", "ride", "visit", "trip", "experience"]);
const nameTokens = (name: string): Set<string> =>
  new Set(name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)).filter((w) => w.length > 1 && !NAME_NOISE.has(w)));

const WEEKDAYS = new Set(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);
/** Words that say what kind of place it is, not which one: two "night markets" or two "sunset points" are not thereby the same. */
const KIND_WORDS = new Set([
  ...WEEKDAYS, "night", "market", "bazaar", "flea", "beach", "museum", "gallery", "old", "new", "town", "city", "center", "centre", "walk", "walking", "foot", "sunset", "sunrise",
  "view", "viewpoint", "point", "park", "garden", "temple", "church", "cathedral", "fort", "castle", "palace", "bridge", "river", "lake", "hill", "island", "village", "square",
  "street", "food", "cooking", "clas", "boat", "cruise", "morning", "afternoon", "evening", "day", "local", "national", "central", "main", "show", "festival",
]);

/**
 * Two names for the same thing ("Lantern boats on the Hoai River" / "Hoai River lantern boat"). They must share a
 * word that is particular to the place: the Friday night market and the Saturday night market are two markets.
 * With `loose`, sharing only the kind of place is enough (the caller then checks they are in the same spot).
 */
export function sameThing(a: string, b: string, ignore: string[] = [], loose = false): boolean {
  // Words every name in a town shares (the town itself) say nothing about whether two things are the same.
  const skip = new Set(ignore.flatMap((n) => [...nameTokens(n)]));
  const x = new Set([...nameTokens(a)].filter((t) => !skip.has(t)));
  const y = new Set([...nameTokens(b)].filter((t) => !skip.has(t)));
  if (x.size === 0 || y.size === 0) return false;
  const dayOf = (set: Set<string>): string | undefined => [...set].find((t) => WEEKDAYS.has(t));
  const dx = dayOf(x), dy = dayOf(y);
  if (dx && dy && dx !== dy) return false;
  let shared = 0;
  let particular = 0;
  for (const t of x) if (y.has(t)) { shared++; if (!KIND_WORDS.has(t)) particular++; }
  const small = Math.min(x.size, y.size);
  const overlap = shared >= 2 ? shared / small >= 0.5 : small === 1 && shared === 1 && x.size === y.size;
  if (!overlap) return false;
  return loose || particular > 0 || (x.size === y.size && shared === x.size);
}

/** True when two names have a word in common once the town's own name is set aside. */
export function sharesWord(a: string, b: string, ignore: string[] = []): boolean {
  const skip = new Set(ignore.flatMap((n) => [...nameTokens(n)]));
  const y = nameTokens(b);
  return [...nameTokens(a)].some((t) => !skip.has(t) && y.has(t));
}

const baseNames = (s: TripState): string[] => s.options.flatMap((o) => (o.data.kind === "route" ? o.data.bases.map((b) => b.name) : []));

/** The pool activity an accepted find duplicates, when the curated pool already holds the same thing. */
export function poolTwin(s: TripState, d: { id: string; title: string; baseId?: string; location?: { lat: number; lng: number } | null }): AgentInput<"composer">["activities"][number] | null {
  const pool = s.meta.activities?.items ?? [];
  const here = (a: { baseId: string }): boolean => !d.baseId || a.baseId === d.baseId;
  // Names that share only the kind of place ("beach sunset walk" / "beach sunset point") are one thing when they are in one spot.
  const at = d.location ?? null;
  const sameSpot = (a: { lat: number; lng: number }): boolean => at !== null && Math.hypot((a.lat - at.lat) * 111, (a.lng - at.lng) * 111 * Math.cos((at.lat * Math.PI) / 180)) <= 0.4;
  return pool.find((a) => a.id === d.id)
    ?? pool.find((a) => here(a) && sameThing(a.name, d.title, baseNames(s)))
    ?? pool.find((a) => here(a) && sameSpot(a) && sameThing(a.name, d.title, baseNames(s), true))
    ?? null;
}

/** Pool activity ids the traveler turned down as a discovery. */
export function declinedActivityIds(s: TripState): string[] {
  const declined = s.meta.discovery.declined ?? [];
  if (declined.length === 0) return [];
  const accepted = new Set(s.meta.discovery.accepted.map((d) => d.id));
  const out: string[] = [];
  for (const d of declined) {
    if (accepted.has(d.id)) continue;
    // The same thing under another name ("Evening cruise past lit bridges" / "Han River night cruise") is told by
    // being in the same spot and sharing a word of its name.
    const at = s.meta.discovery.pool.find((x) => x.id === d.id)?.location ?? null;
    const sameSpot = (a: { lat: number; lng: number }): boolean => at !== null && Math.hypot((a.lat - at.lat) * 111, (a.lng - at.lng) * 111 * Math.cos((at.lat * Math.PI) / 180)) <= 0.5;
    for (const a of s.meta.activities?.items ?? []) if (a.id === d.id || sameThing(a.name, d.title, baseNames(s)) || (sameSpot(a) && sharesWord(a.name, d.title, baseNames(s)))) out.push(a.id);
  }
  return [...new Set(out)];
}

/** Curated pool plus accepted discoveries (as anchors the solver plans around). A find the pool already holds is not added twice. */
export function allActivities(s: TripState): AgentInput<"composer">["activities"] {
  const pool = s.meta.activities?.items ?? [];
  const extra = s.meta.discovery.accepted.filter((d) => !poolTwin(s, d)).map((d) => discoveryActivity(s, d));
  return [...pool, ...extra];
}

function discoveryActivity(s: TripState, d: TripState["meta"]["discovery"]["accepted"][number]): AgentInput<"composer">["activities"][number] {
  const route = s.options.find((o) => o.data.kind === "route" && o.data.bases.some((b) => b.id === d.baseId));
  const base = route && route.data.kind === "route" ? route.data.bases.find((b) => b.id === d.baseId) : undefined;
  return {
    id: d.id, baseId: d.baseId, placeId: null, name: d.title, blurb: d.detail, lat: d.location?.lat ?? base?.lat ?? 0, lng: d.location?.lng ?? base?.lng ?? 0,
    durationMin: d.durationMin, bestTime: d.bestTime, openDays: null, openHours: d.openHours ?? null, price: d.price, needsBooking: false, priority: 1, energy: 0.3,
    indoor: false, photos: d.image ? [d.image] : [], traitTags: d.traitTags, sources: d.sources,
  };
}

export function criticIn(s: TripState, route: RouteData, scope: "days" | "final", days: DayPlan[], assume = false): AgentInput<"critic"> {
  const dining = chosenOption(s, "dining") ?? (assume ? likelyOption(s, "dining") : null);
  const logistics = chosenOption(s, "logistics") ?? likelyOption(s, "logistics");
  // Judged against current picks only: a stale one (say, a copy's flights before its new dates are researched)
  // would draw findings about the original trip.
  const stays = route.bases.map((b) => asStay(currentOption(s, staySlotId(b.id)))).filter((d): d is StayData => d != null);
  const budget = algos.computeBudget({ brief: s.trip.brief, slots: orderedSlots(s), options: s.options.filter((o) => o.status !== "expired").map(optionToProtocol) });
  return {
    brief: s.trip.brief, route, flights: asFlights(currentOption(s, "flights")), stays, days,
    dining: dining && dining.data.kind === "dining" ? dining.data.picks : [],
    logistics: logistics && logistics.data.kind === "logistics" ? logistics.data.items : [],
    budget: { total: budget.total, cap: budget.cap }, scope, way: wayOf(s),
  };
}
