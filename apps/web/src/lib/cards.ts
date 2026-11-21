import type { Card, CardPayload, FlightData, Slot, SlotStatus, TripOption, TripView } from "@trip/protocol";
import { MODE_LABEL, cityOf, journeyMode, operatorOf } from "./travel";

/** True when the card no longer needs anything from the traveler. */
export function isAnswered(card: Card): boolean {
  if (card.state === "answered" || card.state === "retired") return true;
  const p = card.payload;
  switch (p.type) {
    case "user_message":
    case "message":
    case "reveal":
      return true;
    case "ask":
      return p.questions.length > 0 && p.questions.every((q) => q.answer != null);
    case "duel":
      return p.picked != null;
    case "options":
      return p.chosenId != null;
    case "notice":
      return p.choices.length === 0 || p.choice != null;
    case "discovery":
      return p.accepted != null;
    case "day_plan":
    case "dining":
    case "checklist":
      return p.accepted;
    case "memory_prompt":
      return p.choice != null;
    case "gate":
      return p.accepted != null;
    case "review":
      return p.locked;
    case "vibe_board":
      return p.picked != null;
    case "debrief":
      return p.answered;
  }
}

/** Cards that are plain reading (never collapse, never take the keyboard). */
export function isPassive(payload: CardPayload): boolean {
  return payload.type === "user_message" || payload.type === "message" || payload.type === "reveal" || (payload.type === "notice" && payload.choices.length === 0);
}

/** The card that owns the keyboard shortcuts: the newest one still waiting for an answer. */
export function activeCardId(feed: Card[]): string | null {
  for (let i = feed.length - 1; i >= 0; i--) {
    const c = feed[i];
    if (c && !isPassive(c.payload) && !isAnswered(c)) return c.id;
  }
  return null;
}

/**
 * "I couldn't place that confirmation": the engine's answer to a pasted or uploaded confirmation it could not read
 * or match. The Booking list shows the one that arrives after a submit, so the answer is seen where it was asked.
 */
export function unplacedBookingNotices(feed: Card[]): { id: string; title: string; detail: string }[] {
  const out: { id: string; title: string; detail: string }[] = [];
  for (const c of feed) {
    if (c.payload.type === "notice" && /couldn.t place that confirmation/i.test(c.payload.title)) out.push({ id: c.id, title: c.payload.title, detail: c.payload.detail });
  }
  return out;
}

export function slotById(view: TripView, slotId: string | null | undefined): Slot | null {
  if (!slotId) return null;
  return view.slots.find((s) => s.slotId === slotId) ?? null;
}

export function optionsFor(view: TripView, ids: string[]): TripOption[] {
  const out: TripOption[] = [];
  for (const id of ids) {
    const o = view.options[id];
    if (o) out.push(o);
  }
  return out;
}

export const ROLE_LABEL: Record<NonNullable<TripOption["role"]>, string> = {
  best_fit: "Best fit",
  best_value: "Best value",
  wildcard: "Wildcard",
};

export const SLOT_STATUS_LABEL: Record<SlotStatus, string> = {
  empty: "To do",
  researching: "Researching",
  options_ready: "Ready for you",
  decided: "Decided",
  locked: "Locked",
  stale: "Re-checking",
  failed: "Needs attention",
  waived: "Skipped",
};

/**
 * A flight's one-line name. Real research often returns a whole paragraph as `summary`; a title has to stay a
 * title. A short summary is used as it is; otherwise the option's own short label ("1 stop via Seoul · Korean
 * Air"), and failing that one rebuilt from the legs ("1 stop via ICN"). The paragraph becomes the note.
 */
export function flightHeadline(d: FlightData, title?: string | null): string {
  const short = (s: string | null | undefined, max: number): string | null => {
    const t = (s ?? "").trim();
    return t.length > 0 && t.length <= max && !/[.!?]\s/.test(t) ? t : null;
  };
  const fromSummary = short(d.summary, 34);
  if (fromSummary) return fromSummary;
  const fromTitle = short(title, 52);
  if (fromTitle) return fromTitle;
  const leg = d.outbound;
  // A train, a coach, the car or a ferry has no stops to count: it is named by what it is and who runs it.
  const mode = journeyMode(d);
  if (mode !== "flight") return [`${MODE_LABEL[mode]}${leg.overnight ? ", overnight" : ""}`, operatorOf(leg)].filter(Boolean).join(" · ");
  if (leg.stops === 0) return "Nonstop";
  return `${leg.stops} ${leg.stops === 1 ? "stop" : "stops"}${leg.via.length > 0 ? ` via ${leg.via.join(", ")}` : ""}`;
}

