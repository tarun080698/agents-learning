import { flightCheckContext, modesFor } from "./flights";
import type { Base, Brief, DaysData, FlightData, RouteData, SlotKind, StayData } from "@trip/protocol";
import { sameMetro } from "@trip/knowledge";
import { inputsHash } from "./algos";
import { addDays, monthFromHint, todayIso } from "./dates";
import { cancelTasks, isDecided, isExternal, isLocked, isSettled, removeSlot, resetSlot, retireCard, retireSlotCards } from "./ops";
import type { OptionRec, SlotRec, TripState } from "./state";

export const STAY = "stay:";
export const GETTING_THERE = "Getting there";
/** True when this trip can sensibly be made some other way than flying (a train, a coach, the car, a ferry). */
export function groundInPlay(brief: Brief, route: RouteData, said: string[] = []): boolean {
  return modesFor(flightCheckContext(brief, route, said)).some((m) => m !== "flight");
}
/** What the traveler said, in any refine, about how they travel ("no flight legs", "by train"): read with the brief. */
export const wishTexts = (s: TripState): string[] => [...(s.meta.slots.flights?.constraints ?? []), ...(s.meta.travelSaid ?? [])];
export const kindOf = (slotId: string): SlotKind => (slotId.startsWith(STAY) ? "stay" : (slotId as SlotKind));
export const staySlotId = (baseId: string): string => `${STAY}${baseId}`;

/* ------------------------------------------------------------------ */
/* Lookups                                                              */
/* ------------------------------------------------------------------ */

/** The route everything downstream is researched for: the decided one, else the recommended (speculative) one. */
export function workingRoute(s: TripState): (OptionRec & { data: RouteData }) | null {
  const slot = s.slot("route");
  if (!slot) return null;
  const decided = s.option(slot.decision?.optionId);
  if (decided && decided.data.kind === "route" && (isDecided(slot) || slot.status === "stale")) return decided as OptionRec & { data: RouteData };
  const best = s.optionsOf("route").find((o) => o.status === "proposed" && o.role === "best_fit" && o.data.kind === "route");
  return (best as (OptionRec & { data: RouteData }) | undefined) ?? null;
}

export const routeDecided = (s: TripState): boolean => isDecided(s.slot("route"));

/** The option a slot will most likely end up with: the decision, else the current best fit. */
export function likelyOption(s: TripState, slotId: string): OptionRec | null {
  const slot = s.slot(slotId);
  if (!slot) return null;
  const decided = s.option(slot.decision?.optionId);
  if (decided && (isDecided(slot) || slot.status === "stale")) return decided;
  const proposed = s.optionsOf(slotId).filter((o) => o.status === "proposed");
  return proposed.find((o) => o.role === "best_fit") ?? proposed[0] ?? null;
}

/**
 * The pick to judge a plan by: the decision while it holds, else the recommendation on offer. Unlike
 * `likelyOption`, a stale decision does not count: its inputs changed (a copy with new dates still holds the
 * original's flights until they are re-researched), so findings about it would be about a trip nobody is taking.
 */
export function currentOption(s: TripState, slotId: string): OptionRec | null {
  const slot = s.slot(slotId);
  if (!slot) return null;
  if (slot.status === "stale") {
    const proposed = s.optionsOf(slotId).filter((o) => o.status === "proposed");
    return proposed.find((o) => o.role === "best_fit") ?? proposed[0] ?? null;
  }
  return likelyOption(s, slotId);
}

/**
 * The day plan dining is researched against: the decided plan, or (speculatively) the one on offer.
 * Null while the plan itself is still being composed.
 */
export function daysBasis(s: TripState): OptionRec | null {
  const days = s.slot("days");
  if (!days) return null;
  if (isDecided(days) || days.status === "stale") return s.option(days.decision?.optionId) ?? null;
  if (days.status !== "options_ready") return null;
  return s.optionsOf("days").filter((o) => o.status === "proposed").pop() ?? null;
}

export function chosenOption(s: TripState, slotId: string): OptionRec | null {
  const slot = s.slot(slotId);
  if (!slot || !(isDecided(slot) || slot.status === "stale")) return null;
  return s.option(slot.decision?.optionId) ?? null;
}

export function stayWindow(brief: Brief, route: RouteData, baseId: string): { checkIn: string; checkOut: string; base: Base } | null {
  if (!brief.dates.start) return null;
  let offset = 0;
  for (const b of route.bases) {
    if (b.id === baseId) return { checkIn: addDays(brief.dates.start, offset), checkOut: addDays(brief.dates.start, offset + b.nights), base: b };
    offset += b.nights;
  }
  return null;
}

