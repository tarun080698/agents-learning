import { AIRPORTS, MODE_WORD, doorToDoorOverheadHours, fitToWay, localTransport, modeOf, nearestAirport } from "@trip/knowledge";
import { allActivities, packFor } from "./context";
import { Brief, Finding } from "@trip/protocol";
import type { AgentOutput, OptionData, Source } from "@trip/protocol";
import { reconcileOrigin } from "./airports";
import { algos, inputsHash } from "./algos";
import { onBookingAssistant, onBookingFailed } from "./booking";
import { deepMerge, normalizeBrief, refreshTitle, updateBlockers } from "./brief";
import { isMonitorPriceTask, onMonitorPrice } from "./monitor";
import { buildChecklistCard, buildDiningCard, buildOptionsCard, buildReviewCard, currentBudget, diningSummary, fallbackSource } from "./cards";
import type { Ranked } from "./contracts";
import { NARRATE, applyComposer, applyFound, criticDaysKey, exactFindings, fallbackNarrative, finishDays } from "./days";
import { tripFlightContext, tripModes, wayFacts, wayOf } from "./journey";
import { EngineError } from "./errors";
import { checkFlight, screenFlights } from "./flights";
import { clearOptions, decide, emitCard, retireSlotCards, say } from "./ops";
import { honestRoles, modeRoles, normalizeRoles, rankSlot } from "./ranking";
export { modeRoles } from "./ranking";
import { applyAction } from "./reducer";
import { chosenOption, curatorKey, kindOf, rejectedNames, routeKey, workingRoute } from "./slots";
import type { OptionRec, SlotRec, TaskRec, TripState } from "./state";
import { taskKey } from "./tasks";
import { becauseFor, money } from "./text";

type Cand<D extends OptionData = OptionData> = { id: string; title: string; data: D; sources: Source[] };

function insertOptions(s: TripState, slot: SlotRec, cands: Cand[], ranked: Ranked[], because: (c: Cand) => string, task: TaskRec, skipIds: Set<string> = new Set()): OptionRec[] {
  const byId = new Map(cands.map((c) => [c.id, c] as const));
  const order = [...ranked.map((r) => r.id), ...cands.map((c) => c.id).filter((id) => !ranked.some((r) => r.id === id))];
  let ord = Math.max(-1, ...s.options.map((o) => o.ord)) + 1;
  const out: OptionRec[] = [];
  for (const id of order) {
    const c = byId.get(id);
    if (!c || skipIds.has(id)) continue;
    const r = ranked.find((x) => x.id === id);
    const sources = c.sources.length > 0 ? c.sources : [fallbackSource(s)];
    const opt: OptionRec = {
      id: s.uuid(), slotId: slot.slotId, role: r?.role ?? null, title: c.title, because: because(c) || null, data: c.data, scores: r?.scores ?? null,
      sources, status: "proposed", rejection: null, runId: task.runId, srcId: c.id, ord: ord++, createdAt: s.clock(),
    };
    s.options.push(opt);
    out.push(opt);
  }
  if (out.length > 0) s.event("options.proposed", { slotId: slot.slotId, optionIds: out.map((o) => o.id), agent: task.agent });
  return out;
}

const isCurrent = (task: TaskRec, slot: SlotRec | undefined): slot is SlotRec => !!slot && !!slot.inputsHash && task.key === taskKey(task.agent, slot.slotId, slot.inputsHash);

const nameOf = (d: OptionData): string => (d.kind === "stay" ? d.name : d.kind === "flights" ? d.summary : d.kind === "route" ? d.name : "");

function emitNotice(s: TripState, key: string, n: { severity: "info" | "warning" | "critical"; title: string; detail: string; sources?: Source[]; choices?: { value: string; label: string }[] }, meta: { actions?: Record<string, unknown>; defaultChoice?: string } = {}, slotId: string | null = null): void {
  if (s.meta.notices.includes(key)) return;
  s.meta.notices.push(key);
  emitCard(s, { type: "notice", severity: n.severity, title: n.title, detail: n.detail, choices: n.choices ?? [], sources: n.sources ?? [] }, { slotId, meta: { key, ...meta }, score: { urgency: n.severity === "critical" ? 1 : n.severity === "warning" ? 0.7 : 0.4 } });
}

/* ------------------------------------------------------------------ */
/* Completed tasks                                                      */
/* ------------------------------------------------------------------ */

export function applyResult(s: TripState, task: TaskRec, output: unknown): void {
  // A monitor price re-check never touches the slot's options: it only compares the price of what was picked.
  if (isMonitorPriceTask(s, task)) return onMonitorPrice(s, task, output);
  switch (task.agent) {
    case "intake": return onIntake(s, output as AgentOutput<"intake">);
    case "concierge": return onConcierge(s, output as AgentOutput<"concierge">);
    case "strategist": return onStrategist(s, task, output as AgentOutput<"strategist">);
    case "flight_scout": return onScout(s, task, (output as AgentOutput<"flight_scout">).candidates);
    case "stay_scout": return onScout(s, task, (output as AgentOutput<"stay_scout">).candidates);
    case "experience_curator": return onCurator(s, task, output as AgentOutput<"experience_curator">);
    case "discovery_scout": return onDiscovery(s, task, output as AgentOutput<"discovery_scout">);
    case "logistics_officer": return onLogistics(s, task, output as AgentOutput<"logistics_officer">);
    case "composer": return applyComposer(s, task.key.split(":").slice(2).join(":"), output as AgentOutput<"composer">);
    case "critic": return onCritic(s, task, output as AgentOutput<"critic">);
    case "food_scout": return onFood(s, task, output as AgentOutput<"food_scout">);
    case "memory_keeper": return onMemoryKeeper(s, task, output as AgentOutput<"memory_keeper">);
    case "booking_assistant": return onBookingAssistant(s, task, output as AgentOutput<"booking_assistant">);
    case "pack_builder": return; // packs are built offline; nothing to do inside a trip
  }
}

export function initGraph(s: TripState): void {
  s.addSlot({ slotId: "route", kind: "route", required: true, dependsOn: ["brief"] });
  s.addSlot({ slotId: "flights", kind: "flights", required: true, dependsOn: ["route"] });
  s.addSlot({ slotId: "logistics", kind: "logistics", required: true, dependsOn: ["route"] });
  s.addSlot({ slotId: "days", kind: "days", required: true, dependsOn: ["route", "flights"] });
  s.addSlot({ slotId: "dining", kind: "dining", required: false, dependsOn: ["days"] });
  s.addSlot({ slotId: "review", kind: "review", required: true, dependsOn: ["flights", "days", "logistics"] });
  s.event("slots.created", { slotIds: s.slots.map((x) => x.slotId) });
}

