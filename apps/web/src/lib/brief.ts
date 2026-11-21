import type { Assumption, Brief } from "@trip/protocol";
import { airportByCode } from "./airports";
import { addDays, dateRange, diffDays, plural } from "./format";

/** The field the engine files the display currency under among a brief's assumptions. */
export const DISPLAY_FIELD = "displayCurrency";

/**
 * The assumption chips with the display currency among them. The engine lists it once the traveler has named one
 * ("Prices in EUR", stated). A currency it took from where they fly from is only on the brief, so that one is
 * added here, as the default it is. Nothing is added when prices show in the trip's own currency.
 */
export function withDisplayAssumption(assumptions: Assumption[], brief: Brief): Assumption[] {
  if (assumptions.some((a) => a.field === DISPLAY_FIELD)) return assumptions;
  const base = brief.budget.currency.toUpperCase();
  const shown = brief.budget.displayCurrency?.toUpperCase();
  if (!shown || shown === base) return assumptions;
  return [...assumptions, { field: DISPLAY_FIELD, label: `Prices in ${shown}`, confidence: 0.6, source: "default" }];
}

/** The `edit_brief` patch for showing prices in `code`: the trip's own currency clears the choice. */
export function displayCurrencyPatch(brief: Brief, code: string): { budget: { displayCurrency: string | null } } {
  const want = code.trim().toUpperCase();
  return { budget: { displayCurrency: want === brief.budget.currency.toUpperCase() ? null : want } };
}

/** The editable part of a brief, as the "Trip details" form holds it. */
export interface BriefDraft {
  originCity: string;
  originAirport: string;
  destination: string;
  start: string | null;
  end: string | null;
  nights: number | null;
  adults: number;
  children: number;
  level: Brief["budget"]["level"];
  cap: string; // as typed; "" = no cap
  /** The currency prices are shown in. The trip's own currency means "no conversion". */
  displayCurrency: string;
  pace: NonNullable<Brief["pace"]> | null;
}

export const BUDGET_LABEL: Record<Brief["budget"]["level"], string> = { low: "Lean budget", mid: "Mid budget", high: "Treat myself" };
export const PACE_LABEL: Record<NonNullable<Brief["pace"]>, string> = { relaxed: "Unhurried", moderate: "Balanced", packed: "See everything" };

export function travelersLabel(adults: number, children: number): string {
  const n = adults + children;
  if (n === 1) return "Solo";
  if (children === 0) return n === 2 ? "Two of us" : plural(n, "traveler");
  return `${plural(adults, "adult")}, ${plural(children, "child", "children")}`;
}

export function draftFromBrief(brief: Brief): BriefDraft {
  return {
    originCity: brief.origin?.city ?? "",
    originAirport: brief.origin?.airport ?? "",
    destination: brief.destination?.query ?? "",
    start: brief.dates.start,
    end: brief.dates.end,
    nights: brief.nights,
    adults: brief.travelers.adults,
    children: brief.travelers.children,
    level: brief.budget.level,
    cap: brief.budget.cap != null ? String(brief.budget.cap) : "",
    displayCurrency: (brief.budget.displayCurrency ?? brief.budget.currency).toUpperCase(),
    pace: brief.pace,
  };
}

/** Keeps the three date fields telling one story while the form is being edited. */
export function withNights(d: BriefDraft, nights: number): BriefDraft {
  const n = Math.min(60, Math.max(1, Math.round(nights)));
  return { ...d, nights: n, end: d.start ? addDays(d.start, n) : d.end };
}
export function withRange(d: BriefDraft, start: string, end: string): BriefDraft {
  return { ...d, start, end, nights: Math.max(1, diffDays(start, end)) };
}