/** Route identity for downstream inputs: content, not the option row, so re-proposed identical shapes keep research valid. */
export const routeKey = (r: RouteData): string => inputsHash({ bases: r.bases.map((b) => ({ id: b.id, nights: b.nights })), entry: r.entryAirport, exit: r.exitAirport });

export const rejectedNames = (s: TripState, slotId: string): string[] =>
  s.options.filter((o) => o.slotId === slotId && o.status === "rejected").map((o) => ("name" in o.data ? String(o.data.name) : o.title)).sort();

export const curatorKey = (s: TripState, route: RouteData, brief: Brief = s.trip.brief): string =>
  inputsHash({ route: routeKey(route), interests: brief.interests, pace: brief.pace, mustDo: brief.hard.mustDo, avoid: brief.hard.avoid, accessibility: brief.hard.accessibility, travelers: brief.travelers });

export const discoveryKey = (s: TripState, route: RouteData, brief: Brief = s.trip.brief): string =>
  inputsHash({ route: routeKey(route), start: brief.dates.start, end: brief.dates.end });

const SLOT_ORDER: Record<string, number> = { brief: 0, route: 1, flights: 2, stay: 3, days: 4, dining: 5, logistics: 6, review: 7 };

/** Slots in journey order (stays in route order), with their current labels. */
export function orderedSlots(s: TripState): SlotRec[] {
  const bases = workingRoute(s)?.data.bases.map((b) => staySlotId(b.id)) ?? [];
  const key = (x: SlotRec): number => (SLOT_ORDER[x.kind] ?? 9) * 100 + Math.max(0, bases.indexOf(x.slotId));
  return s.slots.map((x) => ({ ...x, label: s.slotMeta(x.slotId).label })).sort((a, b) => key(a) - key(b));
}

/* ------------------------------------------------------------------ */
/* Inputs hashes                                                        */
/* ------------------------------------------------------------------ */