/** What is left of a long flight summary once the headline is taken out, or null when there is nothing more to say. */
export function flightNote(d: FlightData, title?: string | null): string | null {
  const s = d.summary.trim();
  const head = flightHeadline(d, title);
  if (!s || s === head) return null;
  const rest = s.toLowerCase().startsWith(head.toLowerCase()) ? s.slice(head.length).replace(/^[\s·,.;:–-]+/, "") : s;
  return rest.length > 0 ? rest.charAt(0).toUpperCase() + rest.slice(1) : null;
}

/** Short human summary of an option, used in collapsed cards and the board. */
export function optionSummary(o: TripOption): string {
  const d = o.data;
  switch (d.kind) {
    case "route":
      return d.bases.map((b) => `${b.name} ${b.nights}N`).join(" + ");
    case "flights":
      // A flight is known by its airports; any other way by the two cities.
      return journeyMode(d) === "flight" ? `${d.outbound.from} ⇄ ${d.outbound.to} · ${flightHeadline(d, o.title)}` : `${cityOf(d.outbound.from)} ⇄ ${cityOf(d.outbound.to)} · ${flightHeadline(d, o.title)}`;
    case "stay":
      return `${d.name} · ${d.area}`;
    case "days":
      return `${d.days.length} days`;
    case "dining":
      return `${d.picks.length} places`;
    case "logistics":
      return `${d.items.length} items`;
  }
}

export function optionPhoto(o: TripOption): string | null {
  return o.data.kind === "stay" ? (o.data.photos[0] ?? null) : null;
}

/* ------------------------------------------------------------------ flights: leaving before the trip starts */

