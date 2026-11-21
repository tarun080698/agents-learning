import type { Activity, AgentOutput, DayPlan, Finding, FlightData, Price, RefineOp, RouteData, Source, StayData } from "@trip/protocol";
import { MIN_WAYPOINTS, cleanWaypoints, isGenericStop, localTransport, needsWaypoints } from "@trip/knowledge";
import { AIRPORTS } from "./airports";
import { algos, inputsHash } from "./algos";
import { haversineKm, travelMinutes, WALK_MAX_KM } from "./algos/geo";
import { buildDayPlanCard, fallbackSource } from "./cards";
import { allActivities, composerIn, criticIn, declinedActivityIds, likelyStays, poolTwin } from "./context";
import { clearOptions, decide, emitCard, say } from "./ops";
import { asFlights, daysSignature, likelyOption, workingRoute } from "./slots";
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

/** Facts the solver states about a stop that a rewritten note must not lose. */
const KEPT = ["Ticket price not confirmed.", "Ticket not included: price not confirmed.", "Opening days not confirmed: check before you go.", "Book ahead."];
export function keepFacts(written: string | null | undefined, solved: string | null): string | null {
  if (written == null) return solved;
  const missing = KEPT.filter((f) => (solved ?? "").includes(f) && !written.includes(f));
  return missing.length ? `${written.trim()} ${missing.join(" ")}`.trim() : written;
}

/**
 * Re-prices scheduled activities for the party. The solver copies the listed price as is and, for a stop out of town,
 * adds the ride there and back (already priced for the party): the ticket is scaled, the ride is kept.
 */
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

const LATE_DINNER: Record<string, [lunch: number, dinner: number]> = {
  ES: [13 * 60 + 30, 20 * 60 + 30], PT: [13 * 60, 19 * 60 + 30], IT: [13 * 60, 19 * 60 + 30], GR: [13 * 60, 19 * 60 + 30], FR: [12 * 60 + 30, 19 * 60 + 30],
  AR: [13 * 60, 20 * 60 + 30], TR: [12 * 60 + 30, 19 * 60 + 30], HR: [12 * 60 + 30, 19 * 60 + 30], BR: [12 * 60 + 30, 19 * 60 + 30], MX: [13 * 60, 19 * 60 + 30],
};
const SLOW_MORNINGS = /slow morning|late start|lazy morning|sleep(ing)? in|lie[- ]ins?|not (a |an )?(morning|early)|no early (start|morning)|nothing (too )?early/i;

/**
 * When this traveler's day starts and when this destination eats. Slow mornings (said in the request, or learned
 * twice over from their choices) start at 10:00; a relaxed pace or children start at 09:00. Dinner follows the
 * country's habit, pulled earlier for children.
 */
export function dayRhythm(s: TripState, route: RouteData): { dayStartMin: number; lunchStartMin: number; dinnerStartMin: number } {
  const brief = s.trip.brief;
  const said = `${brief.rawPrompt} ${brief.interests.join(" ")} ${brief.hard.avoid.join(" ")} ${brief.hard.mustDo.join(" ")} ${(s.meta.slots.days?.constraints ?? []).join(" ")}`;
  const lark = s.taste.traits.early_bird;
  const slow = SLOW_MORNINGS.test(said) || (!!lark && lark.mean <= 0.3 && lark.uncertainty <= 0.35);
  const kids = brief.travelers.children > 0;
  const dayStartMin = slow ? 10 * 60 : kids || brief.pace === "relaxed" ? 9 * 60 : 8 * 60;
  const country = AIRPORTS[route.entryAirport.trim().toUpperCase()]?.country ?? "";
  const [lunch, dinner] = LATE_DINNER[country] ?? [12 * 60, 18 * 60 + 30];
  return { dayStartMin, lunchStartMin: lunch, dinnerStartMin: kids ? Math.min(dinner, 18 * 60 + 30 + (dinner > 19 * 60 ? 30 : 0)) : dinner };
}

const firstClause = (t: string): string => (t.trim().replace(/\s+/g, " ").match(/^(.+?)[.;!?](\s|$)/)?.[1] ?? t.trim()).slice(0, 120);

/**
 * Waypoints for the stops that need them (a walk, a neighbourhood, anything over two and a half hours) and came
 * without: the named places of the curated pool within a short walk, which are then not scheduled a second time as
 * stops of their own. A generic "walk" or "explore" that still names nothing is left out of the plan altogether,
 * unless the traveler put it there themselves. Pure.
 */
export function withWaypoints(pool: Activity[], keep: ReadonlySet<string> = new Set()): Activity[] {
  const km = (a: Activity, b: Activity): number => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180));
  const taken = new Set<string>();
  const out: Activity[] = [];
  for (const a of [...pool].sort((x, y) => y.priority - x.priority || x.id.localeCompare(y.id))) {
    if (taken.has(a.id)) continue;
    const own = cleanWaypoints(a.waypoints, a.name);
    if (own.length >= MIN_WAYPOINTS || !needsWaypoints(a)) { out.push(own.length >= MIN_WAYPOINTS ? { ...a, waypoints: own } : a); continue; }
    const near = pool.filter((b) => b.id !== a.id && b.baseId === a.baseId && !taken.has(b.id) && !keep.has(b.id) && !needsWaypoints(b) && b.durationMin <= 60 && !(a.lat === 0 && a.lng === 0) && km(a, b) <= 0.8 && !out.some((o) => o.id === b.id))
      .sort((x, y) => km(a, x) - km(a, y) || x.id.localeCompare(y.id)).slice(0, 3);
    const made = cleanWaypoints(near.map((b) => ({ name: b.name, note: firstClause(b.description ?? b.blurb) })), a.name);
    if (made.length >= MIN_WAYPOINTS) {
      for (const b of near) taken.add(b.id);
      out.push({ ...a, waypoints: made });
    } else if (!isGenericStop(a.name) || keep.has(a.id)) out.push(a);
  }
  const order = new Map(pool.map((a, i) => [a.id, i] as const));
  return out.filter((a) => !taken.has(a.id)).sort((x, y) => (order.get(x.id) ?? 0) - (order.get(y.id) ?? 0));
}

