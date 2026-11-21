import { budgetSteps, currencyOf, findPack, levelForCap, locatePlace, type TripWhere } from "@trip/knowledge";
import { Brief } from "@trip/protocol";
import type { Blocker } from "@trip/protocol";
import { AIRPORTS, cleanPlaceName, distanceKm, reconcileOrigin } from "./airports";
import { addDays, diffDays, fmtRange, monthChips, monthFromHint, todayIso, rangeChips } from "./dates";
import { EngineError } from "./errors";
import { displayOf } from "./fx";
import { decide, emitCard, isDecided, isSettled, retireCard, type CardInput } from "./ops";
import type { Meta, TripState } from "./state";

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

/* ------------------------------------------------------------------ */
/* The budget question (optional, never a blocker)                      */
/* ------------------------------------------------------------------ */

export const BUDGET_Q = "budget";
export const BUDGET_SKIP = "skip";

/** True when the traveler said what they want to spend: in the request ("on a budget", "$2,000", "luxury"), from memory, or by answering. */
export const budgetStated = (b: Brief): boolean => b.assumptions.some((x) => x.field === "budget" && (x.source === "stated" || x.source === "memory"));

/** How far the trip is and where it goes, as far as the brief says: what the cost model needs. */
export function tripWhere(brief: Brief): TripWhere {
  const origin = brief.origin?.airport ? AIRPORTS[brief.origin.airport.toUpperCase()] ?? null : brief.origin?.city ? locatePlace(brief.origin.city) : null;
  const q = brief.destination?.query ?? "";
  let dest: { lat: number; lng: number; country: string | null } | null = q ? locatePlace(q) : null;
  if (!dest && q) {
    let pack: ReturnType<typeof findPack> = null;
    try { pack = findPack(q); } catch { pack = null; }
    const gate = pack?.airports[0];
    const ap = gate ? AIRPORTS[gate.iata.toUpperCase()] : undefined;
    if (gate) dest = { lat: gate.lat, lng: gate.lng, country: ap?.country ?? null };
  }
  return { km: origin && dest ? distanceKm(origin, dest) : null, country: dest?.country ?? null, children: brief.travelers.children };
}

const SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", INR: "₹", JPY: "¥", AUD: "A$", CAD: "C$", SGD: "S$" };
/** "$1,500", "€1,400", "1,500 CHF". */
export function amountLabel(n: number, currency: string): string {
  const v = Math.round(n).toLocaleString("en-US");
  const sym = SYMBOL[currency.toUpperCase()];
  return sym ? `${sym}${v}` : `${v} ${currency.toUpperCase()}`;
}
/** A converted amount rounded the way a person would say it (two significant figures, three above 10,000). */
const round2 = (n: number): number => {
  if (!(n > 0)) return 0;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(n)) - (n >= 10_000 ? 2 : 1));
  return Math.round(n / mag) * mag;
};

/** The three whole-trip amounts for this trip, in the trip's own currency (USD). */
export function budgetRanges(brief: Brief): { lean: number; mid: number; top: number } {
  return budgetSteps(brief.nights != null && brief.nights > 0 ? brief.nights : 4, brief.travelers.adults, tripWhere(brief));
}

/**
 * The budget question for this trip: three concrete whole-trip ranges computed from distance, nights, party and the
 * destination's cost level, plus "no limit / not sure". Values are in the trip's currency; with a display currency
 * and a rate the labels are written in that currency.
 */
export function budgetQuestion(brief: Brief, fx: Meta["fx"] = null): AskQuestion {
  const r = budgetRanges(brief);
  const d = displayOf(brief.budget, fx ?? null);
  const cur = d ? d.currency : brief.budget.currency || "USD";
  const people = brief.travelers.adults + brief.travelers.children;
  const who = people <= 1 ? "everything included" : `all ${people} travelers`;
  const values = [`under:${r.lean}`, `range:${r.lean}-${r.mid}`, `range:${r.mid}-${r.top}`, BUDGET_SKIP];
  return {
    id: BUDGET_Q,
    prompt: `Roughly what should the whole trip cost, ${who}? (optional, in ${cur})`,
    input: "chips",
    chips: values.map((value) => ({ value, label: budgetChipLabel(value, brief, fx) })),
    answer: null,
  };
}

