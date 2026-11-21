import type { Card, CardPayload, FlightData, Slot, SlotStatus, TripOption, TripView } from "@trip/protocol";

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
      return `${d.outbound.from} ⇄ ${d.outbound.to} · ${flightHeadline(d, o.title)}`;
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