/** Runs the solver with the trip's accumulated hints plus any extra ones. */
export function solve(s: TripState, route: RouteData, extra: Partial<SolverHints> = {}): { days: DayPlan[]; unusedActivityIds: string[] } {
  const brief = s.trip.brief;
  const sticky = s.meta.daysHints;
  // An accepted find that names its hour ("the 2:30 pm show") happens at that hour, not somewhere in its opening window.
  const fixedAt = new Map<string, string>();
  for (const d of s.meta.discovery.accepted) {
    const at = statedStart(`${d.title}. ${d.detail}`);
    if (at) fixedAt.set(poolTwin(s, d)?.id ?? d.id, at);
  }
  const asked = new Set<string>([...s.meta.discovery.accepted.map((d) => poolTwin(s, d)?.id ?? d.id), ...sticky.pin.map((p) => p.activityId), ...(extra.pin ?? []).map((p) => p.activityId)]);
  // What a refine set and the trip keeps: later starts, earlier nights, how far is walked, how long a stop is given.
  const base = dayRhythm(s, route);
  const startAt = extra.dayStartMin ?? sticky.dayStartMin;
  const rhythm = { ...base, ...(startAt != null ? { dayStartMin: Math.max(base.dayStartMin, startAt) } : {}) };
  const quietBy = extra.dayEndMin ?? sticky.dayEndMin ?? null;
  const walkMax = extra.walkMaxKm ?? sticky.walkMaxKm ?? null;
  const durations: Record<string, number> = { ...(sticky.durations ?? {}), ...(extra.durations ?? {}) };
  const activities = withWaypoints(allActivities(s), asked).map((a) => (durations[a.id] ? { ...a, durationMin: durations[a.id] as number } : a)).map((a) => {
    const at = fixedAt.get(a.id);
    if (!at) return a;
    const [h, m] = at.split(":").map(Number) as [number, number];
    const close = Math.min(24 * 60 - 1, h * 60 + m + a.durationMin);
    return { ...a, bestTime: "any" as const, openHours: { open: at, close: `${String(Math.floor(close / 60)).padStart(2, "0")}:${String(close % 60).padStart(2, "0")}` } };
  });
  const known = new Set(activities.map((a) => a.id));
  // An accepted find is an anchor on its suggested day; when the pool already holds the same thing, that entry is the anchor.
  const anchors = s.meta.discovery.accepted.map((d) => ({ activityId: poolTwin(s, d)?.id ?? d.id, dayIndex: d.suggestedDayIndex })).filter((x) => known.has(x.activityId));
  const declined = declinedActivityIds(s).filter((id) => !anchors.some((x) => x.activityId === id));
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
    ...({ maxStopsByDay: numericKeys({ ...(sticky.maxStops ?? {}), ...(extra.maxStops ?? {}) }) } as object),
    drop: [...new Set([...sticky.drop, ...(extra.drop ?? []), ...declined])],
    pin,
    airportTransferMin: measuredTransfers(s, route, flights),
    // Not in the public contract: the party size (per-seat transfer costs) and the rhythm of the day for this
    // traveler and this place (slow mornings, when the destination eats).
    ...({ partySize: brief.travelers.adults + brief.travelers.children, ...rhythm, ...(quietBy != null ? { quietByMin: quietBy } : {}) } as object),
    ...(walkMax != null ? { travelMinutes: (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => travelMinutes(a, b, walkMax) } : {}),
    ...({ rideModeByBase: Object.fromEntries(route.bases.map((b) => [b.id, localTransport(b, AIRPORTS[route.entryAirport.trim().toUpperCase()]?.country ?? null, brief.travelers).rideMode])) } as object),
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

/**
 * The one clock time a find's own words give for it ("the 2:30 pm show", "starts at 19:00"), as "HH:MM"; null when
 * it names none or more than one (a range of opening hours is not a start time).
 */
export function statedStart(text: string): string | null {
  const found = new Set<string>();
  for (const m of text.matchAll(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/gi)) {
    let h = Number(m[1]) % 12;
    if (/^p/i.test(m[3] ?? "")) h += 12;
    found.add(`${String(h).padStart(2, "0")}:${m[2] ?? "00"}`);
  }
  for (const m of text.matchAll(/\b(?:at|from|starts? at|begins? at)\s+([01]?\d|2[0-3]):([0-5]\d)\b/gi)) found.add(`${String(Number(m[1])).padStart(2, "0")}:${m[2]}`);
  return found.size === 1 ? [...found][0] ?? null : null;
}

const LIGHTER = /\b(lighter|light|easier|easy|slower|slow|relaxed|relax|calmer|calm|less|fewer|rest|too (much|many|packed|busy|full)|overpacked|over-packed)\b/i;
const FULLER = /\b(fuller|busier|more|pack in|add more)\b/i;
const REMOVES = /\b(remove|removing|drop|dropping|skip|skipping|cut|cutting|delete|deleting|take out|taking out|leave out|leaving out|get rid of|lose|without)\b/i;
const MOVES = /\b(?:move|moving|shift|shifting|put|push|pushing|swap|swapping)\b.*?\b(?:to|on|onto|into)\s+day\s+(\d+)/i;

/* ------------------------------------------------------------------ */
/* Refine operations beyond remove / move / lighter / fuller            */
/* ------------------------------------------------------------------ */

const START_LATER = /\b(start(s|ing)? (a bit |a little |much )?later|later starts?|no early (mornings?|starts?)|not (so|too|that) early|sleep in|lie[- ]ins?|slow(er)? mornings?|late(r)? mornings?|nothing before (9|10|11|nine|ten|eleven))\b/i;
const EARLIER_NIGHTS = /\b(earl(y|ier) nights?|earlier evenings?|(end|finish|wrap up|done|back)( the days?| each day| at the (hotel|stay))? earlier|not (so|too) late|no late (nights?|evenings?)|shorter evenings?|in bed early)\b/i;
const LESS_WALKING = /\b(less|fewer|not so much|not as much|too much|minimal|cut( down)?( on)?( the)?) walk(ing|s)?\b|\bwalk less\b/i;
const MORE_WALKING = /\bmore walk(ing|s)?\b|\bwalk more\b|\bmore on foot\b/i;
const MORE_FOOD = /\bmore (food|eating|food stops?|food markets?|street food|foodie|culinary)\b|\bfoodier\b|\bmore (to|places to) eat\b/i;
const MORE_TIME = /\b(?:more|longer|extra|additional) time (?:at|in|for|on|to see|to visit)\s+(.+?)(?:\s+on day \d+)?[.!?]?$|\b(?:stay|linger|spend) (?:longer|more time) (?:at|in)\s+(.+?)(?:\s+on day \d+)?[.!?]?$|\blonger (?:at|in)\s+(.+?)(?:\s+on day \d+)?[.!?]?$/i;
const SWAP = /\b(?:swap|replace|switch|exchange|trade)\s+(?:out\s+)?(.+?)\s+(?:for|with)\s+(.+?)(?:\s+on day \d+)?[.!?]?$/i;
const INSTEAD = /^(?:(?:do|see|visit|let'?s do|i'?d rather (?:do|see|visit)|i want)\s+)?(.+?)\s+instead of\s+(.+?)(?:\s+on day \d+)?[.!?]?$/i;
const ADD = /\b(?:add|include|fit in|squeeze in|work in|also (?:do|see|visit))\s+(?!more\b|another\b|some more\b)(.+?)(?:\s+(?:on|to|into|for)\s+day\s+\d+)?[.!?]?$/i;
const FOOD_STOP = /\b(market|food|cooking|culinary|tasting|street[- ]food|brewery|winery|distillery|vineyard|tea|coffee|chocolate|bakery|cheese|noodle|dumpling)\b/i;
const NAME_FILLER = new Set(["the", "a", "an", "of", "on", "in", "at", "to", "and", "by", "for", "with", "my", "our", "some", "that", "this", "visit", "trip", "tour", "day", "please", "one"]);

/** The activity a phrase names: the exact name when the phrase holds it, else the one sharing the most particular words. */
export function findByWords<T extends { id: string; name: string }>(phrase: string, list: T[]): T | null {
  const flat = ` ${words(phrase).join(" ")} `;
  const whole = [...list].sort((a, b) => b.name.length - a.name.length || a.id.localeCompare(b.id)).find((a) => words(a.name).length > 0 && flat.includes(` ${words(a.name).join(" ")} `));
  if (whole) return whole;
  const byId = list.find((a) => a.id === phrase.trim());
  if (byId) return byId;
  const asked = new Set(words(phrase).filter((w) => w.length > 2 && !NAME_FILLER.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)));
  if (asked.size === 0) return null;
  let best: { a: T; score: number } | null = null;
  let tie = false;
  for (const a of list) {
    const own = words(a.name).filter((w) => w.length > 2 && !NAME_FILLER.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));
    const hit = own.filter((w) => asked.has(w));
    const particular = hit.filter((w) => !GENERIC.has(w)).length;
    if (particular === 0) continue;
    const score = particular * 2 + hit.length / Math.max(1, own.length);
    if (best === null || score > best.score + 1e-9) { best = { a, score }; tie = false; }
    else if (Math.abs(score - best.score) <= 1e-9) tie = true;
  }
  return best && !tie ? best.a : null;
}