/** The exact inputs a slot is researched with. Null = not computable yet (something upstream is missing). */
export function slotInputs(s: TripState, slotId: string, brief: Brief = s.trip.brief): Record<string, unknown> | null {
  const c = s.meta.slots[slotId]?.constraints ?? [];
  const kind = kindOf(slotId);
  if (kind === "route") {
    if (!brief.destination || brief.nights == null) return null;
    // A new destination or trip length reshapes the route, and so does the season: shapes and their season notes are
    // written for the travel month, so they wait for it (the dates question is already on screen) and are redone if it changes.
    const month = brief.dates.start ? brief.dates.start.slice(0, 7) : monthFromHint(brief.dates.hint, todayIso());
    if (!month) return null;
    return { destination: brief.destination.query.trim().toLowerCase(), nights: brief.nights, month: Number(month.slice(5, 7)), c };
  }
  const R = workingRoute(s);
  if (!R) return null;
  const route = R.data;
  switch (kind) {
    case "flights": {
      if (!brief.dates.start || !brief.dates.end || !(brief.origin?.airport || brief.origin?.city)) return null;
      const g = s.meta.slots[slotId]?.guard ?? [];
      // What the traveler said about how they travel is part of what the search is for: a "no flights" changes it.
      const ctx = flightCheckContext(brief, route, wishTexts(s));
      const w = ctx.wish?.noFly || ctx.wish?.wanted || ctx.noCar ? { noFly: !!ctx.wish?.noFly, wanted: ctx.wish?.wanted ?? null, noCar: !!ctx.noCar } : null;
      return { entry: route.entryAirport, exit: route.exitAirport, origin: brief.origin, start: brief.dates.start, end: brief.dates.end, travelers: brief.travelers, level: brief.budget.level, c, ...(g.length > 0 ? { g } : {}), ...(w ? { w, said: (s.meta.travelSaid ?? []).length } : {}) };
    }
    case "stay": {
      const w = stayWindow(brief, route, slotId.slice(STAY.length));
      if (!w) return null;
      return {
        base: { id: w.base.id, nights: w.base.nights }, checkIn: w.checkIn, checkOut: w.checkOut, travelers: brief.travelers,
        budget: { level: brief.budget.level, cap: brief.budget.cap }, accessibility: brief.hard.accessibility, c, exclude: rejectedNames(s, slotId),
      };
    }
    case "logistics": {
      if (!brief.dates.start || !brief.destination) return null;
      // The checklist is written for the way the traveler goes. Where that may not be a flight it waits until the way
      // is chosen (a checklist for the wrong way of travelling is worse than a later one); a way that differs from the
      // one it was written for means it is written again.
      const fl = s.slot("flights");
      const settled = !fl || isSettled(fl) || fl.status === "failed";
      if (!settled && groundInPlay(brief, route, wishTexts(s))) return null;
      const picked = asFlights(chosenOption(s, "flights"));
      const up = (x: string): string => x.trim().toUpperCase();
      const legKey = (leg: FlightData["outbound"], code: string, station: string | null | undefined, routeCode: string): string =>
        (leg.mode ?? "flight") === "flight" ? (up(code) === up(routeCode) || sameMetro(up(code), up(routeCode)) ? "air" : `air:${up(code)}`) : `${leg.mode}:${(station ?? "").trim().toLowerCase()}`;
      const way = picked ? `${legKey(picked.outbound, picked.outbound.to, picked.outbound.toStation, route.entryAirport)}|${legKey(picked.inbound, picked.inbound.from, picked.inbound.fromStation, route.exitAirport)}` : settled && fl && fl.status !== "decided" && fl.status !== "locked" ? "none" : "air|air";
      return { route: routeKey(route), destination: brief.destination.query.trim().toLowerCase(), start: brief.dates.start, end: brief.dates.end, passport: brief.passportCountry, c, ...(way !== "air|air" ? { way } : {}) };
    }
    case "days": {
      if (!brief.dates.start) return null;
      const pool = s.meta.activities;
      if (!pool || pool.key !== curatorKey(s, route, brief)) return null;
      const stays: Record<string, string> = {};
      for (const b of route.bases) {
        const slot = s.slot(staySlotId(b.id));
        if (!slot) return null;
        if (slot.status === "waived" || isExternal(slot)) { stays[b.id] = "none"; continue; }
        const o = likelyOption(s, slot.slotId);
        if (!o) return null;
        // What the days depend on is where the stay is, not which option row holds it.
        stays[b.id] = o.data.kind === "stay" ? `${o.data.placeId ?? o.data.name}@${o.data.lat.toFixed(3)},${o.data.lng.toFixed(3)}` : o.id;
      }
      const fl = s.slot("flights");
      let flights = "none";
      if (fl && fl.status !== "waived" && fl.status !== "failed" && !isExternal(fl)) {
        const o = likelyOption(s, "flights");
        if (!o) return null;
        // Only the landing and take-off shape the first and last day: a new origin with the same times changes nothing here.
        const station = (leg: FlightData["outbound"], name: string | null | undefined): string => ((leg.mode ?? "flight") === "flight" ? "" : `/${leg.mode}:${(name ?? "").trim().toLowerCase()}`);
        flights = o.data.kind === "flights" ? `${o.data.outbound.to}${station(o.data.outbound, o.data.outbound.toStation)}@${o.data.outbound.arriveLocal ?? "?"}|${o.data.inbound.from}${station(o.data.inbound, o.data.inbound.fromStation)}@${o.data.inbound.departLocal ?? "?"}` : o.id;
      }
      return {
        route: routeKey(route), start: brief.dates.start, pace: brief.pace ?? "moderate", travelers: brief.travelers, activities: pool.key, stays, flights,
        anchors: s.meta.discovery.accepted.map((d) => `${d.id}@${d.suggestedDayIndex}`).sort(), c,
        ...((s.meta.discovery.declined ?? []).length > 0 ? { declined: (s.meta.discovery.declined ?? []).map((d) => d.id).sort() } : {}),
      };
    }
    case "dining": {
      const o = daysBasis(s);
      if (!o || o.data.kind !== "days") return null;
      // Meals are matched to where each day goes: the stops and the meal slots, not the exact minute of each one.
      return { days: inputsHash(daysShape(o.data.days)), dietary: brief.hard.dietary, level: brief.budget.level, travelers: brief.travelers, c };
    }
    case "review":
      return reviewInputs(s, brief, false);
    default:
      return null;
  }
}

/** What dining depends on in a day plan: each day's base, its stops in order and which meals it has. */
export const daysShape = (days: DaysData["days"]): unknown =>
  days.map((d) => [d.index, d.date, d.baseId, d.items.filter((i) => i.type === "activity" || i.type === "anchor" || i.type === "meal").map((i) => i.activityId ?? i.id)]);

