import type { Action } from "@trip/protocol";

/**
 * Request limits and the per-trip spend guard: the rules, with no I/O. `lib/server/limits.ts` applies them.
 * Everything here is pure so the policy can be unit-tested without a database.
 */
export interface Limits {
  tripsPerHour: number;
  tripsPerDay: number;
  guestTripsPerHour: number;
  actionsPerMinute: number;
  /** Soft cap: past it, a trip takes no more elective research (refine, questions, changes). */
  tripCostCapUsd: number;
  /** Hard stop: past it, nothing that could start an agent is accepted. */
  tripCostHardCapUsd: number;
  enabled: boolean;
}

type Env = Record<string, string | undefined>;

function num(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Defaults: 10 trips an hour and 30 a day per account, 3 an hour for a guest, 120 actions a minute, $6 of
 * research per trip. Outside a production build the request limits are 20 times looser unless set explicitly:
 * a local test suite plays every journey as one seeded user and would otherwise throttle itself.
 * A value set in the environment is used exactly as given, in every mode.
 */
export function readLimits(env: Env = process.env): Limits {
  const cap = num(env.TRIP_COST_CAP_USD, 6);
  const slack = env.NODE_ENV === "production" ? 1 : 20;
  return {
    tripsPerHour: Math.floor(num(env.RATE_TRIPS_PER_HOUR, 10 * slack)),
    tripsPerDay: Math.floor(num(env.RATE_TRIPS_PER_DAY, 30 * slack)),
    guestTripsPerHour: Math.floor(num(env.RATE_GUEST_TRIPS_PER_HOUR, 3 * slack)),
    actionsPerMinute: Math.floor(num(env.RATE_ACTIONS_PER_MIN, 120 * slack)),
    tripCostCapUsd: cap,
    tripCostHardCapUsd: Math.max(cap, num(env.TRIP_COST_HARD_CAP_USD, cap * 2)),
    enabled: env.RATE_LIMITS !== "off",
  };
}

export interface Rule {
  /** Counter name; the window length is part of the key so changing a window starts a fresh counter. */
  bucket: string;
  limit: number;
  windowSec: number;
  /** What the traveler did, for the message: "started 10 trips this hour". */
  what: string;
}

export function tripCreateRules(limits: Limits, isGuest: boolean): Rule[] {
  if (isGuest) return [{ bucket: "trip_create:3600", limit: limits.guestTripsPerHour, windowSec: 3600, what: "this hour as a guest" }];
  return [
    { bucket: "trip_create:3600", limit: limits.tripsPerHour, windowSec: 3600, what: "this hour" },
    { bucket: "trip_create:86400", limit: limits.tripsPerDay, windowSec: 86_400, what: "today" },
  ];
}

export function actionRules(limits: Limits): Rule[] {
  return [{ bucket: "action:60", limit: limits.actionsPerMinute, windowSec: 60, what: "this minute" }];
}

/** Start of the fixed window that `nowMs` falls in, in ms since the epoch. */
export function windowStart(nowMs: number, windowSec: number): number {
  const w = windowSec * 1000;
  return Math.floor(nowMs / w) * w;
}

/** Whole seconds until the window that `nowMs` falls in is over (at least 1). */
export function secondsUntilReset(nowMs: number, windowSec: number): number {
  return Math.max(1, Math.ceil((windowStart(nowMs, windowSec) + windowSec * 1000 - nowMs) / 1000));
}

/** "45 seconds", "12 minutes", "3 hours": how long to wait, rounded up so the promise is kept. */
export function waitText(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return s === 1 ? "1 second" : `${s} seconds`;
  const m = Math.ceil(s / 60);
  if (m < 60) return m === 1 ? "1 minute" : `${m} minutes`;
  const h = Math.ceil(m / 60);
  return h === 1 ? "1 hour" : `${h} hours`;
}

export function tripLimitMessage(rule: Rule, retryAfterSec: number, isGuest: boolean): string {
  const n = rule.limit === 1 ? "1 trip" : `${rule.limit} trips`;
  const tail = isGuest ? " Sign in with an account for a higher limit." : "";
  return `You have started ${n} ${rule.what}, which is the limit. You can start another in ${waitText(retryAfterSec)}.${tail}`;
}

export function actionLimitMessage(retryAfterSec: number): string {
  return `That is a lot of taps in a short time. Give it ${waitText(retryAfterSec)} and carry on; nothing was lost.`;
}

/**
 * How an action relates to paid research:
 *  - "elective": asks for new work that is not needed to finish (refine, a question, a change). Refused past the soft cap.
 *  - "progress": moves the plan forward and may start the next planned step. Refused only past the hard stop.
 *  - "none": never starts an agent (or, for `lock`, is the way out). Always allowed.
 */
export type ResearchKind = "elective" | "progress" | "none";

export function researchKind(action: Action): ResearchKind {
  switch (action.type) {
    case "say": case "refine": case "reject": case "reopen": case "amend": case "edit_brief":
      return "elective";
    case "gate": case "discovery":
      return action.accept ? "elective" : "none";
    case "answer": case "choose": case "delegate": case "express": case "accept": case "duel_pick":
    case "notice_choice": case "bring_own": case "waive": case "memory_answer":
    // A confirmation is read by an agent, a debrief note too; resolving a mismatch may re-check the plan.
    case "booking_submit": case "booking_resolve": case "debrief_answer": case "vibe_pick":
      return "progress";
    case "undo": case "lock": case "focus": case "explain": case "checklist_set":
    case "booking_mark": case "booking_remove": case "archive": case "debrief_start": case "hesitate":
      return "none";
  }
}

export type SpendVerdict = { allowed: true } | { allowed: false; level: "soft" | "hard"; message: string };

export const COST_CAP_SOFT_MESSAGE =
  "This trip has used its research budget, so new searches are paused: refining, changes and questions. Everything so far is saved. You can still choose from what is here, undo, and lock the plan.";
export const COST_CAP_HARD_MESSAGE =
  "This trip has reached its research limit and cannot take more work. Everything so far is saved; lock what you have, or start a new trip to keep exploring.";

export function spendVerdict(action: Action, spentUsd: number, limits: Pick<Limits, "tripCostCapUsd" | "tripCostHardCapUsd">): SpendVerdict {
  const kind = researchKind(action);
  if (kind === "none") return { allowed: true };
  if (spentUsd >= limits.tripCostHardCapUsd) return { allowed: false, level: "hard", message: COST_CAP_HARD_MESSAGE };
  if (kind === "elective" && spentUsd >= limits.tripCostCapUsd) return { allowed: false, level: "soft", message: COST_CAP_SOFT_MESSAGE };
  return { allowed: true };
}

/** Which notice the Studio shows for a trip's spend, if any. */
export function spendLevel(spentUsd: number, limits: Pick<Limits, "tripCostCapUsd" | "tripCostHardCapUsd">): "ok" | "soft" | "hard" {
  if (spentUsd >= limits.tripCostHardCapUsd) return "hard";
  if (spentUsd >= limits.tripCostCapUsd) return "soft";
  return "ok";
}