/** What a refine asks for beyond removing, moving and lightening, read from its words by rules. Pure. */
export function parseOps(text: string, dayIndex: number | null = null): RefineOp[] {
  const out: RefineOp[] = [];
  const push = (op: RefineOp["op"], target: string | null, other: string | null, day: number | null): void => {
    if (!out.some((o) => o.op === op && o.target === target && o.with === other)) out.push({ op, target, with: other, dayIndex: day });
  };
  const tidy = (t: string | undefined): string => (t ?? "").trim().replace(/^(the|a|an)\s+/i, "").replace(/[.!?,]+$/, "").trim();
  for (const raw of text.split(/[;\n]+|(?<=[.!?])\s+|,\s+(?:and|then|also)\s+/)) {
    const clause = raw.trim();
    if (!clause) continue;
    const named = /\bday\s+(\d+)\b/i.exec(clause);
    const day = named ? Number(named[1]) - 1 : dayIndex;
    const swap = SWAP.exec(clause);
    const instead = swap ? null : INSTEAD.exec(clause);
    const longer = MORE_TIME.exec(clause);
    if (swap) push("swap", tidy(swap[1]), tidy(swap[2]), day);
    else if (instead) push("swap", tidy(instead[2]), tidy(instead[1]), day);
    else if (longer) push("more_time", tidy(longer[1] ?? longer[2] ?? longer[3]), null, day);
    else {
      const knob = MORE_FOOD.test(clause) || LESS_WALKING.test(clause) || MORE_WALKING.test(clause);
      if (MORE_FOOD.test(clause)) push("more_food", null, null, day);
      if (LESS_WALKING.test(clause)) push("less_walking", null, null, day);
      else if (MORE_WALKING.test(clause)) push("more_walking", null, null, day);
      const add = knob ? null : ADD.exec(clause);
      if (add && tidy(add[1]).length >= 3) push("add", null, tidy(add[1]), day);
    }
    if (START_LATER.test(clause)) push("start_later", null, null, day);
    if (EARLIER_NIGHTS.test(clause)) push("earlier_nights", null, null, day);
  }
  return out;
}

const emptyHints = (): SolverHints => ({ energyBudgetByDay: {}, drop: [], pin: [] });
const isEmptyHints = (h: SolverHints): boolean =>
  Object.keys(h.energyBudgetByDay).length === 0 && h.drop.length === 0 && h.pin.length === 0 && Object.keys(h.maxStops ?? {}).length === 0 && h.dayStartMin == null && h.dayEndMin == null
  && h.walkMaxKm == null && Object.keys(h.durations ?? {}).length === 0 && (h.said ?? []).length === 0 && (h.find ?? []).length === 0;
const stopCount = (d: DayPlan | undefined): number => (d ? d.items.filter((i) => i.type === "activity" || i.type === "anchor").length : 0);
const lengthOf = (i: { start: string; end: string }): number => clockMin(i.end) - clockMin(i.start);
const clockMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const isFoodStop = (a: { name: string; traitTags?: Activity["traitTags"] }): boolean => FOOD_STOP.test(a.name) || (a.traitTags?.food_adventure ?? 0) >= 0.75;

/** Minutes on foot in a plan: the legs between neighbouring stops that are short enough to walk. */
export function walkingMinutes(days: DayPlan[], walkMaxKm: number = WALK_MAX_KM): number {
  let sum = 0;
  for (const d of days) {
    let prev: { lat: number; lng: number } | null = null;
    for (const it of d.items) {
      if (it.lat == null || it.lng == null) { if (it.type === "transfer") prev = null; continue; }
      const here = { lat: it.lat, lng: it.lng };
      if (prev && it.type !== "arrival") { const km = haversineKm(prev, here); if (km < walkMaxKm) sum += Math.round((km / 5) * 60); }
      prev = here;
    }
  }
  return sum;
}

/**
 * Turns operations into what the solver can be told, against the plan as it stands: a swap drops one stop and pins
 * the other to its day, "more time" lengthens a stop, "more food" pins food stops that were left out, and so on.
 * What cannot be done at all is said (`said`); what is not in the researched pool is listed to be looked up (`find`);
 * and what the result must show is recorded (`expect`) so the plan that comes back can be checked. Pure.
 */