export function parseCap(text: string): number | null | "invalid" {
  const t = text.replace(/[$,\s]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : "invalid";
}

export interface BriefChange {
  /** Partial brief for `edit_brief`: only what actually changed. */
  patch: Record<string, unknown>;
  /** One short line per change, for the save button and the confirmation. */
  summary: string[];
  /** What the assumption chips should read while the engine catches up. */
  assumptions: { field: string; label: string }[];
  problems: string[];
}

/** The smallest `edit_brief` patch that turns `brief` into what the form now says. */
export function briefChange(brief: Brief, d: BriefDraft): BriefChange {
  const patch: Record<string, unknown> = {};
  const summary: string[] = [];
  const assumptions: { field: string; label: string }[] = [];
  const problems: string[] = [];

  const airport = d.originAirport.trim().toUpperCase();
  const city = d.originCity.trim();
  if (airport && !/^[A-Z]{3}$/.test(airport)) problems.push("An airport code is three letters, like JFK.");
  else if (airport !== (brief.origin?.airport ?? "") || city !== (brief.origin?.city ?? "")) {
    if (!airport && !city) problems.push("Say where you are flying from.");
    else {
      const airportChanged = airport !== (brief.origin?.airport ?? "");
      const cityChanged = city !== (brief.origin?.city ?? "");
      let nextAirport: string | null = airport || null;
      let nextCity: string | null = city || null;
      // A new airport brings its own city; a new city lets the engine find its airport.
      if (airportChanged && !cityChanged && airport) nextCity = airportByCode(airport)?.city ?? null;
      if (cityChanged && !airportChanged) nextAirport = null;
      patch.origin = { airport: nextAirport, city: nextCity };
      const label = `From ${nextAirport ?? nextCity}`;
      summary.push(label);
      assumptions.push({ field: "origin", label });
    }
  }

  const dest = d.destination.trim();
  if (dest !== (brief.destination?.query ?? "")) {
    if (!dest) problems.push("Say where you are going.");
    else { patch.destination = { query: dest, country: null, packId: null }; summary.push(`To ${dest}`); }
  }

  const datesChanged = d.start !== brief.dates.start || d.end !== brief.dates.end;
  if (d.start && d.end && d.end <= d.start) problems.push("The trip has to end after it starts.");
  else if (datesChanged && d.start) {
    patch.dates = { start: d.start, end: d.end, hint: null };
    summary.push(dateRange(d.start, d.end));
    assumptions.push({ field: "dates", label: dateRange(d.start, d.end) });
  }
  // With an end date in the patch the engine derives the nights itself; otherwise the count is the change.
  if (d.nights != null && d.nights !== brief.nights && !(patch.dates && d.end)) {
    patch.nights = d.nights;
    summary.push(plural(d.nights, "night"));
    assumptions.push({ field: "nights", label: plural(d.nights, "night") });
  } else if (d.nights != null && d.nights !== brief.nights) {
    summary.push(plural(d.nights, "night"));
  }

  if (d.adults !== brief.travelers.adults || d.children !== brief.travelers.children) {
    if (d.adults < 1) problems.push("At least one adult travels.");
    else {
      patch.travelers = { adults: d.adults, children: d.children };
      const label = travelersLabel(d.adults, d.children);
      summary.push(label);
      assumptions.push({ field: "travelers", label });
    }
  }

  const budget: Record<string, unknown> = {};
  if (d.level !== brief.budget.level) budget.level = d.level;
  const cap = parseCap(d.cap);
  if (cap === "invalid") problems.push("The budget cap should be a number.");
  else if (cap !== brief.budget.cap) budget.cap = cap;
  if (Object.keys(budget).length > 0) {
    summary.push(budget.cap !== undefined ? (cap ? `Cap $${(cap as number).toLocaleString("en-US")}` : "No budget cap") : BUDGET_LABEL[d.level]);
    assumptions.push({ field: "budget", label: BUDGET_LABEL[d.level] });
  }
  // Display only: the amounts themselves stay in the trip's currency, so this never touches a decision.
  const base = brief.budget.currency.toUpperCase();
  const shown = (brief.budget.displayCurrency ?? base).toUpperCase();
  const want = (d.displayCurrency || base).toUpperCase();
  if (!/^[A-Z]{3}$/.test(want)) problems.push("Pick a currency from the list.");
  else if (want !== shown) {
    budget.displayCurrency = want === base ? null : want;
    summary.push(`Prices in ${want}`);
  }
  if (Object.keys(budget).length > 0) patch.budget = budget;

  if (d.pace !== brief.pace && d.pace != null) {
    patch.pace = d.pace;
    summary.push(PACE_LABEL[d.pace]);
    assumptions.push({ field: "pace", label: PACE_LABEL[d.pace] });
  }

  return { patch, summary, assumptions, problems };
}

/** A shallow-per-field merge that mirrors what the engine does, for showing an edit before the engine answers. */
export function previewBrief(brief: Brief, patch: Record<string, unknown>): Brief {
  const next: Brief = structuredClone(brief);
  const obj = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const origin = obj(patch.origin);
  if (origin) {
    const pick = (key: "city" | "airport"): string | null => (key in origin ? (typeof origin[key] === "string" ? (origin[key] as string) : null) : (next.origin?.[key] ?? null));
    next.origin = { city: pick("city"), airport: pick("airport") };
  }
  const dest = obj(patch.destination);
  if (dest && typeof dest.query === "string") next.destination = { query: dest.query, country: null, packId: null };
  const dates = obj(patch.dates);
  if (dates) {
    next.dates = { start: (dates.start as string | null) ?? null, end: (dates.end as string | null) ?? null, hint: null };
    if (next.dates.start && next.dates.end) next.nights = Math.max(1, diffDays(next.dates.start, next.dates.end));
  }
  if (typeof patch.nights === "number") {
    next.nights = patch.nights;
    if (next.dates.start) next.dates.end = addDays(next.dates.start, patch.nights);
  }
  const t = obj(patch.travelers);
  if (t) next.travelers = { adults: typeof t.adults === "number" ? t.adults : next.travelers.adults, children: typeof t.children === "number" ? t.children : next.travelers.children };
  const b = obj(patch.budget);
  if (b) next.budget = { ...next.budget, ...(b.level === "low" || b.level === "mid" || b.level === "high" ? { level: b.level } : {}), ...(b.cap === null || typeof b.cap === "number" ? { cap: b.cap } : {}), ...(b.displayCurrency === null || typeof b.displayCurrency === "string" ? { displayCurrency: b.displayCurrency } : {}) };
  if (patch.pace === "relaxed" || patch.pace === "moderate" || patch.pace === "packed") next.pace = patch.pace;
  return next;
}

/* ------------------------------------------------------------------ the budget question (optional, never a blocker) */

/** The one question a traveler may leave unanswered. */
export const BUDGET_Q = "budget";
export const BUDGET_SKIP = "skip";

/** Questions that never hold the trip up: the card can be sent without them. */
export const isOptionalQuestion = (id: string): boolean => id === BUDGET_Q;

/** The budget prompt without its "(optional, in USD)" tail, and the currency that tail names. */
export function readBudgetPrompt(prompt: string): { question: string; currency: string | null } {
  const m = /\s*\(([^)]*)\)\s*$/.exec(prompt);
  const tail = m?.[1] ?? "";
  const question = (m ? prompt.slice(0, m.index) : prompt).trim();
  return { question: question || prompt, currency: /\bin\s+([A-Za-z]{3})\b/.exec(tail)?.[1]?.toUpperCase() ?? null };
}