/** The plan as the traveler agreed to it: every item with its times (dates aside). */
export const daysSignature = (days: DaysData["days"]): string =>
  inputsHash(days.map((d) => [d.index, d.baseId, d.items.map((i) => [i.type, i.activityId ?? i.title, i.start, i.end])]));

/**
 * What the final check is run on: every decision, by option and content. With `assume`, a dining list or a
 * before-you-go list that is on offer but not yet accepted counts as accepted as it stands, which is what nearly
 * always happens; that lets the final check start while the traveler is still reading those two cards.
 */
function reviewInputs(s: TripState, brief: Brief, assume: boolean): Record<string, unknown> | null {
  const decisions: unknown[] = [];
  for (const slot of [...s.slots].sort((a, b) => a.slotId.localeCompare(b.slotId))) {
    if (slot.kind === "review" || slot.kind === "brief") continue;
    const tail = slot.kind === "dining" || slot.kind === "logistics";
    const pending = assume && tail && slot.status === "options_ready" && !slot.speculative ? likelyOption(s, slot.slotId) : null;
    if (!pending) {
      if (slot.required && !isSettled(slot)) return null;
      if (!slot.required && (slot.status === "researching" || slot.status === "options_ready" || slot.status === "stale")) return null;
      // Dining that failed waits for the traveler's word (try again, or skip it): the trip never locks quietly without it.
      if (slot.kind === "dining" && slot.status === "failed") return null;
    }
    const o = pending ?? s.option(slot.decision?.optionId);
    const how = slot.status === "waived" ? "waived" : isExternal(slot) ? "external" : o ? "chosen" : null;
    decisions.push([slot.slotId, how, o?.id ?? null, o && slot.kind !== "logistics" ? inputsHash(o.data) : null]);
  }
  if (!isSettled(s.slot("brief"))) return null;
  return { decisions, start: brief.dates.start, end: brief.dates.end, travelers: brief.travelers, cap: brief.budget.cap };
}

/** The review hash the trip will have if the cards still on offer are accepted as they are. Null when that is not the situation. */
export function assumedReviewHash(s: TripState): string | null {
  if (slotInputs(s, "review") !== null) return null;
  const inputs = reviewInputs(s, s.trip.brief, true);
  if (!inputs) return null;
  const nonce = s.meta.slots.review?.nonce;
  return inputsHash(nonce ? { ...inputs, nonce } : inputs);
}

export function expectedHash(s: TripState, slotId: string, brief: Brief = s.trip.brief): string | null {
  const inputs = slotInputs(s, slotId, brief);
  if (!inputs) return null;
  const nonce = s.meta.slots[slotId]?.nonce;
  return inputsHash(nonce ? { ...inputs, nonce } : inputs);
}

/** Decided slots whose inputs would change if the brief became `next`. Drives the gate before a consequential edit. */
export function affectedByBrief(s: TripState, next: Brief): SlotRec[] {
  return s.slots.filter((slot) => {
    if (slot.kind === "brief" || slot.kind === "review" || !isDecided(slot) || isExternal(slot)) return false;
    const before = expectedHash(s, slot.slotId);
    const after = expectedHash(s, slot.slotId, next);
    return before !== after;
  });
}

/* ------------------------------------------------------------------ */
/* Staleness resolver                                                   */
/* ------------------------------------------------------------------ */

function syncStaySlots(s: TripState): void {
  const R = workingRoute(s);
  const wanted = new Map((R?.data.bases ?? []).map((b) => [staySlotId(b.id), b] as const));
  for (const slot of [...s.slots]) if (slot.kind === "stay" && !wanted.has(slot.slotId)) removeSlot(s, slot.slotId);
  const spec = !routeDecided(s);
  for (const [slotId, b] of wanted) {
    const label = `Stay · ${b.name}`;
    const slot = s.slot(slotId) ?? s.addSlot({ slotId, kind: "stay", required: true, dependsOn: ["route"], speculative: spec, label });
    s.slotMeta(slotId).label = label;
    slot.label = label;
  }
}

function syncSpeculative(s: TripState): void {
  const routeOk = routeDecided(s);
  const stays = s.slots.filter((x) => x.kind === "stay");
  const staysOk = stays.every((x) => isSettled(x));
  for (const slot of s.slots) {
    if (slot.kind === "flights" || slot.kind === "stay" || slot.kind === "logistics") slot.speculative = !routeOk;
    else if (slot.kind === "days") slot.speculative = !routeOk || !staysOk;
    else if (slot.kind === "dining") slot.speculative = !isDecided(s.slot("days"));
    else slot.speculative = false;
  }
}