export function opsToHints(ops: RefineOp[], days: DayPlan[], activities: Activity[]): SolverHints {
  const h = emptyHints();
  const said: string[] = [];
  const find: NonNullable<SolverHints["find"]> = [];
  const expect: NonNullable<SolverHints["expect"]> = {};
  const dayOfAct = new Map<string, number>();
  for (const d of days) for (const i of d.items) if (i.activityId) dayOfAct.set(i.activityId, d.index);
  const scheduled = activities.filter((a) => dayOfAct.has(a.id));
  const spare = activities.filter((a) => !dayOfAct.has(a.id));
  const pin = (id: string, day: number): void => { h.pin = [...h.pin.filter((p) => p.activityId !== id), { activityId: id, dayIndex: day }]; };
  // Where something new goes when no day was named: the day in its base with the fewest stops (not the day of landing or leaving when another will do).
  const roomiest = (baseId: string): number | null => {
    const inBase = days.filter((d) => d.baseId === baseId);
    const middle = inBase.filter((d) => d.index > 0 && d.index < days.length - 1);
    const pick = [...(middle.length > 0 ? middle : inBase)].sort((a, b) => stopCount(a) + h.pin.filter((p) => p.dayIndex === a.index).length - (stopCount(b) + h.pin.filter((p) => p.dayIndex === b.index).length) || a.index - b.index)[0];
    return pick ? pick.index : null;
  };
  const validDay = (i: number | null): i is number => i != null && days.some((d) => d.index === i);
  const bring = (name: string, day: number | null): void => {
    const y = findByWords(name, activities);
    if (y && dayOfAct.has(y.id) && !h.drop.includes(y.id)) {
      const on = dayOfAct.get(y.id) as number;
      if (validDay(day) && day !== on) { pin(y.id, day); (expect.added ??= []).push(y.id); }
      else said.push(`${y.name} is already on day ${on + 1}`);
      return;
    }
    if (y) {
      const to = validDay(day) && days.find((d) => d.index === day)?.baseId === y.baseId ? day : roomiest(y.baseId);
      if (to == null) { said.push(`${y.name} is in a place this trip does not stay in`); return; }
      pin(y.id, to);
      (expect.added ??= []).push(y.id);
      return;
    }
    find.push({ name, dayIndex: validDay(day) ? day : null });
  };
  for (const op of ops) {
    if (op.op === "swap") {
      const x = op.target ? findByWords(op.target, scheduled) : null;
      if (!x) { said.push(`${op.target ?? "that"} is not on the plan, so there was nothing to swap out`); if (op.with) bring(op.with, op.dayIndex); continue; }
      h.drop.push(x.id);
      if (op.with) bring(op.with, dayOfAct.get(x.id) ?? op.dayIndex);
    } else if (op.op === "add") {
      if (op.with ?? op.target) bring((op.with ?? op.target) as string, op.dayIndex);
    } else if (op.op === "start_later") h.dayStartMin = 10 * 60;
    else if (op.op === "earlier_nights") h.dayEndMin = 20 * 60 + 30;
    else if (op.op === "less_walking") { h.walkMaxKm = 0.6; expect.walking = "less"; }
    else if (op.op === "more_walking") { h.walkMaxKm = 2; expect.walking = "more"; }
    else if (op.op === "more_food") {
      const fullDays = Math.max(1, days.length - 2);
      const more = spare.filter((a) => isFoodStop(a) && !h.pin.some((p) => p.activityId === a.id)).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id)).slice(0, validDay(op.dayIndex) ? 1 : Math.max(1, Math.ceil(fullDays / 2)));
      expect.food = days.flatMap((d) => d.items).filter((i) => i.activityId && isFoodStop(activities.find((a) => a.id === i.activityId) ?? { name: i.title })).length;
      if (more.length === 0) said.push("there is no food stop left among what I researched that is not already on the plan");
      for (const a of more) {
        const to = validDay(op.dayIndex) && days.find((d) => d.index === op.dayIndex)?.baseId === a.baseId ? op.dayIndex : roomiest(a.baseId);
        if (to != null) pin(a.id, to);
      }
    } else if (op.op === "more_time") {
      const x = op.target ? findByWords(op.target, scheduled) : null;
      const item = x ? days.flatMap((d) => d.items).find((i) => i.activityId === x.id) : undefined;
      if (!x || !item) { said.push(`${op.target ?? "that"} is not on the plan, so I could not give it more time`); continue; }
      const now = lengthOf(item);
      (h.durations ??= {})[x.id] = Math.ceil(Math.max(now * 1.5, now + 30) / 5) * 5;
      (expect.longer ??= {})[x.id] = now;
      pin(x.id, dayOfAct.get(x.id) as number);
    }
  }
  h.pin = h.pin.filter((p) => !h.drop.includes(p.activityId));
  if (said.length > 0) h.said = said;
  if (find.length > 0) h.find = find;
  if (Object.keys(expect).length > 0) h.expect = expect;
  return h;
}

/**
 * What a refine asks for by name, read in code: "remove X" drops X, "move X to day 3" pins X to day 3. The Composer is
 * asked for the same hints, but a request that names a stop is never left to whether a model returned them.
 */
export function requestedHints(text: string, days: DayPlan[], activities: { id: string; name: string }[], dayIndex: number | null = null): SolverHints {
  const ops = parseOps(text, dayIndex);
  const hints: SolverHints = opsToHints(ops, days, activities as Activity[]);
  const flat = (t: string): string => ` ${words(t).join(" ")} `;
  const byLength = [...activities].sort((a, b) => b.name.length - a.name.length || a.id.localeCompare(b.id));
  const named = (clause: string): string[] => {
    let rest = flat(clause);
    const ids: string[] = [];
    for (const a of byLength) {
      const name = flat(a.name).replace(/^ the /, " ");
      if (name.trim().length < 4 || !rest.includes(name)) continue;
      ids.push(a.id);
      rest = rest.replace(name, " ");
    }
    return ids;
  };
  for (const clause of text.split(/[;\n]+|(?<=[.!?])\s+/)) {
    // A clause that is one of the operations above is not also read as "lighter", "fuller" or a move.
    if (parseOps(clause).length > 0) continue;
    const move = MOVES.exec(clause);
    if (move) {
      const day = Number(move[1]) - 1;
      if (days.some((d) => d.index === day)) for (const id of named(clause)) if (!hints.pin.some((p) => p.activityId === id)) hints.pin.push({ activityId: id, dayIndex: day });
    } else if (REMOVES.test(clause)) {
      for (const id of named(clause)) if (!hints.drop.includes(id)) hints.drop.push(id);
    }
    // "Make day 1 lighter", "day 3 is too packed": that day's share of a full day goes down (or up, when asked).
    const day = /\bday\s+(\d+)\b/i.exec(clause);
    const index = day ? Number(day[1]) - 1 : -1;
    if (!move && days.some((d) => d.index === index)) {
      if (LIGHTER.test(clause)) {
        hints.energyBudgetByDay[String(index)] = 0.35;
        // Measurably lighter: at least one stop fewer than the day has now.
        const now = days.find((d) => d.index === index)?.items.filter((i) => i.type === "activity" || i.type === "anchor").length ?? 0;
        (hints.maxStops ??= {})[String(index)] = Math.max(1, now - 1);
      }
      else if (FULLER.test(clause)) hints.energyBudgetByDay[String(index)] = 0.9;
    }
  }
  hints.pin = hints.pin.filter((p) => !hints.drop.includes(p.activityId));
  return hints;
}