/**
 * The cap a budget choice stands for, in the trip's own currency: "under:1700" and "range:900-1700" are both a
 * ceiling of 1,700; "skip" is no ceiling (null). Anything else is not a chip (undefined).
 */
export function capOfChoice(value: string): number | null | undefined {
  const v = value.trim().toLowerCase();
  if (v === BUDGET_SKIP) return null;
  const under = /^under:(\d+(?:\.\d+)?)$/.exec(v);
  if (under) return Number(under[1]);
  const range = /^range:(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(v);
  return range ? Number(range[2]) : undefined;
}

const SYMBOLS: [RegExp, string][] = [[/€|\beuros?\b|\beur\b/i, "EUR"], [/£|\bpounds?\b|\bgbp\b/i, "GBP"], [/₹|\brupees?\b|\binr\b/i, "INR"], [/¥|\byen\b|\bjpy\b/i, "JPY"], [/\$|\bdollars?\b|\busd\b/i, "USD"]];

/**
 * A typed amount ("$2,400", "2.5k", "€1,800") as a cap in the trip's currency, for an edit made outside the question
 * card. A bare number is in the currency prices are shown in. Undefined when it cannot be read with what the page
 * knows (no number, or a currency there is no rate for): the caller then says it in words instead.
 */
export function readAmount(text: string, base: string, display: { currency: string; rate: number } | null | undefined): number | undefined {
  const v = text.trim();
  const m = /(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/i.exec(v);
  if (!m) return undefined;
  const n = Number((m[1] ?? "").replace(/,/g, "")) * (m[2] ? 1000 : 1);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const home = base.toUpperCase();
  const shown = display && display.rate > 0 ? display.currency.toUpperCase() : null;
  const named = SYMBOLS.find(([re]) => re.test(v))?.[1] ?? null;
  const inCurrency = named ?? shown ?? home;
  if (inCurrency === home) return n >= 50 ? Math.round(n) : undefined;
  if (shown && inCurrency === shown && display) { const cap = Math.round(n / display.rate); return cap >= 50 ? cap : undefined; }
  return undefined;
}

/** True when a typed budget has a number in it at all (the engine does the real reading). */
export const looksLikeAmount = (text: string): boolean => /\d/.test(text) || /^(no limit|not sure|skip)\b/i.test(text.trim());

/**
 * The `edit_brief` patch for a new whole-trip cap, with the chip that goes with it: the engine drops the old budget
 * chip when the budget changes, so the new one travels with the change ("Under $2,400", or the assumed level again).
 */
export function budgetCapPatch(brief: Brief, cap: number | null): { patch: Record<string, unknown>; label: string } {
  const currency = brief.budget.currency || "USD";
  const level = brief.budget.level;
  const label = cap != null ? `Under ${formatCap(cap, currency)}` : `${level === "low" ? "Low" : level === "high" ? "High" : "Mid"} budget (assumed)`;
  const assumption: Assumption = { field: BUDGET_Q, label, confidence: cap != null ? 1 : 0.5, source: cap != null ? "stated" : "default" };
  return { patch: { budget: { cap }, assumptions: [...brief.assumptions.filter((a) => a.field !== BUDGET_Q), assumption] }, label };
}

function formatCap(n: number, currency: string): string {
  const sym: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", INR: "₹", JPY: "¥", AUD: "A$", CAD: "C$", SGD: "S$" };
  const v = Math.round(n).toLocaleString("en-US");
  const s = sym[currency.toUpperCase()];
  return s ? `${s}${v}` : `${v} ${currency.toUpperCase()}`;
}

export interface BudgetChoice { value: string; label: string }

/** The whole-trip ranges the engine worked out for this trip, wherever the feed still carries them (newest first). */
export function budgetChoices(feed: { payload: { type: string; questions?: { id: string; chips: BudgetChoice[] }[] } }[]): BudgetChoice[] {
  for (let i = feed.length - 1; i >= 0; i--) {
    const p = feed[i]?.payload;
    if (p?.type !== "ask") continue;
    const q = p.questions?.find((x) => x.id === BUDGET_Q && x.chips.length > 0);
    if (q) return q.chips;
  }
  return [];
}