/** Decided slot whose inputs changed: keep the decision visible, remember it, and let the planner re-validate quietly. */
export function markStale(s: TripState, slot: SlotRec): void {
  const o = s.option(slot.decision?.optionId);
  const d = o?.data;
  s.slotMeta(slot.slotId).prior = {
    optionId: o?.id ?? null, by: slot.decision?.by ?? "user", reason: slot.decision?.reason ?? null,
    name: d ? (d.kind === "stay" ? d.name : d.kind === "flights" ? d.summary : d.kind === "route" ? d.name : o?.title ?? null) : null,
    amount: d && (d.kind === "stay" || d.kind === "flights") ? d.price.amount : null,
    srcId: o?.srcId ?? null,
  };
  slot.status = "stale";
  cancelTasks(s, (t) => t.slotId === slot.slotId && t.agent !== "experience_curator");
  retireSlotCards(s, slot.slotId);
  s.event("slot.stale", { slotId: slot.slotId });
}

/**
 * Runs on every tick before planning: keeps stay slots in step with the working route, keeps `speculative`
 * flags right, and compares each slot's stored inputs hash with what its inputs are now.
 */
export function reconcile(s: TripState): void {
  if (!s.meta.intakeDone || isLocked(s)) return;
  syncStaySlots(s);
  const R = workingRoute(s);
  // "Flights" where flying is the only way; "Getting there" as soon as a train, a coach, the car or a ferry is in play.
  const getting = s.slot("flights");
  if (getting && R) {
    const picked = asFlights(likelyOption(s, "flights"));
    const ground = groundInPlay(s.trip.brief, R.data, wishTexts(s)) || (!!picked && ((picked.outbound.mode ?? "flight") !== "flight" || (picked.inbound.mode ?? "flight") !== "flight"));
    const label = ground ? GETTING_THERE : "Flights";
    if (s.slotMeta("flights").label !== label) { s.slotMeta("flights").label = label; getting.label = label; }
  }

  // Discoveries belong to one route + dates; anything else is dropped.
  const dKey = R ? discoveryKey(s, R.data) : null;
  if (s.meta.discovery.key && s.meta.discovery.key !== dKey) {
    cancelTasks(s, (t) => t.agent === "discovery_scout");
    for (const c of s.cards) if (c.payload.type === "discovery" && (c.state === "shown" || c.state === "candidate")) retireCard(s, c);
    const baseIds = new Set((R?.data.bases ?? []).map((b) => b.id));
    s.meta.discovery = { key: null, pool: [], shown: [], chapters: s.meta.discovery.chapters, accepted: s.meta.discovery.accepted.filter((d) => baseIds.has(d.baseId)) };
  }
  // Same for the activity pool: curated for one route and one set of interests.
  const cKey = R ? curatorKey(s, R.data) : null;
  cancelTasks(s, (t) => t.agent === "experience_curator" && t.key !== `experience_curator:days:${cKey}` && !t.key.includes(":find:"));
  if (s.meta.activities && s.meta.activities.key !== cKey) s.meta.activities = null;

  for (const slot of [...s.slots]) {
    if (slot.kind === "brief" || slot.status === "waived" || isExternal(slot) || slot.inputsHash == null) continue;
    const expected = expectedHash(s, slot.slotId);
    if (expected === slot.inputsHash) continue;
    if (isDecided(slot)) {
      if (expected != null) markStale(s, slot);
    } else if (slot.status === "stale") {
      if (expected != null) cancelTasks(s, (t) => t.slotId === slot.slotId && t.agent !== "experience_curator");
    } else if (slot.status === "researching" || slot.status === "options_ready" || slot.status === "failed") {
      const keep = R ? `experience_curator:days:${curatorKey(s, R.data)}` : null;
      resetSlot(s, slot, { keepTask: (t) => t.key === keep });
    }
  }
  syncSpeculative(s);
}

export function daysOf(o: OptionRec | null | undefined): DaysData["days"] {
  return o && o.data.kind === "days" ? o.data.days : [];
}
export const asStay = (o: OptionRec | null | undefined): StayData | null => (o && o.data.kind === "stay" ? o.data : null);
export const asFlights = (o: OptionRec | null | undefined): FlightData | null => (o && o.data.kind === "flights" ? o.data : null);