/**
 * What was asked of the days and does not hold in the plan that came back, each with its reason: a stop that was to
 * move is not on that day, a day that was to be lighter has as many stops as before. (A removal always holds: it is
 * enforced when the plan is built.) Pure.
 */
export function unmet(asked: SolverHints, before: DayPlan[], after: DayPlan[], activities: { id: string; name: string }[]): string[] {
  const out: string[] = [];
  const nameOf = (id: string): string => activities.find((a) => a.id === id)?.name ?? id;
  const stops = (d: DayPlan | undefined): number => (d ? d.items.filter((i) => i.type === "activity" || i.type === "anchor").length : 0);
  for (const p of asked.pin) {
    const on = after.find((d) => d.items.some((i) => i.activityId === p.activityId));
    if (!on) out.push(`${nameOf(p.activityId)} does not fit on day ${p.dayIndex + 1} (its opening hours or the day's fixed times leave no room), so it is off the plan for now`);
    else if (on.index !== p.dayIndex) out.push(`${nameOf(p.activityId)} could not go on day ${p.dayIndex + 1} (closed that day, or no room around what is fixed), so it is on day ${on.index + 1}`);
  }
  for (const id of asked.drop) if (after.some((d) => d.items.some((i) => i.activityId === id))) out.push(`${nameOf(id)} is still on the plan`);
  for (const [day, most] of Object.entries(asked.maxStops ?? {})) {
    const was = stops(before.find((d) => d.index === Number(day)));
    const now = stops(after.find((d) => d.index === Number(day)));
    if (was >= 2 && now > most) out.push(`day ${Number(day) + 1} still has ${now} stops, because the ones left are things you added or pinned yourself`);
  }
  const visits = (d: DayPlan): DayPlan["items"] => d.items.filter((i) => i.type === "activity" || i.type === "anchor");
  if (asked.dayStartMin != null) {
    for (const d of after) {
      if (d.items.some((i) => i.type === "arrival" || i.type === "departure")) continue;
      const first = visits(d)[0];
      if (first && clockMin(first.start) < asked.dayStartMin - 1) out.push(`day ${d.index + 1} still starts at ${first.start} with ${first.title} (it only happens at that hour, or you put it there yourself)`);
    }
  }
  if (asked.dayEndMin != null) {
    for (const d of after) for (const i of visits(d)) if (clockMin(i.end) > asked.dayEndMin + 1) out.push(`${i.title} on day ${d.index + 1} still runs to ${i.end} (it is an evening thing, or you added it yourself)`);
  }
  const e = asked.expect ?? {};
  if (e.walking === "less" && walkingMinutes(after, asked.walkMaxKm ?? WALK_MAX_KM) >= walkingMinutes(before)) out.push("there was no walking left to cut: what remains is a few minutes between stops that are next to each other");
  if (e.walking === "more" && walkingMinutes(after, asked.walkMaxKm ?? WALK_MAX_KM) <= walkingMinutes(before)) out.push("the stops are too far apart to walk between, so the walking is as it was");
  if (e.food != null) {
    const food = after.flatMap((d) => d.items).filter((i) => i.activityId && isFoodStop((activities as Activity[]).find((a) => a.id === i.activityId) ?? { name: i.title })).length;
    if (food <= e.food && !(asked.said ?? []).some((x) => x.includes("no food stop left"))) out.push("no extra food stop could be fitted around what is already fixed");
  }
  for (const [id, was] of Object.entries(e.longer ?? {})) {
    const now = after.flatMap((d) => d.items).find((i) => i.activityId === id);
    if (!now) out.push(`${nameOf(id)} no longer fits at the longer length, so it is off the plan for now`);
    else if (lengthOf(now) <= was) out.push(`${nameOf(id)} could not be given more time (its opening hours or what is fixed around it leave no room)`);
  }
  // Whatever the change pushed off the plan without being asked to go is named, never dropped quietly.
  const nowOn = new Set(after.flatMap((d) => d.items.map((i) => i.activityId)).filter((x): x is string => !!x));
  const gone = [...new Set(before.flatMap((d) => d.items.map((i) => i.activityId)).filter((x): x is string => !!x))].filter((id) => !nowOn.has(id) && !asked.drop.includes(id) && !out.some((line) => line.startsWith(nameOf(id))));
  if (gone.length > 0 && (asked.dayStartMin != null || asked.dayEndMin != null || asked.walkMaxKm != null || Object.keys(asked.durations ?? {}).length > 0 || asked.pin.length > 0)) out.push(`${gone.map(nameOf).join(" and ")} no longer ${gone.length === 1 ? "fits" : "fit"} with that change and ${gone.length === 1 ? "is" : "are"} off the plan`);
  return [...(asked.said ?? []), ...out.filter((line) => !(asked.said ?? []).includes(line))];
}

/** The Composer's hints with what the request names laid over them: a named removal or move always wins. */
export function withRequested(hints: SolverHints | null, asked: SolverHints): SolverHints | null {
  if (isEmptyHints(asked)) return hints;
  const base = hints ?? { energyBudgetByDay: {}, drop: [], pin: [] };
  const moved = new Set(asked.pin.map((p) => p.activityId));
  return {
    // The Composer's own figure for a day stands when it goes the way the request asked (it read the whole request);
    // one that goes the other way, or is missing, gives way to the plain reading.
    // When the request names the days it means, only those days change load: a figure the Composer returned for some
    // other day (a live run lightened day 2 when asked about day 1) is not the traveler's and is dropped.
    energyBudgetByDay: { ...(Object.keys(asked.energyBudgetByDay).length > 0 ? {} : base.energyBudgetByDay), ...Object.fromEntries(Object.entries(asked.energyBudgetByDay).map(([day, want]) => {
      const given = base.energyBudgetByDay[day];
      return [day, typeof given !== "number" ? want : want < 0.5 ? Math.min(given, 0.5) : Math.max(given, 0.75)];
    })) },
    drop: [...new Set([...base.drop.filter((id) => !moved.has(id)), ...asked.drop])],
    pin: [...base.pin.filter((p) => !asked.drop.includes(p.activityId) && !moved.has(p.activityId)), ...asked.pin],
    maxStops: { ...(base.maxStops ?? {}), ...(asked.maxStops ?? {}) },
    ...(asked.dayStartMin != null ? { dayStartMin: asked.dayStartMin } : {}), ...(asked.dayEndMin != null ? { dayEndMin: asked.dayEndMin } : {}), ...(asked.walkMaxKm != null ? { walkMaxKm: asked.walkMaxKm } : {}),
    ...(asked.durations ? { durations: asked.durations } : {}), ...(asked.said ? { said: asked.said } : {}), ...(asked.expect ? { expect: asked.expect } : {}), ...(asked.find ? { find: asked.find } : {}),
  };
}

