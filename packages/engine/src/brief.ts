import { currencyOf, findPack } from "@trip/knowledge";
import { Brief } from "@trip/protocol";
import type { Blocker } from "@trip/protocol";
import { AIRPORTS, cleanPlaceName, reconcileOrigin } from "./airports";
import { addDays, diffDays, fmtRange, monthChips, monthFromHint, todayIso, rangeChips } from "./dates";
import { EngineError } from "./errors";
import { decide, emitCard, isSettled, retireCard, type CardInput } from "./ops";
import type { TripState } from "./state";

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });
/** "US" -> "United States". Falls back to the code itself. */
export function countryName(iso: string): string {
  try {
    return REGION_NAMES.of(iso.toUpperCase()) ?? iso;
  } catch {
    return iso;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Objects merge recursively; arrays and scalars replace; `undefined` is ignored. */
export function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isObj(patch)) return patch === undefined ? base : patch;
  const out: Record<string, unknown> = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) out[k] = deepMerge(out[k], v);
  return out;
}

/**
 * Deterministic clean-up after any brief change: the destination is a clean place name (never a sentence fragment),
 * the origin's city and airport agree (the airport wins), a pack is attached when one exists, and dates and nights
 * are consistent.
 */
export function normalizeBrief(brief: Brief, prefer: "dates" | "nights" = "dates"): Brief {
  const b: Brief = structuredClone(brief);
  if (b.destination) {
    b.destination.query = cleanPlaceName(b.destination.query);
    if (!b.destination.query) b.destination = null;
    else if (!b.destination.packId) {
      let pack: ReturnType<typeof findPack> = null;
      try { pack = findPack(b.destination.query); } catch { pack = null; }
      if (pack) { b.destination.packId = pack.id; b.destination.country = b.destination.country ?? pack.country; }
    }
  }
  if (b.origin) {
    const r = reconcileOrigin(b.origin);
    b.origin = r.airport || r.city ? r : null;
  }
  // Entry rules depend on the passport. Unless the traveler said otherwise, it is the passport of the country they
  // fly from, shown as an assumption they can change.
  const home = b.origin?.airport ? AIRPORTS[b.origin.airport.toUpperCase()]?.country ?? null : null;
  const assumed = b.assumptions.some((x) => x.field === "passportCountry" && x.source === "default");
  if (home && (!b.passportCountry || assumed)) {
    const name = countryName(home);
    b.passportCountry = name;
    b.assumptions = [...b.assumptions.filter((x) => x.field !== "passportCountry"), { field: "passportCountry", label: `${name} passport`, confidence: 0.6, source: "default" }];
  }
  // Amounts are kept in one currency; the traveler's home currency (from where they fly) is only for showing them.
  // The traveler's own choice (including "show it in the trip's currency") is never overwritten.
  if (displayChosen(b)) {
    if (b.budget.displayCurrency === b.budget.currency) b.budget.displayCurrency = null;
  } else {
    const homeCurrency = currencyOf(home);
    b.budget.displayCurrency = homeCurrency && homeCurrency !== b.budget.currency ? homeCurrency : null;
  }
  const d = b.dates;
  if (!d.start) d.end = null;
  else if (d.end && d.end > d.start && (prefer === "dates" || b.nights == null)) b.nights = diffDays(d.start, d.end);
  else if (b.nights != null && b.nights > 0) d.end = addDays(d.start, b.nights);
  else d.end = null;
  return Brief.parse(b);
}

/** True once the traveler has said which currency to show prices in (kept as a stated entry among the assumptions). */
export const displayChosen = (b: Brief): boolean => b.assumptions.some((x) => x.field === DISPLAY_FIELD && x.source === "stated");
const DISPLAY_FIELD = "displayCurrency";

/** The brief without anything that only changes how prices are shown: two briefs equal here plan the same trip. */
export function withoutDisplay(b: Brief): Brief {
  return { ...b, budget: { ...b.budget, displayCurrency: null }, assumptions: b.assumptions.filter((x) => x.field !== DISPLAY_FIELD) };
}