function onIntake(s: TripState, out: AgentOutput<"intake">): void {
  if (s.meta.intakeDone) return;
  const { rawPrompt: _raw, ...patch } = out.briefPatch;
  const merged = Brief.safeParse(deepMerge(s.trip.brief, patch));
  let brief = merged.success ? merged.data : s.trip.brief;
  if (out.assumptions.length > 0) brief = { ...brief, assumptions: out.assumptions };
  // At intake the traveler's own words settle a city/airport disagreement; later edits are taken as given.
  if (brief.origin) brief = { ...brief, origin: reconcileOrigin(brief.origin, s.trip.brief.rawPrompt) };
  brief = normalizeBrief(brief, "nights");
  s.meta.intakeDone = true;
  s.meta.titleHead = out.title.split("·")[0]?.trim() || out.title.trim() || null;
  s.trip.title = out.title.trim() || s.trip.title;
  s.trip.brief = brief;
  s.event("brief.updated", { fields: ["intake"], dates: brief.dates, nights: brief.nights });
  s.taste = algos.initialTaste(s.memories.map((m) => ({ key: m.key, value: m.value })));
  rememberedPace(s);
  initGraph(s);
  if (brief.dates.start) refreshTitle(s);
  if (!s.meta.earlyAck) say(s, out.ack);
  updateBlockers(s);
}

/**
 * A pace the traveler confirmed after an earlier trip ("too packed" in a debrief) is this trip's starting pace when
 * the message does not name one, shown as an editable assumption like everything else that was not asked.
 */
function rememberedPace(s: TripState): void {
  if (s.trip.brief.pace != null) return;
  const has = (key: string): boolean => s.memories.some((m) => m.key === key && m.value !== false && m.value != null);
  const pace = has("pace.relaxed") || has("pace.slow") ? "relaxed" : has("pace.packed") ? "packed" : null;
  if (!pace) return;
  const label = pace === "relaxed" ? "Relaxed pace" : "Full days";
  s.trip.brief = { ...s.trip.brief, pace, assumptions: [...s.trip.brief.assumptions.filter((x) => x.field !== "pace"), { field: "pace", label, confidence: 0.8, source: "memory" }] };
  s.event("brief.updated", { fields: ["pace"], from: "memory" });
}

function onConcierge(s: TripState, out: AgentOutput<"concierge">): void {
  if (out.reply.trim()) say(s, out.reply);
  const agent = s.actor;
  for (const action of out.actions) {
    if (action.type === "say") continue;
    try {
      // The Concierge acts on the traveler's behalf: same rules, same ledger attribution.
      s.actor = { kind: "user", id: s.trip.ownerId };
      applyAction(s, action);
    } catch (err) {
      if (!(err instanceof EngineError)) throw err;
      s.actor = agent;
      s.event("action.rejected", { action, error: err.code, via: "concierge" });
    } finally {
      s.actor = agent;
    }
  }
}

function onStrategist(s: TripState, task: TaskRec, out: AgentOutput<"strategist">): void {
  const slot = s.slot("route");
  if (!isCurrent(task, slot)) return;
  // A route's airports are airports the engine knows: a station code or a typo is replaced by the nearest real airport
  // to the base it serves, so every check downstream is about a real place.
  const real = (code: string, near: { lat: number; lng: number } | undefined, other: string): string => {
    const c = code.trim().toUpperCase();
    if (AIRPORTS[c]) return c;
    const o = other.trim().toUpperCase();
    if (AIRPORTS[o] && near && Math.hypot((AIRPORTS[o].lat - near.lat) * 111, (AIRPORTS[o].lng - near.lng) * 111 * Math.cos((near.lat * Math.PI) / 180)) <= 250) return o;
    return (near ? nearestAirport(near, 400)?.iata : null) ?? c;
  };
  const cands: Cand<Extract<OptionData, { kind: "route" }>>[] = out.shapes.map((sh) => {
    const first = sh.data.bases[0], last = sh.data.bases[sh.data.bases.length - 1];
    const entry = real(sh.data.entryAirport, first, sh.data.exitAirport);
    const exit = real(sh.data.exitAirport, last, entry);
    return entry === sh.data.entryAirport && exit === sh.data.exitAirport ? sh : { ...sh, data: { ...sh.data, entryAirport: entry, exitAirport: exit } };
  });
  const ranked = normalizeRoles(algos.rankRoutes(cands.map((c) => ({ id: c.id, title: c.title, data: c.data })), { taste: s.taste, brief: s.trip.brief }), out.recommendedId);
  const because = (c: Cand): string => (c.id === out.recommendedId && out.because.trim() ? out.because.trim() : becauseFor(c.data, s.taste));
  const prior = s.slotMeta("route").prior;
  const old = s.option(prior?.optionId);

  if (slot.status === "stale" && prior && old && old.data.kind === "route") {
    const key = routeKey(old.data);
    // The same bases, nights and airports are the same route, whatever this run happened to call it.
    const same = cands.find((c) => c.data.name === prior.name && routeKey(c.data) === key) ?? cands.find((c) => routeKey(c.data) === key);
    if (same) {
      old.data = same.data; old.title = same.title; old.sources = same.sources;
      const r = ranked.find((x) => x.id === same.id);
      old.scores = r?.scores ?? old.scores;
      old.role = r?.role ?? null;
      clearOptions(s, "route", { remove: false });
      insertOptions(s, slot, cands, ranked, because, task, new Set([same.id]));
      slot.status = "decided";
      s.slotMeta("route").prior = null;
      s.event("decision.restored", { slotId: "route", optionId: old.id });
      return;
    }
    old.status = "expired"; old.role = null;
    slot.decision = null;
    s.slotMeta("route").prior = null;
    s.event("slot.reopened", { slotId: "route", reason: "no_longer_holds" });
    clearOptions(s, "route", { remove: false });
    insertOptions(s, slot, cands, ranked, because, task);
    slot.status = "options_ready";
    buildOptionsCard(s, "route", { pre: "That change reshapes the route, so here are fresh shapes to pick from." });
    return;
  }

  clearOptions(s, "route", { remove: false, includeChosen: true });
  insertOptions(s, slot, cands, ranked, because, task);
  slot.status = "options_ready";
  flagLongExit(s);
  buildOptionsCard(s, "route");
  // When the request itself is a stretch, the traveler hears it before choosing, next to the alternatives on the card.
  const caution = (out.caution ?? "").trim();
  if (caution) emitNotice(s, `route-caution:${inputsHash({ c: caution })}`, { severity: "warning", title: "A tight fit, honestly", detail: caution });
}