const partOfDay = (start: string): string => (start < "12:00" ? "Morning" : start < "17:00" ? "Afternoon" : "Evening");

/** A plain, always-true line for a day, built from its items: used when the written summary no longer matches them. */
export function describeDay(d: DayPlan): string {
  const stops = d.items.filter((i) => i.type === "activity" || i.type === "anchor");
  const arrival = d.items.find((i) => i.type === "arrival");
  const departure = d.items.find((i) => i.type === "departure");
  const parts: string[] = [];
  if (arrival) parts.push(`You land at ${arrival.start}`);
  for (const part of ["Morning", "Afternoon", "Evening"]) {
    const names = stops.filter((i) => partOfDay(i.start) === part).map((i) => i.title);
    if (names.length > 0) parts.push(`${part}: ${names.join(", then ")}`);
  }
  if (departure) parts.push(`Leave for the airport at ${departure.start}`);
  if (parts.length === 0) return "A free day with nothing fixed.";
  return `${parts.join(". ")}.`;
}

/** A plain title that is always true: the day's first stops by name, or what kind of day it is. */
export function titleDay(d: DayPlan): string {
  const stops = d.items.filter((i) => i.type === "activity" || i.type === "anchor").map((i) => i.title);
  const short = (t: string): string => (t.length > 34 ? `${t.slice(0, 33).trimEnd()}…` : t);
  if (stops.length >= 2) return `${short(stops[0] ?? "")} and ${short(stops[1] ?? "")}`;
  if (stops.length === 1) return short(stops[0] ?? "");
  if (d.items.some((i) => i.type === "departure")) return "Heading home";
  if (d.items.some((i) => i.type === "arrival")) return "Arrival day";
  const move = d.items.find((i) => i.type === "transfer");
  if (move) return move.title.replace(/^Transfer to /, "On to ");
  return "A free day";
}

/**
 * True when a written summary still describes the day: every clock time it mentions belongs to one of the day's
 * items, and it names no activity that is not on that day. The solver may re-pack after the text was written.
 */
export function summaryHolds(summary: string, d: DayPlan, allNames: string[]): boolean {
  const clock = new Set(d.items.flatMap((i) => [i.start, i.end]).map((t) => t.replace(/^0/, "")));
  for (const m of summary.matchAll(/\b(\d{1,2}):(\d{2})\b/g)) {
    if (!clock.has(`${Number(m[1])}:${m[2]}`)) return false;
  }
  const here = new Set(d.items.map((i) => i.title.toLowerCase()));
  const text = ` ${words(summary).join(" ")} `;
  const present = new Set(d.items.flatMap((i) => words(i.title)));
  for (const name of allNames) {
    const n = name.toLowerCase();
    if (here.has(n)) continue;
    if (n.length >= 6 && summary.toLowerCase().includes(n)) return false;
    // Two consecutive words of a stop that is not on this day ("My Son", "Tra Que", "Marble Mountains") give it away,
    // unless the same pair also belongs to something that is here (the town's own name, a shared landmark).
    const w = words(name);
    for (let i = 0; i + 1 < w.length; i++) {
      const a = w[i] ?? "", b = w[i + 1] ?? "";
      // "Old town" or "night market" could be anywhere; "Picasso museum" is a particular place.
      if ((GENERIC.has(a) && GENERIC.has(b)) || (present.has(a) && present.has(b))) continue;
      if (text.includes(` ${a} ${b} `)) return false;
    }
  }
  return true;
}

const words = (t: string): string[] => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
const GENERIC = new Set(["the", "a", "an", "of", "on", "in", "at", "to", "and", "by", "for", "with", "old", "town", "city", "night", "market", "museum", "beach", "walk", "tour", "afternoon", "morning", "evening", "day", "trip", "visit", "class", "village", "river", "foot"]);