export function mergeBrief(brief: Brief, patch: Record<string, unknown>): Brief {
  const { rawPrompt: _ignored, ...rest } = patch;
  const merged = Brief.safeParse(deepMerge(brief, rest));
  if (!merged.success) throw new EngineError("invalid_brief", "That change does not fit the trip brief.");
  // Naming only a new city (or only a new airport) replaces the other half instead of fighting with it.
  if (isObj(patch.origin) && merged.data.origin) {
    const named = (k: string): boolean => typeof (patch.origin as Record<string, unknown>)[k] === "string" && String((patch.origin as Record<string, unknown>)[k]).trim() !== "";
    if (named("city") && !named("airport")) merged.data.origin.airport = null;
    else if (named("airport") && !named("city")) merged.data.origin.city = null;
  }
  // A display currency in the patch is the traveler's choice: a code, or null for "the trip's own currency, do not guess".
  if (isObj(patch.budget) && Object.prototype.hasOwnProperty.call(patch.budget, DISPLAY_FIELD)) {
    const raw = (patch.budget as Record<string, unknown>)[DISPLAY_FIELD];
    const code = typeof raw === "string" ? raw.trim().toUpperCase() : null;
    if (raw != null && !(code && /^[A-Z]{3}$/.test(code))) throw new EngineError("invalid_brief", "That is not a currency code.");
    const base = merged.data.budget.currency || "USD";
    merged.data.budget.displayCurrency = code && code !== base ? code : null;
    merged.data.assumptions = [...merged.data.assumptions.filter((x) => x.field !== DISPLAY_FIELD), { field: DISPLAY_FIELD, label: `Prices in ${code ?? base}`, confidence: 1, source: "stated" }];
  }
  // A passport the traveler names is stated, not assumed.
  if (typeof patch.passportCountry === "string" && patch.passportCountry.trim()) merged.data.assumptions = merged.data.assumptions.filter((x) => x.field !== "passportCountry");
  const d = isObj(patch.dates) ? patch.dates : null;
  return normalizeBrief(merged.data, d && d.end != null ? "dates" : "nights");
}

/** What still blocks research, in asking order. Computed in code from the brief itself. */
export function computeBlockers(brief: Brief): Blocker[] {
  const out: Blocker[] = [];
  if (!brief.destination?.query) out.push("destination");
  if (!brief.dates.start) out.push("dates");
  if (!(brief.origin?.airport || brief.origin?.city)) out.push("origin");
  if (brief.nights == null || brief.nights <= 0) out.push("nights");
  return out;
}

type AskQuestion = Extract<CardInput, { type: "ask" }>["questions"][number];

function question(b: Blocker, brief: Brief): AskQuestion {
  switch (b) {
    case "dates": {
      // A month the traveler already named leads the chips and the question says so.
      const hinted = monthFromHint(brief.dates.hint, todayIso());
      return { id: "dates", prompt: hinted && brief.dates.hint ? `Which dates in ${brief.dates.hint.replace(/^./, (c) => c.toUpperCase())}?` : "When are you going?", input: "date_range", chips: hinted && monthFromHint(brief.dates.hint, todayIso()) ? rangeChips(monthFromHint(brief.dates.hint, todayIso()) as string, todayIso(), brief.nights) : monthChips(todayIso(), 6, brief.dates.hint) };
    }
    case "origin": return { id: "origin", prompt: "Where are you flying from?", input: "text", chips: [] };
    case "destination": return { id: "destination", prompt: "Where would you like to go?", input: "text", chips: [] };
    case "nights": return { id: "nights", prompt: "How many nights?", input: "chips", chips: [3, 4, 5, 7, 10, 14].map((n) => ({ value: String(n), label: `${n} nights` })) };
  }
}

/** Keeps the brief slot and the ask card in step with what is still missing. */
export function updateBlockers(s: TripState): void {
  const slot = s.slot("brief");
  if (!slot) return;
  const missing = computeBlockers(s.trip.brief);
  const live = s.cards.filter((c) => c.payload.type === "ask" && (c.state === "candidate" || c.state === "shown"));
  if (missing.length === 0) {
    for (const c of live) {
      if (c.state === "candidate") retireCard(s, c);
      else { c.state = "answered"; }
    }
    if (!isSettled(slot)) decide(s, slot, { optionId: null, by: s.actor.kind === "user" ? "user" : "delegated", reason: s.actor.kind === "user" ? null : "Everything needed was in your message.", quiet: true });
    return;
  }
  if (isSettled(slot)) { slot.status = "options_ready"; slot.decision = null; }
  else if (slot.status !== "options_ready") slot.status = "options_ready";
  const asked = new Set(live.flatMap((c) => (c.payload.type === "ask" ? c.payload.questions.filter((q) => q.answer == null).map((q) => q.id) : [])));
  const toAsk = missing.filter((m) => !asked.has(m));
  if (live.length === 0 && toAsk.length > 0) {
    emitCard(s, { type: "ask", title: s.trip.brief.assumptions.length > 0 ? "Assumed · tap to change" : null, assumptions: s.trip.brief.assumptions, questions: toAsk.slice(0, 2).map((b) => question(b, s.trip.brief)) }, { slotId: "brief", score: { readiness: 1, leverage: 1 } });
  }
}

