import type { Activity, AgentOutput, DayPlan, Finding, FlightData, Price, RouteData, Source, StayData } from "@trip/protocol";
import { AIRPORTS } from "./airports";
import { algos, inputsHash } from "./algos";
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
  const activities = allActivities(s).map((a) => {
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
    ...({ partySize: brief.travelers.adults + brief.travelers.children, ...dayRhythm(s, route) } as object),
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

/**
 * What a refine asks for by name, read in code: "remove X" drops X, "move X to day 3" pins X to day 3. The Composer is
 * asked for the same hints, but a request that names a stop is never left to whether a model returned them.
 */
export function requestedHints(text: string, days: DayPlan[], activities: { id: string; name: string }[]): SolverHints {
  const hints: SolverHints = { energyBudgetByDay: {}, drop: [], pin: [] };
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
  return out;
}

/** The Composer's hints with what the request names laid over them: a named removal or move always wins. */
export function withRequested(hints: SolverHints | null, asked: SolverHints): SolverHints | null {
  if (asked.drop.length === 0 && asked.pin.length === 0 && Object.keys(asked.energyBudgetByDay).length === 0 && Object.keys(asked.maxStops ?? {}).length === 0) return hints;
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
  return { energyBudgetByDay: { ...a.energyBudgetByDay, ...b.energyBudgetByDay }, drop: [...new Set([...a.drop, ...b.drop])], pin: [...pinned.values()], maxStops: { ...(a.maxStops ?? {}), ...(b.maxStops ?? {}) } };
};

/** Composer result: apply solver hints by re-solving, merge the narrative, store the plan, send it to the Critic. */
/** Suffix of the task that only writes the story for a schedule the solver has already re-packed. */
export const NARRATE = "#story";
const stopsOf = (d: DayPlan | undefined): string => (d ? d.items.filter((i) => i.type !== "meal").map((i) => `${i.activityId ?? i.type}@${i.start}`).join("|") : "");

export function applyComposer(s: TripState, key: string, out: ComposerOut): void {
  const dm = s.meta.days;
  const slot = s.slot("days");
  const R = workingRoute(s);
  const storyOnly = key.endsWith(NARRATE);
  const hash = storyOnly ? key.slice(0, -NARRATE.length) : key;
  if (!dm || !slot || !R || dm.hash !== hash || slot.inputsHash !== hash) return;
  let days: DayPlan[];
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
    const hints = withRequested(out.solverHints ?? heuristicHints(dm.refine.text, idx), requestedHints(dm.refine.text, dm.base, allActivities(s))) ?? heuristicHints(dm.refine.text, idx);
    const others = dm.base.filter((d) => d.index !== idx);
    const elsewhere = new Set(others.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
    const pins = others.flatMap((d) => d.items.filter((i) => i.activityId).map((i) => ({ activityId: i.activityId as string, dayIndex: d.index })));
    const energy = Object.fromEntries(Object.entries(hints.energyBudgetByDay).filter(([k]) => Number(k) === idx));
    const most = Object.fromEntries(Object.entries(hints.maxStops ?? {}).filter(([k]) => Number(k) === idx));
    const solved = solve(s, R.data, { energyBudgetByDay: energy, maxStops: most, drop: hints.drop.filter((id) => !elsewhere.has(id)), pin: [...pins, ...hints.pin.filter((p) => p.dayIndex === idx && !elsewhere.has(p.activityId))] });
    const fresh = solved.days.find((d) => d.index === idx);
    const cleaned = fresh ? { ...fresh, items: fresh.items.filter((i) => !i.activityId || !elsewhere.has(i.activityId)) } : null;
    days = dm.base.map((d) => (d.index === idx && cleaned ? narrate([cleaned], out, idx, names)[0] ?? cleaned : d));
    s.meta.daysHints = mergeHints(s.meta.daysHints, { energyBudgetByDay: energy, maxStops: most, drop: hints.drop.filter((id) => !elsewhere.has(id)), pin: hints.pin.filter((p) => p.dayIndex === idx && !elsewhere.has(p.activityId)) });
  } else {
    let schedule = dm.schedule;
    const written = out.solverHints ?? (dm.refine ? heuristicHints(dm.refine.text, null) : null);
    const asked = dm.refine ? requestedHints(dm.refine.text, dm.schedule, allActivities(s)) : null;
    const hints: SolverHints | null = asked ? withRequested(written, asked) : written;
    if (hints && (Object.keys(hints.energyBudgetByDay).length > 0 || hints.drop.length > 0 || hints.pin.length > 0 || Object.keys(hints.maxStops ?? {}).length > 0)) {
      s.meta.daysHints = mergeHints(s.meta.daysHints, hints);
      const gone = new Set(hints.drop);
      // Checked after the solve: nothing the traveler asked to remove is left on any day.
      schedule = solve(s, R.data).days.map((d) => ({ ...d, items: d.items.filter((i) => !i.activityId || !gone.has(i.activityId)) }));
      // Each thing asked for is checked against the plan that came back; what could not be done is said, with the reason.
      const missed = asked ? unmet(asked, seen, schedule, allActivities(s)) : [];
      if (missed.length > 0) say(s, `I could not do all of that: ${missed.join("; ")}.`);
    }
    days = narrate(schedule, out, null, names);
  }

  const used = new Set(days.flatMap((d) => d.items.map((i) => i.activityId).filter((x): x is string => !!x)));
  const unused = allActivities(s).map((a) => a.id).filter((id) => !used.has(id));
  if (!storyOnly && !dm.storyAsked) {
    // The solver re-packed after the story was written (hints, a refine): days whose stops moved get a fresh story
    // for what they now hold, so a title can never describe a day that no longer exists. One extra, short call.
    const moved = days.filter((d) => stopsOf(d) !== stopsOf(seen.find((x) => x.index === d.index)));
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