function narrate(days: DayPlan[], out: ComposerOut, only: number | null, allNames: string[] = []): DayPlan[] {
  return days.map((d) => {
    // "Day 3" is only the placeholder a re-packed day carries until its story is rewritten: never show it as a title.
    const fallbackTitle = d.title?.trim() && !/^Day \d+$/.test(d.title.trim()) ? d.title : titleDay(d);
    if (only != null && d.index !== only) return { ...d, title: fallbackTitle };
    const n = out.days.find((x) => x.index === d.index);
    if (!n) return { ...d, title: fallbackTitle };
    const written = n.summary.trim();
    // Text that names a time or a stop this day does not have is replaced by a plain line that is always true.
    const holds = written !== "" && summaryHolds(written, d, allNames) && summaryHolds(n.title, d, allNames);
    return {
      ...d,
      title: holds ? n.title.trim() || fallbackTitle : fallbackTitle,
      summary: holds ? written : describeDay(d),
      items: d.items.map((it) => ({ ...it, note: keepFacts(n.itemNotes[it.id], it.note) })),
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
  // Kept for the trip: when the days start and end, how far is walked, how long a stop is given. A stop pinned back in is no longer dropped.
  const start = b.dayStartMin ?? a.dayStartMin, end = b.dayEndMin ?? a.dayEndMin, walk = b.walkMaxKm ?? a.walkMaxKm;
  const durations = { ...(a.durations ?? {}), ...(b.durations ?? {}) };
  return {
    energyBudgetByDay: { ...a.energyBudgetByDay, ...b.energyBudgetByDay }, drop: [...new Set([...a.drop, ...b.drop])].filter((id) => !b.pin.some((p) => p.activityId === id)), pin: [...pinned.values()].filter((p) => !b.drop.includes(p.activityId)),
    maxStops: { ...(a.maxStops ?? {}), ...(b.maxStops ?? {}) },
    ...(start != null ? { dayStartMin: start } : {}), ...(end != null ? { dayEndMin: end } : {}), ...(walk != null ? { walkMaxKm: walk } : {}), ...(Object.keys(durations).length > 0 ? { durations } : {}),
  };
};
const hasHints = (h: SolverHints | null | undefined): h is SolverHints =>
  !!h && (Object.keys(h.energyBudgetByDay).length > 0 || h.drop.length > 0 || h.pin.length > 0 || Object.keys(h.maxStops ?? {}).length > 0 || h.dayStartMin != null || h.dayEndMin != null || h.walkMaxKm != null || Object.keys(h.durations ?? {}).length > 0);

/** What the Composer read from a request the rules could not: its operations, resolved against the plan. */
function modelOps(out: ComposerOut, days: DayPlan[], activities: Activity[]): SolverHints | null {
  const ops = (out.ops ?? []).filter((o) => o.dayIndex == null || days.some((d) => d.index === o.dayIndex));
  if (ops.length === 0) return null;
  const hints = opsToHints(ops, days, activities);
  // Without a look-up at this point, something not in the researched pool is said plainly rather than promised.
  if (hints.find && hints.find.length > 0) hints.said = [...(hints.said ?? []), ...hints.find.map((f) => `${f.name} is not among what I researched for this trip; say "add ${f.name}" and I will look it up`)];
  return hints;
}

/** Composer result: apply solver hints by re-solving, merge the narrative, store the plan, send it to the Critic. */
/** Suffix of the task that only writes the story for a schedule the solver has already re-packed. */
export const NARRATE = "#story";
const stopsOf = (d: DayPlan | undefined): string => (d ? d.items.filter((i) => i.type !== "meal").map((i) => `${i.activityId ?? i.type}@${i.start}`).join("|") : "");

/** The pool as a refine reads it: something looked up for this request answers to the words the traveler used for it. */
function namedPool(s: TripState): Activity[] {
  const found = s.meta.days?.found;
  return allActivities(s).map((a) => (found && a.id === found.id ? { ...a, name: found.name } : a));
}

/**
 * The look-up a refine was waiting for is back (`activities` holds what is new, possibly nothing): what was found
 * joins the pool, what was not is said plainly, and the refine carries on with the Composer.
 */
export function applyFound(s: TripState, activities: Activity[]): void {
  const dm = s.meta.days;
  const slot = s.slot("days");
  const R = workingRoute(s);
  const f = dm?.finding;
  if (!dm || !slot || !R || !f) return;
  dm.finding = null;
  const pool = s.meta.activities;
  const have = new Set((pool?.items ?? []).map((a) => a.id));
  const fresh = activities.filter((a) => !have.has(a.id) && a.baseId === f.baseId);
  const first = fresh[0];
  const baseName = R.data.bases.find((b) => b.id === f.baseId)?.name ?? "this trip";
  if (pool && first) {
    pool.items = [...pool.items, { ...first, priority: Math.max(first.priority, 0.9) }];
    dm.found = { id: first.id, name: f.name };
    s.event("activities.found", { name: f.name, activityId: first.id, as: first.name });
  } else {
    say(s, `I looked for ${f.name} in ${baseName} and could not find it as a place to visit, so it is not on the plan. Everything else you asked for is being done.`);
    s.event("activities.not_found", { name: f.name, baseId: f.baseId });
  }
  ensureTask(s, { agent: "composer", slotId: "days", hash: dm.hash, input: composerIn(s, R.data, dm.base ?? dm.schedule, dm.refine), speculative: slot.speculative });
}

export function applyComposer(s: TripState, key: string, out: ComposerOut): void {
  const dm = s.meta.days;
  const slot = s.slot("days");
  const R = workingRoute(s);
  const storyOnly = key.endsWith(NARRATE);
  const hash = storyOnly ? key.slice(0, -NARRATE.length) : key;
  if (!dm || !slot || !R || dm.hash !== hash || slot.inputsHash !== hash) return;
  let days: DayPlan[];
  let retimed = false;
  const names = allActivities(s).map((x) => x.name);
  const seen = dm.schedule;
  if (storyOnly) {
    // Second pass: the schedule is final; only titles, summaries and notes are taken, never new hints, and only for
    // the days that moved. Every other day keeps the words the traveler has already read.
    const moved = new Set(dm.storyDays ?? []);
    days = dm.schedule.map((d) => (moved.has(d.index) ? narrate([d], out, d.index, names)[0] ?? d : d));
  } else if (dm.refine && dm.refine.dayIndex != null && dm.base) {
    // One-day refine: every other day is pinned and copied over untouched.
    const idx = dm.refine.dayIndex;
    const read = requestedHints(dm.refine.text, dm.base, namedPool(s), idx);
    const asked1 = isEmptyHints(read) ? modelOps(out, dm.base, allActivities(s)) ?? read : read;
    const hints = withRequested(out.solverHints ?? heuristicHints(dm.refine.text, idx), asked1) ?? heuristicHints(dm.refine.text, idx);
    const others = dm.base.filter((d) => d.index !== idx);
    const elsewhere = new Set(others.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
    const pins = others.flatMap((d) => d.items.filter((i) => i.activityId).map((i) => ({ activityId: i.activityId as string, dayIndex: d.index })));
    const energy = Object.fromEntries(Object.entries(hints.energyBudgetByDay).filter(([k]) => Number(k) === idx));
    const most = Object.fromEntries(Object.entries(hints.maxStops ?? {}).filter(([k]) => Number(k) === idx));
    const knobs = { ...(hints.dayStartMin != null ? { dayStartMin: hints.dayStartMin } : {}), ...(hints.dayEndMin != null ? { dayEndMin: hints.dayEndMin } : {}), ...(hints.walkMaxKm != null ? { walkMaxKm: hints.walkMaxKm } : {}), ...(hints.durations ? { durations: hints.durations } : {}) };
    const solved = solve(s, R.data, { ...knobs, energyBudgetByDay: energy, maxStops: most, drop: hints.drop.filter((id) => !elsewhere.has(id)), pin: [...pins, ...hints.pin.filter((p) => p.dayIndex === idx && !elsewhere.has(p.activityId))] });
    const fresh = solved.days.find((d) => d.index === idx);
    const cleaned = fresh ? { ...fresh, items: fresh.items.filter((i) => !i.activityId || !elsewhere.has(i.activityId)) } : null;
    days = dm.base.map((d) => (d.index === idx && cleaned ? narrate([cleaned], out, idx, names)[0] ?? cleaned : d));
    s.meta.daysHints = mergeHints(s.meta.daysHints, { ...knobs, energyBudgetByDay: energy, maxStops: most, drop: hints.drop.filter((id) => !elsewhere.has(id)), pin: hints.pin.filter((p) => p.dayIndex === idx && !elsewhere.has(p.activityId)) });
    // Each thing asked for is checked against the day that came back; what could not be done is said, with the reason.
    const missed1 = unmet({ ...hints, pin: hints.pin.filter((p) => p.dayIndex === idx), energyBudgetByDay: {}, maxStops: most }, dm.base, days, allActivities(s));
    if (missed1.length > 0) say(s, `I could not do all of that: ${missed1.join("; ")}.`);
  } else {
    let schedule = dm.schedule;
    const written = out.solverHints ?? (dm.refine ? heuristicHints(dm.refine.text, null) : null);
    const read = dm.refine ? requestedHints(dm.refine.text, dm.schedule, namedPool(s)) : null;
    const asked = read && isEmptyHints(read) ? modelOps(out, dm.schedule, allActivities(s)) ?? read : read;
    const hints: SolverHints | null = asked ? withRequested(written, asked) : written;
    if (asked && !hasHints(hints) && (asked.said ?? []).length > 0) say(s, `I could not do all of that: ${(asked.said ?? []).join("; ")}.`);
    if (hasHints(hints)) {
      s.meta.daysHints = mergeHints(s.meta.daysHints, hints);
      const gone = new Set(hints.drop);
      // Checked after the solve: nothing the traveler asked to remove is left on any day.
      schedule = solve(s, R.data).days.map((d) => ({ ...d, items: d.items.filter((i) => !i.activityId || !gone.has(i.activityId)) }));
      // Each thing asked for is checked against the plan that came back; what could not be done is said, with the reason.
      const missed = asked ? unmet(asked, seen, schedule, allActivities(s)) : [];
      if (missed.length > 0) say(s, `I could not do all of that: ${missed.join("; ")}.`);
      dm.measured = true;
    } else if (!dm.measured && Object.keys(s.meta.travel ?? {}).length > 0) {
      // Road minutes for these days were measured while the story was being written: the same stops on the same days
      // are timed again with them. Only the clock moves, so the story stands wherever it names no time that changed.
      dm.measured = true;
      const pins = schedule.flatMap((d) => d.items.filter((i) => i.activityId).map((i) => ({ activityId: i.activityId as string, dayIndex: d.index })));
      const again = solve(s, R.data, { pin: pins }).days;
      const idsOf = (d: DayPlan | undefined): string => (d ? d.items.map((i) => i.activityId).filter(Boolean).sort().join("|") : "");
      if (again.length === schedule.length && again.every((d) => idsOf(d) === idsOf(schedule.find((x) => x.index === d.index)))) { schedule = again; retimed = true; }
    }
    days = narrate(schedule, out, null, names);
  }

  const used = new Set(days.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
  const unused = allActivities(s).map((a) => a.id).filter((id) => !used.has(id));
  if (!storyOnly && !dm.storyAsked) {
    // The solver re-packed after the story was written (hints, a refine): days whose stops moved get a fresh story
    // for what they now hold, so a title can never describe a day that no longer exists. One extra, short call.
    const order = (d: DayPlan | undefined): string => (d ? d.items.filter((i) => i.type !== "meal").map((i) => i.activityId ?? i.type).join("|") : "");
    const moved = days.filter((d) => (retimed ? order(d) !== order(seen.find((x) => x.index === d.index)) : stopsOf(d) !== stopsOf(seen.find((x) => x.index === d.index))));
    if (moved.length > 0) {
      const plain = days.map((d) => (moved.includes(d) ? { ...d, title: `Day ${d.index + 1}`, summary: describeDay(d) } : d));
      const again = ensureTask(s, { agent: "composer", slotId: "days", hash: `${hash}${NARRATE}`, input: composerIn(s, R.data, plain, null), speculative: slot.speculative });
      if (again === "created" || again === "revived" || again === "active") {
        dm.schedule = plain;
        dm.unused = unused;
        dm.storyAsked = true;
        dm.storyDays = moved.map((d) => d.index);
        return;
      }
      days = plain;
    }
  }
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
      const before = s.option(prior.optionId);
      const was = before && before.data.kind === "days" ? before.data.days : null;
      const changed = was ? opt.data.days.filter((d) => { const o = was.find((x) => x.index === d.index); return !o || daysSignature([o]) !== daysSignature([d]); }).map((d) => d.index + 1) : [];
      if (was && (changed.length > 0 || was.length !== opt.data.days.length)) {
        // The plan the traveler agreed to no longer holds as it was: it is never swapped silently. Show what moved.
        s.slotMeta("days").prior = null;
        slot.decision = null;
        slot.status = "options_ready";
        dm.refine = null;
        dm.base = null;
        s.event("slot.reopened", { slotId: "days", reason: "changed_upstream", days: changed });
        const which = changed.length === 0 ? "The day plan" : changed.length <= 3 ? `Day ${changed.join(" and day ")}` : `${changed.length} days`;
        buildDayPlanCard(s, opt, findings, { pre: `${which} changed with what you just updated. Have a look before it goes back into the plan.` }, "candidate", { days: changed, reason: "changed_upstream" });
        return;
      }
      // Quiet re-check after an upstream change that left the days as they were: refresh in place.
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
  tellUnplacedFinds(s, opt.data.days, dm.hash);
}

/**
 * Something the traveler added that could not be fitted (its hour is taken by a flight, or it does not run on any
 * day of the stay) is said plainly, once per plan, instead of quietly not being there.
 */
function tellUnplacedFinds(s: TripState, days: DayPlan[], hash: string): void {
  const placed = new Set(days.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
  for (const d of s.meta.discovery.accepted) {
    const id = poolTwin(s, d)?.id ?? d.id;
    if (placed.has(id) || placed.has(d.id)) continue;
    const key = `unplaced:${d.id}:${hash}`;
    if (s.meta.notices.includes(key)) continue;
    s.meta.notices.push(key);
    emitCard(
      s,
      { type: "notice", severity: "warning", title: `Not on the plan: ${d.title}`, detail: `You added this to day ${d.suggestedDayIndex + 1}, but it does not fit there or on any other day in the same place, around your flights, opening hours and the rest of the day. Tell me which day to make room on and I will rework that day around it.`, choices: [], sources: d.sources.slice(0, 1) },
      { slotId: "days", meta: { key }, score: { urgency: 0.7 } },
    );
    s.event("discovery.unplaced", { discoveryId: d.id, title: d.title });
  }
}