/** "Vietnam · 4 nights" -> "Vietnam · Feb 22–26" once dates are known -> "Central Vietnam · Feb 22–26" once a shape is chosen. */
/** A title that listed several places keeps only those the chosen route goes to ("Rome and Barcelona" with a Barcelona-only route is "Barcelona"). */
export function headForRoute(head: string, baseNames: string[]): string {
  const parts = head.split(/\s*(?:,|&|\band\b)\s*/i).map((p) => p.trim()).filter(Boolean);
  const bases = baseNames.map((b) => b.toLowerCase());
  const reached = parts.filter((p) => bases.some((b) => b.includes(p.toLowerCase()) || p.toLowerCase().includes(b)));
  return parts.length > 1 && reached.length > 0 && reached.length < parts.length ? reached.join(" and ") : head;
}

export function refreshTitle(s: TripState): void {
  let head = s.meta.titleHead;
  if (!head) return;
  const routeSlot = s.slot("route");
  // A decided route that is only being re-checked keeps its name in the title.
  const route = routeSlot && (routeSlot.status === "decided" || routeSlot.status === "locked" || (routeSlot.status === "stale" && routeSlot.decision)) ? s.option(routeSlot.decision?.optionId) : undefined;
  if (route && route.data.kind === "route") {
    // "Central" + "Vietnam" -> "Central Vietnam". Longer or punctuated shape names would make a clumsy title, so they are left out.
    // Asked for "Rome and Barcelona" and chose a route that goes to Barcelona only: the title says Barcelona.
    head = headForRoute(head, route.data.bases.map((b) => b.name));
    const name = route.data.name.trim();
    const short = /^[\p{L}]+(?: [\p{L}]+)?$/u.test(name) && name.length <= 16;
    if (short && !head.toLowerCase().includes(name.toLowerCase())) head = name.toLowerCase().includes(head.toLowerCase()) ? name : `${name} ${head}`;
  }
  const b = s.trip.brief;
  if (b.dates.start && b.dates.end) s.trip.title = `${head} · ${fmtRange(b.dates.start, b.dates.end)}`;
  else if (b.nights != null) s.trip.title = `${head} · ${b.nights} ${b.nights === 1 ? "night" : "nights"}`;
  else s.trip.title = head;
}

const TOP_FIELDS = ["destination", "origin", "dates", "nights", "travelers", "budget", "pace", "interests", "hard", "passportCountry", "assumptions"] as const;

export function changedFields(a: Brief, b: Brief): string[] {
  return TOP_FIELDS.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/** Stores a new brief, records it in the ledger and re-checks blockers. Staleness is resolved by the tick. */
export function applyBrief(s: TripState, next: Brief): string[] {
  const prev = s.trip.brief;
  const fields = changedFields(prev, next);
  if (fields.length === 0) return fields;
  // A field the traveler just set is stated, not assumed: its old chip goes away.
  const stale = (a: Brief["assumptions"][number]): boolean => fields.includes(a.field) && prev.assumptions.some((p) => p.field === a.field && p.label === a.label);
  if (next.assumptions.some(stale)) next = { ...next, assumptions: next.assumptions.filter((a) => !stale(a)) };
  s.trip.brief = next;
  for (const c of s.cards) if (c.payload.type === "ask" && (c.state === "shown" || c.state === "candidate")) c.payload.assumptions = next.assumptions;
  s.event("brief.updated", { fields, dates: next.dates, nights: next.nights });
  refreshTitle(s);
  updateBlockers(s);
  return fields;
}