/** How many calendar days before the trip's first day the outbound flight leaves home (0 when it leaves on the day, or is unknown). */
export function leavesDaysBefore(departLocal: string | null | undefined, tripStart: string | null | undefined): number {
  const dep = departLocal?.slice(0, 10);
  const start = tripStart?.slice(0, 10);
  if (!dep || !start || !/^\d{4}-\d{2}-\d{2}$/.test(dep) || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return 0;
  const days = Math.round((Date.parse(`${start}T00:00:00Z`) - Date.parse(`${dep}T00:00:00Z`)) / 86_400_000);
  return Number.isFinite(days) && days > 0 && days <= 3 ? days : 0;
}

/** "Leaves the day before" / "Leaves 2 days before", or null. */
export function leaveNote(daysBefore: number): string | null {
  if (daysBefore <= 0) return null;
  return daysBefore === 1 ? "Leaves the day before" : `Leaves ${daysBefore} days before`;
}

/* ------------------------------------------------------------------ stays: the rate estimate among the facts */

export interface RateRange { low: number; high: number; /** What the estimate rests on, as the scout put it. */ basis: string | null }

/**
 * Stay scouts state how sure a nightly rate is as one of the facts ("Estimated $120-$180 a night, typical for
 * this kind of place in River North on these dates; check the live rate before booking"). That line is pulled
 * out so it can sit with the price, as a range, instead of being cut off at the end of the fact list.
 */
export function splitStayFacts(facts: string[]): { facts: string[]; range: RateRange | null } {
  let range: RateRange | null = null;
  const rest: string[] = [];
  for (const f of facts) {
    const m: RegExpExecArray | null = range ? null : /^Estimated\s+\$\s?([\d,]+)\s*[-–]\s*\$\s?([\d,]+)\s+a night\b[,;:]?\s*(.*)$/i.exec(f.trim());
    const low: number = m ? Number(m[1]?.replace(/,/g, "")) : NaN;
    const high: number = m ? Number(m[2]?.replace(/,/g, "")) : NaN;
    if (m && Number.isFinite(low) && Number.isFinite(high) && low > 0 && high >= low) {
      const basis = (m[3] ?? "").replace(/;?\s*(ask for [^;]*;?\s*and\s+)?check the live rate (before|when) booking\.?$/i, "").replace(/[;,\s]+$/, "").trim();
      range = { low, high, basis: basis ? basis.charAt(0).toUpperCase() + basis.slice(1) : null };
    } else rest.push(f);
  }
  return { facts: rest, range };
}

/* ------------------------------------------------------------------ day plans handed back for another look */

export interface DayPlanReopen {
  /** 1-based day numbers that changed; empty when the plan changed as a whole. */
  days: number[];
  /** What the traveler did that caused it, when the feed shows it ("your new dates", "Stay · Hoi An"). */
  cause: string | null;
}

/**
 * The engine never swaps an agreed day plan silently: when an upstream change moved things, it says so in one
 * line and offers the plan again. This reads that line (and, for the cause, the step answered just before it)
 * so the card can mark exactly which days to look at.
 */
export function dayPlanReopen(feed: Card[], cardId: string): DayPlanReopen | null {
  const at = feed.findIndex((c) => c.id === cardId);
  const card = feed[at];
  if (!card || card.payload.type !== "day_plan" || card.payload.accepted) return null;
  const before = feed[at - 1];
  if (!before || before.payload.type !== "message") return null;
  const m = /^(Day \d+(?: and day \d+)*|The day plan|\d+ days) changed with what you just updated/i.exec(before.payload.text.trim());
  if (!m?.[1]) return null;
  const days = /^Day/i.test(m[1]) ? (m[1].match(/\d+/g) ?? []).map(Number) : [];
  let cause: string | null = null;
  for (let i = at - 2; i >= Math.max(0, at - 9) && cause == null; i--) {
    const p = feed[i]?.payload;
    if (!p) break;
    if (p.type === "gate" && p.accepted) {
      const pending = (p.pendingAction ?? {}) as { type?: unknown; patch?: unknown };
      const patch: Record<string, unknown> = pending.type === "edit_brief" && typeof pending.patch === "object" && pending.patch !== null ? (pending.patch as Record<string, unknown>) : {};
      cause = "dates" in patch || "nights" in patch ? "your new dates" : "origin" in patch ? "your new departure airport" : "travelers" in patch ? "the change in who is travelling" : "the change to your trip details";
    }
    else if (p.type === "options" && (p.chosenId != null || p.delegated)) cause = p.title ? `your choice for ${p.title.split(" · ").slice(0, 2).join(" · ")}` : null;
    else if (p.type === "discovery" && p.accepted) cause = `adding ${p.title}`;
    else if (p.type === "day_plan") break;
  }
  return { days, cause };
}

/* ------------------------------------------------------------------ day plans: what a refine could not do */

/** How the engine opens the line that says which parts of a change request it could not carry out. */
export const REFINE_MISS = /^I could not do all of that:\s*/i;

/**
 * The engine answers a refine it could only partly do with one Concierge line beside the reworked plan. This finds
 * that line for the day plan card `cardId` (just above it, or just below), so the card can say it where the
 * traveler is looking instead of leaving it to be scrolled past.
 */
export function refineMiss(feed: Card[], cardId: string): { text: string; /** Where the line sits relative to the card. */ where: "above" | "below" } | null {
  const at = feed.findIndex((c) => c.id === cardId);
  if (at < 0) return null;
  const read = (c: Card | undefined): string | null | undefined => {
    if (!c || c.payload.type !== "message") return undefined; // not a message: stop looking in this direction
    return REFINE_MISS.test(c.payload.text.trim()) ? c.payload.text.trim().replace(REFINE_MISS, "") : null;
  };
  for (let i = at - 1; i >= Math.max(0, at - 4); i--) { const t = read(feed[i]); if (t === undefined) break; if (t) return { text: t, where: "above" }; }
  for (let i = at + 1; i <= Math.min(feed.length - 1, at + 3); i++) { const t = read(feed[i]); if (t === undefined) break; if (t) return { text: t, where: "below" }; }
  return null;
}