/** A last base further than this from the airport home (minutes, door to door) is worth saying before the route is chosen. */
export const LONG_EXIT_MIN = 150;

/** The sentence a route carries when its last base is a long way from the airport the traveler flies home from. */
export function longExitNote(baseName: string, airport: string, minutes: number): string {
  const hours = Math.round((minutes / 60) * 2) / 2;
  return `${baseName} is about ${hours} h from ${airport}: on the day you fly home you leave for the airport ${hours + 3} h before the flight. Ending the trip one night nearer the airport makes that day easier.`;
}

/** Adds that sentence to every route on offer whose last base is far from its exit airport (measured, when the host measures). */
function flagLongExit(s: TripState): void {
  for (const o of s.optionsOf("route")) {
    if (o.data.kind !== "route" || o.status !== "proposed") continue;
    const last = o.data.bases[o.data.bases.length - 1];
    if (!last) continue;
    const minutes = s.meta.transfers[`out:${o.data.exitAirport.trim().toUpperCase()}:${last.id}`];
    if (typeof minutes !== "number" || minutes <= LONG_EXIT_MIN) continue;
    const note = longExitNote(last.name, o.data.exitAirport, minutes);
    if (!o.data.tradeoffs.cons.some((c) => c.includes("fly home"))) o.data.tradeoffs.cons = [...o.data.tradeoffs.cons, note];
    if (o.role === "best_fit") emitNotice(s, `route-exit:${o.id}`, { severity: "warning", title: "A long way to the airport on the last day", detail: note });
  }
}

/** A price move of more than this share is worth telling the traveler about. */
export const PRICE_NOTICE_SHARE = 0.05;

/** Flights and stays: filter rejected, drop what fails the sanity checks, rank, store everything, offer three. Stale slots try to keep the earlier pick. */
function onScout(s: TripState, task: TaskRec, raw: Cand[]): void {
  const slot = task.slotId ? s.slot(task.slotId) : undefined;
  if (!isCurrent(task, slot)) return;
  const R = workingRoute(s);
  const kind = kindOf(slot.slotId);
  const rejected = new Set(rejectedNames(s, slot.slotId).map((n) => n.toLowerCase()));
  let cands = raw.filter((c) => !rejected.has(nameOf(c.data).toLowerCase()));
  if (cands.length === 0) return applyFailure(s, task, "Every candidate matched something you already rejected.");

  if (kind === "flights" && R) {
    // Sanity checks in code: an itinerary nobody would fly is never ranked, stored or shown.
    const flights = cands.flatMap((c) => (c.data.kind === "flights" ? [{ ...c, data: c.data }] : []));
    const screen = screenFlights(flights, tripFlightContext(s, R.data));
    if (screen.rejected.length > 0) {
      s.event("flights.rejected", { slotId: slot.slotId, kept: screen.kept.length, rejected: screen.rejected.map((r) => ({ title: r.title, reasons: r.reasons.slice(0, 3) })) });
    }
    if (screen.kept.length === 0) return onFlightsUnusable(s, task, slot, [...new Set(screen.rejected.flatMap((r) => r.reasons))]);
    // A journey the traveler asked to be later (or earlier) to keep a dated find: the ones that do it are the ones offered.
    const meta = s.slotMeta(slot.slotId);
    const inTime = screen.kept.filter((c) => (!meta.returnNotBefore || (c.data.inbound.departLocal ?? "") >= meta.returnNotBefore) && (!meta.arriveNotAfter || ((c.data.outbound.arriveLocal ?? "9") <= meta.arriveNotAfter)));
    cands = withPartyNotes(inTime.length > 0 ? inTime : screen.kept, s.trip.brief);
  }

  const scored = confirmedFirst(honestRoles(normalizeRoles(rankSlot(s, slot.slotId, cands)), cands), cands);
  const ranked = kind === "flights" && R ? modeRoles(scored, cands, tripModes(s, R.data), s.trip.brief) : scored;
  const because = (c: Cand): string => becauseFor(c.data, s.taste);
  const label = s.slotMeta(slot.slotId).label;
  const prior = s.slotMeta(slot.slotId).prior;
  const old = s.option(prior?.optionId);

  if (slot.status === "stale" && prior && old) {
    const priceOf = (d: OptionData): number | null => (d.kind === "stay" || d.kind === "flights" ? d.price.amount : null);
    const within = (c: Cand, share: number): boolean => {
      const p = priceOf(c.data);
      return p != null && prior.amount != null && Math.abs(p - prior.amount) <= prior.amount * share;
    };
    // The same option under the agent's own id, or failing that under the same name.
    const again = cands.find((c) => !!prior.srcId && c.id === prior.srcId) ?? cands.find((c) => nameOf(c.data) === prior.name);
    const same = again && (prior.recheck || within(again, 0.1)) ? again : undefined;
    const restore = (fresh: Cand | null): void => {
      clearOptions(s, slot.slotId, { remove: false });
      insertOptions(s, slot, cands, ranked, because, task, new Set(fresh ? [fresh.id] : []));
      for (const o of s.optionsOf(slot.slotId)) if (o.status === "proposed" && o.id !== old.id && o.role === old.role) o.role = null;
      slot.status = "decided";
      s.slotMeta(slot.slotId).prior = null;
    };
    if (same) {
      // Same option (price within 10%, or any price on a re-check before locking): keep the decision and refresh its facts in place.
      const r = ranked.find((x) => x.id === same.id);
      const newPrice = priceOf(same.data);
      // A price re-check refreshes the price only: the schedule the days were planned around stays as agreed.
      old.data = prior.recheck && old.data.kind === "flights" && same.data.kind === "flights" ? { ...same.data, outbound: old.data.outbound, inbound: old.data.inbound, summary: old.data.summary } : same.data;
      old.title = prior.recheck ? old.title : same.title; old.sources = same.sources.length > 0 ? same.sources : old.sources;
      old.scores = r?.scores ?? old.scores; old.because = because(same) || old.because; old.srcId = same.id; old.role = r?.role ?? null;
      restore(same);
      s.event("decision.restored", { slotId: slot.slotId, optionId: old.id, price: newPrice, was: prior.amount, recheck: Boolean(prior.recheck) });
      if (newPrice != null && prior.amount != null && prior.amount > 0) {
        const share = Math.abs(newPrice - prior.amount) / prior.amount;
        const key = `price:${slot.slotId}:${inputsHash({ at: slot.inputsHash })}`;
        if (prior.recheck) {
          if (share > PRICE_NOTICE_SHARE) {
            s.meta.lockRecheck?.moved.push(slot.slotId);
            const pct = Math.round(share * 100);
            emitNotice(s, key, { severity: "warning", title: `Price moved · ${label}`, detail: `${old.title} is now ${money(newPrice)} (was ${money(prior.amount)}, ${newPrice > prior.amount ? "up" : "down"} ${pct}%). I kept your pick; the total is updated, so have a look before you lock.`, sources: old.sources.slice(0, 1) });
          }
        } else if (Math.round(newPrice) !== Math.round(prior.amount)) {
          emitNotice(s, key, { severity: "info", title: `Price moved · ${label}`, detail: `${old.title} is now ${money(newPrice)} (was ${money(prior.amount)}). Still within range, so I kept your pick.`, sources: old.sources.slice(0, 1) });
        }
      }
      return;
    }
    if (prior.recheck) {
      // A re-check that did not find the pick again says nothing about the pick: keep it and say the price is unconfirmed.
      restore(null);
      s.event("decision.restored", { slotId: slot.slotId, optionId: old.id, recheck: true, confirmed: false });
      s.meta.lockRecheck?.moved.push(slot.slotId);
      emitNotice(s, `recheck:${slot.slotId}:${slot.inputsHash}`, { severity: "warning", title: `Couldn't confirm the price · ${label}`, detail: `A fresh search did not list ${old.title} again, so its price (${prior.amount != null ? money(prior.amount) : "as shown"}) is unconfirmed. I kept your pick; reopen it to see what is on offer now.` });
      return;
    }
    old.status = "expired"; old.role = null;
    slot.decision = null;
    s.slotMeta(slot.slotId).prior = null;
    s.event("slot.reopened", { slotId: slot.slotId, reason: "no_longer_holds" });
    clearOptions(s, slot.slotId, { remove: false });
    insertOptions(s, slot, cands, ranked, because, task);
    slot.status = "options_ready";
    buildOptionsCard(s, slot.slotId, { pre: `After that change your earlier pick for ${label} no longer holds on the same terms. Here are fresh options.` });
    return;
  }

  clearOptions(s, slot.slotId, { remove: false, includeChosen: true });
  insertOptions(s, slot, cands, ranked, because, task);
  slot.status = "options_ready";
  slot.decision = null;
  keepIfUnbeaten(s, slot);
  buildOptionsCard(s, slot.slotId);
}

