import type { Card } from "@trip/protocol";
import { dayPlanReopen } from "./cards";

/** A day plan handed back after it was agreed: which days to look at, and the words that follow "changed". */
export interface ReopenNote {
  /** 1-based day numbers that changed, in order; empty when the plan changed as a whole. */
  days: number[];
  /** "after your choice for Stays · Da Nang", "after something earlier in the trip changed". */
  why: string;
}

/** The engine's reason codes, as the clause that follows "changed". */
const REASON: Record<string, string> = {
  changed_upstream: "after something earlier in the trip changed",
  no_longer_holds: "after a choice it was built on stopped holding",
  recheck_failed: "after a re-check did not pass",
  user: "after you asked for a change",
};

/**
 * What the traveler did just before the plan came back, when the feed shows it: the step answered most recently
 * above the card. Looks at what the cards are, never at what the Concierge wrote.
 */
export function reopenCause(feed: Card[], cardId: string): string | null {
  const at = feed.findIndex((c) => c.id === cardId);
  for (let i = at - 1; i >= Math.max(0, at - 9); i--) {
    const p = feed[i]?.payload;
    if (!p || p.type === "day_plan") break;
    if (p.type === "gate" && p.accepted) {
      const pending = (p.pendingAction ?? {}) as { type?: unknown; patch?: unknown };
      const patch: Record<string, unknown> = pending.type === "edit_brief" && typeof pending.patch === "object" && pending.patch !== null ? (pending.patch as Record<string, unknown>) : {};
      return "dates" in patch || "nights" in patch ? "your new dates" : "origin" in patch ? "your new departure airport" : "travelers" in patch ? "the change in who is travelling" : "the change to your trip details";
    }
    if (p.type === "options" && (p.chosenId != null || p.delegated)) return p.title ? `your choice for ${p.title.split(" · ").slice(0, 2).join(" · ")}` : null;
    if (p.type === "discovery" && p.accepted) return `adding ${p.title}`;
  }
  return null;
}

/**
 * Which days changed and why, for the day plan card `cardId`. The card's own `reopened` field decides it (the days,
 * and a reason code); the feed only adds the specific cause when it shows one. A card without the field (written
 * before the engine sent it) falls back to the line the Concierge said just above it.
 */
export function reopenNote(reopened: { days: number[]; reason: string } | null | undefined, feed: Card[], cardId: string): ReopenNote | null {
  if (reopened) {
    const days = [...new Set(reopened.days.filter((n) => Number.isInteger(n) && n >= 1))].sort((a, b) => a - b);
    const cause = reopenCause(feed, cardId);
    const said = reopened.reason.trim().replace(/[.\s]+$/, "");
    // A reason that is a sentence rather than a code is shown as written.
    return { days, why: cause ? `after ${cause}` : REASON[said] ?? (/\s/.test(said) ? `(${said})` : "after your last update") };
  }
  const parsed = dayPlanReopen(feed, cardId);
  return parsed ? { days: parsed.days, why: `after ${parsed.cause ?? "your last update"}` } : null;
}