/** The words on a budget chip, in the currency the traveler sees: "Under $800", "$800–1,500", "No limit / not sure". */
export function budgetChipLabel(value: string, brief: Brief, fx: Meta["fx"] = null): string {
  const d = displayOf(brief.budget, fx ?? null);
  const cur = d ? d.currency : brief.budget.currency || "USD";
  const show = (usd: number): number => (d ? round2(usd * d.rate) : usd);
  const under = /^under:(\d+(?:\.\d+)?)$/.exec(value);
  if (under) return `Under ${amountLabel(show(Number(under[1])), cur)}`;
  const range = /^range:(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(value);
  if (range) return `${amountLabel(show(Number(range[1])), cur)}–${Math.round(show(Number(range[2]))).toLocaleString("en-US")}`;
  return "No limit / not sure";
}

/**
 * Reads a budget answer: a chip ("under:800", "range:800-1500", "skip") or a free amount ("2000", "$2,500", "2k",
 * "€1,800", "1500 eur"). A bare number is in the currency the chips were shown in. Returns the cap in the trip's
 * currency, null for "skip", or undefined when it cannot be read.
 */
export function parseBudgetAnswer(raw: string, brief: Brief, fx: Meta["fx"] = null): { cap: number } | null | undefined {
  const v = raw.trim().toLowerCase();
  if (!v) return undefined;
  if (v === BUDGET_SKIP || /^(no limit|not sure|no idea|none|unsure|don'?t know|whatever|flexible)\b/.test(v)) return null;
  const under = /^under:(\d+(?:\.\d+)?)$/.exec(v);
  if (under) return { cap: Number(under[1]) };
  const range = /^range:(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(v);
  if (range) return { cap: Number(range[2]) };
  const base = (brief.budget.currency || "USD").toUpperCase();
  const d = displayOf(brief.budget, fx ?? null);
  const m = /(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/.exec(v);
  if (!m) return undefined;
  const n = Number((m[1] ?? "").replace(/,/g, "")) * (m[2] ? 1000 : 1);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  // The currency the traveler named, when they named one; otherwise the one the chips were shown in.
  const code = /\b([a-z]{3})\b/.exec(v.replace(/\b(and|for|the|all|max|cap|per|not|but|say)\b/g, ""))?.[1]?.toUpperCase();
  const named = v.includes("€") || /\beuros?\b/.test(v) ? "EUR" : v.includes("£") || /\b(pounds?|quid)\b/.test(v) ? "GBP" : v.includes("₹") || /\brupees?\b/.test(v) ? "INR"
    : v.includes("¥") || /\byen\b/.test(v) ? "JPY" : v.includes("$") || /\b(dollars?|bucks)\b/.test(v) ? "USD" : code && (code === base || code === d?.currency || SYMBOL[code]) ? code : undefined;
  const inCurrency = named ?? d?.currency ?? base;
  let cap = n;
  if (inCurrency !== base) {
    if (!d || d.currency !== inCurrency) return undefined; // a currency there is no rate for
    cap = n / d.rate;
  }
  if (cap < 50) return undefined;
  return { cap: Math.round(cap) };
}

/** The brief patch and the assumption chip for a budget answer; for "skip" only the chip changes (it says it is assumed). */
export function budgetPatch(brief: Brief, answer: { cap: number } | null): { patch: Record<string, unknown>; assumption: Brief["assumptions"][number] } {
  if (!answer) {
    const level = brief.budget.level;
    const word = level === "low" ? "Low" : level === "high" ? "High" : "Mid";
    return { patch: {}, assumption: { field: "budget", label: `${word} budget (assumed)`, confidence: 0.5, source: "default" } };
  }
  const level = levelForCap(answer.cap, brief.nights != null && brief.nights > 0 ? brief.nights : 4, brief.travelers.adults, tripWhere(brief));
  return { patch: { budget: { level, cap: answer.cap } }, assumption: { field: "budget", label: `Under ${amountLabel(answer.cap, brief.budget.currency || "USD")}`, confidence: 1, source: "stated" } };
}

/** Whether the optional budget question should be put now: once per trip, before the route is chosen, and only when the budget is a guess. */
export function wantsBudgetAsk(s: TripState): boolean {
  if (!s.flags["ask.budget"] || s.meta.budgetAsked || s.meta.flags.express) return false;
  if (budgetStated(s.trip.brief) || isDecided(s.slot("route"))) return false;
  return !!s.trip.brief.destination?.query;
}

/** True while a budget question is on the table unanswered: price-led research waits for it rather than being redone. */
export function budgetAskOpen(s: TripState): boolean {
  return s.cards.some((c) => c.payload.type === "ask" && (c.state === "candidate" || c.state === "shown") && c.payload.questions.some((q) => q.id === BUDGET_Q && q.answer == null));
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
  // A card that only asks the (optional) budget stays until it is answered or skipped; it blocks nothing.
  const budgetOnly = (c: (typeof live)[number]): boolean => c.payload.type === "ask" && c.payload.questions.length === 1 && c.payload.questions[0]?.id === BUDGET_Q && c.payload.questions[0]?.answer == null;
  if (missing.length === 0) {
    for (const c of live) {
      if (budgetOnly(c)) continue;
      if (c.state === "candidate") retireCard(s, c);
      else { c.state = "answered"; }
    }
    if (!isSettled(slot)) decide(s, slot, { optionId: null, by: s.actor.kind === "user" ? "user" : "delegated", reason: s.actor.kind === "user" ? null : "Everything needed was in your message.", quiet: true });
    // Nothing else to ask: the budget is the one (optional) question, put before the route card.
    if (wantsBudgetAsk(s) && !live.some(budgetOnly)) {
      s.meta.budgetAsked = true;
      emitCard(s, { type: "ask", title: "One optional question", assumptions: s.trip.brief.assumptions, questions: [budgetQuestion(s.trip.brief, s.meta.fx)] }, { slotId: "brief", score: { readiness: 1, leverage: 1 } });
      s.event("budget.asked", { alone: true });
    }
    return;
  }
  if (isSettled(slot)) { slot.status = "options_ready"; slot.decision = null; }
  else if (slot.status !== "options_ready") slot.status = "options_ready";
  const asked = new Set(live.flatMap((c) => (c.payload.type === "ask" ? c.payload.questions.filter((q) => q.answer == null).map((q) => q.id) : [])));
  const toAsk = missing.filter((m) => !asked.has(m));
  if (live.filter((c) => !budgetOnly(c)).length === 0 && toAsk.length > 0) {
    const questions = toAsk.slice(0, 2).map((b) => question(b, s.trip.brief));
    // Two questions at most. With the origin known the budget rides along with the dates; otherwise it follows on its own card.
    if (questions.length < 2 && !missing.includes("origin") && !missing.includes("destination") && wantsBudgetAsk(s) && !live.some(budgetOnly)) {
      s.meta.budgetAsked = true;
      questions.push(budgetQuestion(s.trip.brief, s.meta.fx));
      s.event("budget.asked", { alone: false });
    }
    emitCard(s, { type: "ask", title: s.trip.brief.assumptions.length > 0 ? "Assumed · tap to change" : null, assumptions: s.trip.brief.assumptions, questions }, { slotId: "brief", score: { readiness: 1, leverage: 1 } });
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