/**
 * A stated must-have decides the recommendation before taste does: when some stays confirm everything the traveler
 * said they must have (a family room, a pool) and the best fit does not, the best-scored one that does becomes the
 * best fit, and the other keeps its place below it (shown with its "not confirmed" warning, never as if it were met).
 */
export function confirmedFirst(ranked: Ranked[], cands: { id: string; data: OptionData }[]): Ranked[] {
  const open = (id: string): number => { const d = cands.find((c) => c.id === id)?.data; return d && d.kind === "stay" ? (d.unconfirmed ?? []).length : 0; };
  const fit = ranked.find((r) => r.role === "best_fit");
  if (!fit || open(fit.id) === 0) return ranked;
  const better = ranked.filter((r) => open(r.id) === 0 && cands.find((c) => c.id === r.id)?.data.kind === "stay").sort((a, b) => b.scores.total - a.scores.total)[0];
  if (!better) return ranked;
  const freed = better.role;
  return [{ ...better, role: "best_fit" as const }, ...ranked.filter((r) => r.id !== better.id).map((r) => (r.id === fit.id ? { ...r, role: freed === "best_fit" ? null : freed } : r))];
}

/**
 * The traveler asked for somewhere closer (or cheaper) than the pick on the table. If the new search found nothing
 * that beats it, the honest answer is the earlier pick itself, said plainly, with the nearest (or cheapest) others
 * beside it; if it found something, the recommendation must be one that really does beat it.
 */
function keepIfUnbeaten(s: TripState, slot: SlotRec): void {
  const meta = s.slotMeta(slot.slotId);
  const cmp = meta.compare;
  meta.compare = null;
  const old = cmp ? s.option(cmp.optionId) : undefined;
  if (!cmp || !old || old.data.kind !== "stay" || old.status === "rejected") return;
  const was = old.data;
  const fresh = s.optionsOf(slot.slotId).filter((o) => o.status === "proposed" && o.data.kind === "stay");
  const measure = (o: OptionRec): number => (o.data.kind !== "stay" ? Number.POSITIVE_INFINITY : cmp.wants === "closer" ? o.data.walkMinToCenter ?? Number.POSITIVE_INFINITY : o.data.price.amount);
  const bar = cmp.wants === "closer" ? was.walkMinToCenter ?? Number.POSITIVE_INFINITY : was.price.amount;
  const better = fresh.filter((o) => measure(o) < bar).sort((a, b) => (b.scores?.total ?? 0) - (a.scores?.total ?? 0));
  const lead = (o: OptionRec, why: string): void => {
    for (const x of fresh) if (x.role === "best_fit" && x.id !== o.id) x.role = null;
    o.role = "best_fit";
    o.because = why;
    o.ord = Math.min(...s.options.map((x) => x.ord)) - 1;
  };
  if (better.length > 0) {
    const top = fresh.find((o) => o.role === "best_fit");
    if (!top || measure(top) >= bar) {
      const pick = better[0];
      if (pick) lead(pick, cmp.wants === "closer" ? `${Math.round(measure(pick))}-min walk to the center, closer than ${was.name} (${Math.round(bar)} min)` : `${money(measure(pick))} a night, less than ${was.name} (${money(bar)})`);
    }
    return;
  }
  const why = cmp.wants === "closer"
    ? `Still the closest: I looked right at the centre and nothing nearer than this ${Number.isFinite(bar) ? `${Math.round(bar)}-min walk` : "one"} turned up`
    : `Still the best price: nothing good came in under ${money(bar)} a night`;
  const twin = fresh.find((o) => o.data.kind === "stay" && o.data.name === was.name);
  if (twin) return lead(twin, why);
  old.status = "proposed";
  old.rejection = null;
  fresh.push(old);
  lead(old, why);
  s.event("option.kept", { slotId: slot.slotId, optionId: old.id, reason: cmp.wants });
}

/**
 * Every flight candidate failed the sanity checks. First time: one automatic re-run with the reasons as constraints.
 * Second time: the slot fails with a notice that offers a retry or "I'll book flights myself".
 */
function onFlightsUnusable(s: TripState, task: TaskRec, slot: SlotRec, reasons: string[]): void {
  const meta = s.slotMeta(slot.slotId);
  if ((meta.guard ?? []).length === 0) {
    meta.guard = reasons.slice(0, 6);
    // The guard is part of the slot's inputs, so the planner issues a new task on this same tick.
    slot.inputsHash = null;
    if (slot.status !== "stale") slot.status = "empty";
    s.event("flights.retry", { slotId: slot.slotId, reasons: meta.guard });
    return;
  }
  const example = reasons[0] ? ` For example: ${reasons[0]}` : "";
  failSlot(s, slot, task, {
    title: "Flights need a second look",
    detail: `Twice in a row, every itinerary the search returned failed the sanity checks for this route.${example} Try again, or book flights yourself and I'll plan around them.`,
    // A decided flight survives a failed re-check only if it still makes sense for the trip as it is now.
    keepDecision: (o) => { const R = workingRoute(s); return !!R && o.data.kind === "flights" && checkFlight(o.data, tripFlightContext(s, R.data)).ok; },
  });
}

function onCurator(s: TripState, task: TaskRec, out: AgentOutput<"experience_curator">): void {
  // A look-up for one named thing (a refine is waiting on it): what is new joins the pool; the pool itself stands.
  const finding = s.meta.days?.finding;
  if (finding && task.key === taskKey("experience_curator", "days", finding.key)) return applyFound(s, out.activities);
  if (task.key.includes(":find:")) return;
  const R = workingRoute(s);
  if (!R) return;
  const key = curatorKey(s, R.data);
  if (task.key !== taskKey("experience_curator", "days", key)) return;
  s.meta.activities = { key, items: out.activities };
  s.event("activities.curated", { count: out.activities.length });
}

function onDiscovery(s: TripState, task: TaskRec, out: AgentOutput<"discovery_scout">): void {
  const key = s.meta.discovery.key;
  if (!key || task.key !== taskKey("discovery_scout", null, key)) return;
  const R = workingRoute(s);
  const bases = new Set((R?.data.bases ?? []).map((b) => b.id));
  const maxDay = (s.trip.brief.nights ?? 0);
  s.meta.discovery.pool = out.discoveries
    .filter((d) => bases.size === 0 || bases.has(d.baseId))
    .map((d) => ({ ...d, suggestedDayIndex: Math.max(0, Math.min(maxDay, d.suggestedDayIndex)) }));
  s.event("discoveries.found", { count: s.meta.discovery.pool.length });
}

/**
 * What the size of the party means for each way of getting there, worked out in code: door-to-door hours so a train
 * and a flight can be compared honestly, one car against a seat each for three or more, and how long the journey is
 * with children along.
 */
export function withPartyNotes<C extends { id: string; title: string; data: OptionData; sources: Source[] }>(cands: C[], brief: Brief): C[] {
  const people = Math.max(1, brief.travelers.adults + brief.travelers.children);
  const totalOf = (d: Extract<OptionData, { kind: "flights" }>): number => (d.price.basis === "per_person" ? d.price.amount * people : d.price.amount);
  const all = cands.flatMap((c) => (c.data.kind === "flights" ? [c.data] : []));
  const car = all.filter((d) => modeOf(d.outbound) === "drive").sort((a, b) => totalOf(a) - totalOf(b))[0];
  const seats = all.filter((d) => modeOf(d.outbound) !== "drive").sort((a, b) => totalOf(a) - totalOf(b))[0];
  return cands.map((c) => {
    if (c.data.kind !== "flights") return c;
    const d = c.data;
    const mode = modeOf(d.outbound);
    const hours = d.outbound.durationHours != null ? Math.round((d.outbound.durationHours + doorToDoorOverheadHours(mode)) * 2) / 2 : null;
    const notes: string[] = [];
    if (people >= 3 && mode === "drive" && seats) notes.push(totalOf(d) < totalOf(seats) ? `One car for all ${people}: ${money(totalOf(d))} against ${money(totalOf(seats))} for ${people} seats.` : `One car for all ${people}, door to door, at ${money(totalOf(d))}.`);
    else if (people >= 3 && mode !== "drive" && car && totalOf(car) < totalOf(d)) notes.push(`${people} seats come to ${money(totalOf(d))}; driving is ${money(totalOf(car))} for everyone.`);
    if (brief.travelers.children > 0 && hours != null) notes.push(`With children: about ${hours} h door to door each way${mode === "flight" ? ", most of it queues and waiting" : mode === "drive" ? ", with stops when you choose" : ", with room to move about"}.`);
    return { ...c, data: { ...d, doorToDoorHours: hours, ...(notes.length > 0 ? { partyNote: notes.join(" ") } : {}) } };
  });
}

/** A short "getting around" line for each base the checklist says nothing about, sized to the party (code and pack, no model). */
function gettingAround(s: TripState, items: AgentOutput<"logistics_officer">["items"]): AgentOutput<"logistics_officer">["items"] {
  const R = workingRoute(s);
  if (!R) return items;
  const pack = packFor(s.trip.brief);
  const country = AIRPORTS[R.data.entryAirport.trim().toUpperCase()]?.country ?? null;
  const out = [...items];
  for (const b of R.data.bases) {
    const word = b.name.toLowerCase().split(/[ (,]/)[0] ?? b.name.toLowerCase();
    const covered = out.some((i) => i.category === "transport" && /getting around|get around|metro|subway|transit|ride-?hail|taxi|tuk|scooter|bike|bus pass|walkable|on foot/i.test(`${i.title} ${i.detail}`) && (R.data.bases.length === 1 || `${i.title} ${i.detail}`.toLowerCase().includes(word)));
    if (covered) continue;
    const t = localTransport(b, country, s.trip.brief.travelers, { transportApps: pack?.practical.transportApps });
    // The advice names the terminal this trip really uses: an airport run on a trip by train is somebody else's trip.
    const way = wayOf(s);
    const run = !way || way.source === "none" ? "the run to and from where you arrive" : way.in.mode === "flight" || way.out.mode === "flight" ? "the airport run" : way.in.mode === "drive" ? "the longer days out" : `the ${way.in.mode === "ferry" ? "ferry terminal" : "station"} run`;
    t.detail = t.detail.replace(/the airport or station run/g, run);
    const packSources = (pack?.sources ?? []).filter((x) => x.title.toLowerCase().includes(word)).slice(0, 1);
    out.push({
      id: `getting-around-${b.id}`, category: "transport", title: t.title, detail: t.detail, deadline: null, cost: null, choices: [], choice: null,
      sources: packSources.length > 0 ? packSources : [{ url: `https://en.wikivoyage.org/wiki/${encodeURIComponent(b.name.replace(/\s*\(.*\)/, "").trim().replace(/ /g, "_"))}#Get_around`, title: `${b.name}: getting around (Wikivoyage)`, retrievedAt: s.clock() }],
    });
  }
  return out;
}

type Items = AgentOutput<"logistics_officer">["items"];
const wayKey = (s: TripState): string => { const w = wayOf(s); return w ? `${w.source}:${w.in.mode}:${w.in.name}|${w.out.mode}:${w.out.name}` : "none"; };

/**
 * A checklist held to the way the traveler actually goes. Nothing is preset (the traveler decides each item). On a
 * journey with no flight, sentences about flights and airports are taken out, an item that was only about them goes,
 * and the ride between the real terminal and the stay is stated from the same figures the day plan uses.
 */
export function fitChecklist(s: TripState, given: Items): Items {
  let items: Items = given.map((i) => ({ ...i, choice: null }));
  const way = wayOf(s);
  const R = workingRoute(s);
  if (!way || !R || way.source === "none") return items;
  const fit = fitToWay(items, wayFacts(s, way));
  if (fit.removed.length > 0) s.event("logistics.fitted", { removed: fit.removed, mode: way.in.mode });
  items = fit.items;
  if (way.in.mode === "flight" && way.out.mode === "flight") return items;
  const add = (id: string, e: typeof way.in, base: string, toStay: boolean): void => {
    if (e.mode === "flight" || e.mode === "drive" || !e.name || items.some((i) => i.id === id || (i.category === "transport" && i.title.toLowerCase().includes(e.name.toLowerCase())))) return;
    const word = MODE_WORD[e.mode];
    const minutes = e.transferConfirmed && e.transferMin != null ? `about ${e.transferMin} min${e.transferMin > 20 ? " by taxi or a pre-booked car" : " on foot or by a short ride"}` : "transfer time not confirmed";
    items.push({
      id, category: "transport", title: toStay ? `${e.name} to ${base} · ${minutes}` : `${base} to ${e.name} · ${minutes}`,
      detail: `${toStay ? `Your ${word} arrives at ${e.name}${e.timeLocal ? ` at ${e.timeLocal.slice(11, 16)}` : ""}.` : `Your ${word} home leaves from ${e.name}${e.timeLocal ? ` at ${e.timeLocal.slice(11, 16)}` : ""}.`} ${e.transferConfirmed ? `Allow ${e.transferMin} min door to door between the ${e.mode === "ferry" ? "terminal" : "station"} and your stay; agree the fare before you get in.` : `How far ${e.name} is from your stay could not be confirmed: check the distance before you book the ride.`}`,
      deadline: null, cost: null, choices: [], choice: null, sources: [{ url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(e.name)}`, title: `${e.name} on Google Maps`, retrievedAt: s.clock() }],
    });
  };
  const first = R.data.bases[0]?.name ?? "your stay";
  const last = R.data.bases[R.data.bases.length - 1]?.name ?? "your stay";
  add("arrival-transfer", way.in, first, true);
  if (way.out.name !== way.in.name || last !== first) add("departure-transfer", way.out, last, false);
  return items;
}

function onLogistics(s: TripState, task: TaskRec, given: AgentOutput<"logistics_officer">): void {
  const slot = s.slot("logistics");
  if (!isCurrent(task, slot)) return;
  const out = { ...given, items: gettingAround(s, fitChecklist(s, given.items)) };
  s.meta.logisticsWay = wayKey(s);
  const prior = s.slotMeta("logistics").prior;
  const old = s.option(prior?.optionId);
  const sources: Source[] = [];
  for (const it of out.items) for (const src of it.sources) if (!sources.some((x) => x.url === src.url) && sources.length < 8) sources.push(src);
  if (sources.length === 0) sources.push(fallbackSource(s, "Compiled by the Logistics Officer"));
  const title = "Before you go";

  // Tied to the slot: while logistics is speculative (route not chosen) these stay in the queue.
  out.notices.forEach((n) => emitNotice(s, `logistics:${inputsHash({ t: n.title, d: n.detail })}`, n, {}, "logistics"));

  if (slot.status === "stale" && prior && old && old.data.kind === "logistics") {
    // Quiet re-check: keep the traveler's choices, refresh the facts in place.
    const prev = new Map(old.data.items.map((i) => [i.id, i.choice] as const));
    old.data = { kind: "logistics", items: out.items.map((i) => ({ ...i, choice: prev.get(i.id) ?? i.choice })) };
    old.sources = sources;
    for (const c of s.cards) if (c.payload.type === "checklist" && c.state === "answered" && c.payload.optionId === old.id) c.payload.items = old.data.items;
    slot.status = "decided";
    s.slotMeta("logistics").prior = null;
    s.event("decision.restored", { slotId: "logistics", optionId: old.id });
    return;
  }

  clearOptions(s, "logistics", { remove: false, includeChosen: true });
  const opt: OptionRec = {
    id: s.uuid(), slotId: "logistics", role: "best_fit", title, because: null, data: { kind: "logistics", items: out.items }, scores: null, sources,
    status: "proposed", rejection: null, runId: task.runId, srcId: null, ord: Math.max(-1, ...s.options.map((o) => o.ord)) + 1, createdAt: s.clock(),
  };
  s.options.push(opt);
  s.event("options.proposed", { slotId: "logistics", optionIds: [opt.id], agent: task.agent });
  slot.status = "options_ready";
  slot.decision = null;
  buildChecklistCard(s, opt);
}

function onFood(s: TripState, task: TaskRec, out: AgentOutput<"food_scout">): void {
  const slot = s.slot("dining");
  if (!isCurrent(task, slot)) return;
  const prior = s.slotMeta("dining").prior;
  const sources: Source[] = [];
  for (const p of out.picks) for (const src of p.sources) if (!sources.some((x) => x.url === src.url) && sources.length < 8) sources.push(src);
  if (sources.length === 0) sources.push(fallbackSource(s, "Compiled by the Food Scout"));
  const wasStale = slot.status === "stale" && !!prior;
  clearOptions(s, "dining", { remove: false, includeChosen: true });
  const opt: OptionRec = {
    id: s.uuid(), slotId: "dining", role: "best_fit", title: `${out.picks.length} places to eat`, because: out.summary || null, data: { kind: "dining", picks: out.picks, ...(out.pool && out.pool.length > 0 ? { pool: out.pool } : {}), ...(out.signatureDishes && out.signatureDishes.length > 0 ? { signatureDishes: out.signatureDishes } : {}) },
    scores: null, sources, status: "proposed", rejection: null, runId: task.runId, srcId: null, ord: Math.max(-1, ...s.options.map((o) => o.ord)) + 1, createdAt: s.clock(),
  };
  s.options.push(opt);
  s.event("options.proposed", { slotId: "dining", optionIds: [opt.id], agent: task.agent });
  const before = s.option(prior?.optionId);
  const samePlaces = (a: OptionData | undefined, b: OptionData): boolean =>
    !!a && a.kind === "dining" && b.kind === "dining" && a.picks.map((p) => `${p.dayIndex}:${p.meal}:${p.placeId ?? p.name}`).sort().join("|") === b.picks.map((p) => `${p.dayIndex}:${p.meal}:${p.placeId ?? p.name}`).sort().join("|");
  if (wasStale && prior && samePlaces(before?.data, opt.data)) {
    // Days moved under a decided dining list and the same places still fit: refresh it quietly.
    const old = [...s.cards].reverse().find((c) => c.payload.type === "dining" && c.state === "answered");
    if (old && old.payload.type === "dining") { old.payload.optionId = opt.id; old.payload.picks = out.picks; old.payload.summary = diningSummary(opt, out.summary); }
    decide(s, slot, { optionId: opt.id, by: prior.by, reason: prior.reason, quiet: true });
    s.event("decision.restored", { slotId: "dining", optionId: opt.id });
    return;
  }
  slot.status = "options_ready";
  slot.decision = null;
  if (wasStale && prior) {
    // A decided list is never swapped silently: the new one is offered for a yes.
    s.slotMeta("dining").prior = null;
    s.event("slot.reopened", { slotId: "dining", reason: "changed_upstream" });
    buildDiningCard(s, opt, diningSummary(opt, out.summary), { pre: "Your days changed, so I matched the meals to them again. Have a look." });
    return;
  }
  buildDiningCard(s, opt, diningSummary(opt, out.summary));
}

function onCritic(s: TripState, task: TaskRec, out: AgentOutput<"critic">): void {
  const known = new Set(s.slots.map((x) => x.slotId));
  let findings = out.findings.map((f) => Finding.parse(f)).map((f) => (known.has(f.slotId) ? f : { ...f, slotId: task.slotId ?? "review" }));
  if (task.slotId === "days") {
    const opt = s.optionsOf("days").filter((o) => o.status === "proposed").pop();
    if (!opt || opt.data.kind !== "days" || task.key !== criticDaysKey(opt.data.days)) return;
    // Every fix on the days becomes exact operations and is worded from them; a "blocker" the traveler can fix with
    // one tap is a warning (it does not strand the plan), and the plan's own faults are checked in code.
    finishDays(s, heldSeverity(exactFindings(findings, opt.data.days, allActivities(s)), s.clock()));
    return;
  }
  const slot = s.slot("review");
  if (!isCurrent(task, slot)) return;
  // The check may have started before the traveler went through the checklist: what they chose there since wins.
  const checklist = chosenOption(s, "logistics");
  const items = checklist && checklist.data.kind === "logistics" ? checklist.data.items : [];
  const insured = items.some((i) => i.category === "insurance" && (i.choice === "add" || i.choice === "done"));
  const entryDone = items.filter((i) => i.category === "entry").every((i) => i.choice === "done") && items.some((i) => i.category === "entry");
  findings = findings.filter((f) => !(f.id === "insurance-skipped" && insured) && !(f.id === "evisa-pending" && entryDone) && f.id !== "over-budget");
  const chosenDays = chosenOption(s, "days");
  finishReview(s, slot, heldSeverity(chosenDays && chosenDays.data.kind === "days" ? exactFindings(findings, chosenDays.data.days, allActivities(s)) : findings, s.clock()));
}

const TODO = /\b(apply|applied|application|deadline|by (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|before (you|departure|travel)|still to (do|handle|arrange)|not yet (arranged|applied|bought|booked)|pending|remind|e-?visa|visa|insurance|vaccin|permit|passport validity)\b/i;
/**
 * What may stop a plan from locking is decided in code (see faults.ts). A Critic "blocker" is kept only when it is
 * about the plan itself; one that is a to-do with time still to do it (an e-visa to apply for
 * by a date that has not passed, insurance not yet bought), or anything on the checklist, is a warning: it is said
 * plainly and never strands the traveler at the last step.
 */
export function heldSeverity(findings: Finding[], now: string): Finding[] {
  const today = now.slice(0, 10);
  return findings.map((f) => {
    if (f.severity !== "blocker") return f;
    const dates = `${f.title} ${f.detail}`.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
    const overdue = dates.some((d) => d < today) && /\b(deadline|apply|applied|by)\b/i.test(`${f.title} ${f.detail}`);
    const todo = f.slotId === "logistics" || TODO.test(`${f.id} ${f.title}`);
    if (todo && !overdue) return { ...f, severity: "warning" as const };
    return f;
  });
}

/** The review card, from the Critic's findings or (with the final review switched off) from the code checks alone. */
export function finishReview(s: TripState, slot: SlotRec, given: Finding[]): void {
  const findings = given.filter((f) => f.id !== "over-budget");
  const now = currentBudget(s);
  if (now.cap !== null && now.total > now.cap) {
    findings.push(Finding.parse({ id: "over-budget", severity: "warning", slotId: "review", title: `${money(now.total - now.cap)} over budget`, detail: `The plan totals ${money(now.total)} against a cap of ${money(now.cap)}. Stays are the easiest place to save.`, fix: null, sources: [] }));
  }
  s.meta.findings.final = findings;
  slot.status = "options_ready";
  buildReviewCard(s, findings);
  s.event("review.ready", { blockers: findings.filter((f) => f.severity === "blocker").length, warnings: findings.filter((f) => f.severity === "warning").length });
}

function onMemoryKeeper(s: TripState, task: TaskRec, out: AgentOutput<"memory_keeper">): void {
  const p = out.proposals[0];
  if (task.key === s.meta.debrief?.keeperKey) {
    // From the debrief's free text: one more thing to confirm, next to what the three answers already suggested.
    const asked = s.cards.some((c) => c.payload.type === "memory_prompt" && c.payload.key === p?.key && c.state !== "retired");
    if (!p || asked || s.memories.some((m) => m.key === p.key)) return;
    emitCard(s, { type: "memory_prompt", key: p.key, label: p.label, value: p.value }, { state: "shown", meta: { key: `debrief:${p.key}`, from: "debrief" } });
    s.event("memory.proposed", { key: p.key, from: "debrief" });
    return;
  }
  if (!p || s.meta.memoryPrompted || s.memories.some((m) => m.key === p.key)) return;
  s.meta.memoryPrompted = true;
  emitCard(s, { type: "memory_prompt", key: p.key, label: p.label, value: p.value }, { state: "shown" });
}

/* ------------------------------------------------------------------ */
/* Failed tasks (after retries)                                         */
/* ------------------------------------------------------------------ */

export function applyFailure(s: TripState, task: TaskRec, error: string): void {
  s.event("task.failed", { taskId: task.id, agent: task.agent, slotId: task.slotId, error: error.slice(0, 300) });
  switch (task.agent) {
    case "intake": {
      if (s.meta.intakeDone) return;
      // No brief from the model: fall back to asking for the essentials directly.
      s.meta.intakeDone = true;
      s.meta.titleHead = "New trip";
      s.taste = algos.initialTaste(s.memories.map((m) => ({ key: m.key, value: m.value })));
      initGraph(s);
      say(s, "I couldn't quite read that, so a few quick questions and I'll get going.");
      updateBlockers(s);
      return;
    }
    case "concierge":
      say(s, "Sorry, I couldn't work that out. Use the buttons on the card, or try saying it another way.");
      return;
    case "composer": {
      // Either pass failing leaves the plan with plain, true titles rather than no plan.
      const key = task.key.split(":").slice(2).join(":");
      const hash = key.endsWith(NARRATE) ? key.slice(0, -NARRATE.length) : key;
      if (s.meta.days?.hash === hash) applyComposer(s, key, fallbackNarrative(s));
      return;
    }
    case "critic": {
      // A missing second opinion never blocks the journey.
      applyResult(s, task, { findings: [] });
      return;
    }
    case "booking_assistant":
      return onBookingFailed(s, task);
    case "discovery_scout":
    case "memory_keeper":
    case "pack_builder":
      return;
    default: {
      // A monitor price re-check that failed is simply dropped: the plan is as it was.
      if (isMonitorPriceTask(s, task)) return onMonitorPrice(s, task, null);
      const slot = task.slotId ? s.slot(task.slotId) : undefined;
      if (!slot) return;
      if (task.agent === "experience_curator" && task.key.includes(":find:")) {
        // The look-up failed: the refine carries on without it and says so.
        if (s.meta.days?.finding && task.key === taskKey("experience_curator", "days", s.meta.days.finding.key)) applyFound(s, []);
        return;
      }
      if (task.agent === "experience_curator") {
        const R = workingRoute(s);
        if (!R || task.key !== taskKey("experience_curator", "days", curatorKey(s, R.data))) return;
      } else if (!isCurrent(task, slot)) return;
      failSlot(s, slot, task, failureText(s, slot, error));
    }
  }
}

/** Plain words for why research failed, so the notice says what happened and what to do next. */
function failureText(s: TripState, slot: SlotRec, error: string): { title: string; detail: string } {
  const label = s.slotMeta(slot.slotId).label;
  const e = error.toLowerCase();
  const own = slot.kind === "flights" ? " You can also book flights yourself and I'll plan around them." : slot.kind === "stay" ? " You can also bring your own booking." : "";
  if (/refus|declin/.test(e)) return { title: `${label}: the search was declined`, detail: `The research model declined this request, so trying the same thing again is unlikely to help. Reword the trip (or the refinement you added) and try again.${own}` };
  if (/no origin|origin airport|home airport/.test(e)) return { title: `${label}: where are you flying from?`, detail: "Flights cannot be searched without a home airport or city. Set it in the brief and try again." };
  if (/api[_ ]?key|not set|config|unauthori|401|403/.test(e)) return { title: `${label}: research is not available right now`, detail: `The research service is not configured or rejected the request, so nothing was searched. Try again in a moment.${own}` };
  if (/timed out|timeout|no result after/.test(e)) return { title: `${label} research took too long`, detail: `The search ran out of time before it had usable results. Trying again usually works.${own}` };
  if (/already rejected/.test(e)) return { title: `${label}: nothing new to show`, detail: `Everything the search found matched something you already turned down. Try again with a different steer.${own}` };
  if (/invalid output|validation|invalid input/.test(e)) return { title: `${label} research came back unusable`, detail: `The results did not pass the checks every option has to pass, so none are shown. Trying again usually works.${own}` };
  return { title: `${label} research hit a snag`, detail: `The search did not come back with usable results.${own}` };
}

/**
 * A slot's research failed for good (after retries). A decided slot that was only being re-checked keeps its
 * decision with a warning; anything else becomes `failed` with a notice that always offers a way forward.
 */
function failSlot(s: TripState, slot: SlotRec, task: TaskRec, text: { title: string; detail: string; keepDecision?: (o: OptionRec) => boolean }): void {
  const label = s.slotMeta(slot.slotId).label;
  if (slot.status === "stale" && isDecidedOption(s, slot)) {
    const old = s.option(slot.decision?.optionId);
    if (!old || !text.keepDecision || text.keepDecision(old)) {
      // Could not re-check: keep what was decided and say so.
      slot.status = "decided";
      s.slotMeta(slot.slotId).prior = null;
      emitNotice(s, `recheck:${slot.slotId}:${slot.inputsHash}`, { severity: "warning", title: `Couldn't re-check ${label}`, detail: "I kept your earlier pick, but its price and availability are not confirmed for the new plan. Reopen it to look again." });
      return;
    }
    old.status = "expired"; old.role = null;
    slot.decision = null;
    s.slotMeta(slot.slotId).prior = null;
    s.event("slot.reopened", { slotId: slot.slotId, reason: "no_longer_holds" });
  }
  retireSlotCards(s, slot.slotId);
  slot.status = "failed";
  s.event("slot.failed", { slotId: slot.slotId, agent: task.agent });
  // Dining is optional, but a traveler who was promised places to eat is told when there are none: try again, or go without.
  if (!slot.required && slot.kind !== "dining") return;
  const choices = [{ value: "retry", label: "Try again" }];
  const actions: Record<string, unknown> = { retry: { type: "reopen", slotId: slot.slotId } };
  if (slot.kind === "flights" || slot.kind === "stay") {
    choices.push({ value: "own", label: slot.kind === "flights" ? "I'll book flights myself" : "I'll book this stay myself" });
    actions.own = { type: "bring_own", slotId: slot.slotId, details: { note: "Booked by the traveler" } };
  }
  if (slot.kind !== "route") { choices.push({ value: "skip", label: "Skip for now" }); actions.skip = { type: "waive", slotId: slot.slotId }; }
  emitNotice(s, `failed:${slot.slotId}:${slot.inputsHash}:${task.id}:${task.finishedAt ?? ""}`, { severity: "warning", title: text.title, detail: text.detail, choices }, { actions }, slot.slotId);
}

const isDecidedOption = (s: TripState, slot: SlotRec): boolean => !!slot.decision && (slot.decision.optionId == null || s.option(slot.decision.optionId)?.status === "chosen");
