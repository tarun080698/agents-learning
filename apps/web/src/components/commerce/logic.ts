import type { GroupShare, GroupSplit, KooleeEventView, PriceLockState, PriceLockView, SettleRequest, SettlementStatus } from "@trip/protocol";

/*
 * The plain logic behind the trip money screens: Price Lock countdowns and states, the Koolee door-to-gate steps, and the
 * group cost split. No React and no imports from the app, so it runs (and is tested) on its own.
 */

/* ------------------------------------------------------------------ Price Lock */

export interface Countdown {
  /** Milliseconds left, never negative. */
  ms: number;
  done: boolean;
  /** "2d 4h", "5h 12m", "42:10". */
  short: string;
  /** "2 days 4 hours left". For a screen reader or a sentence. */
  spoken: string;
  /** Under 12 hours: the screen turns the countdown to the accent colour. */
  urgent: boolean;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const unit = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Time left until `untilIso`, as short text for the screen and a sentence for a screen reader. */
export function countdown(untilIso: string | null | undefined, nowMs: number): Countdown {
  const until = untilIso ? new Date(untilIso).getTime() : Number.NaN;
  if (!Number.isFinite(until)) return { ms: 0, done: true, short: "—", spoken: "No end time", urgent: false };
  const ms = Math.max(0, until - nowMs);
  if (ms === 0) return { ms, done: true, short: "Ended", spoken: "Ended", urgent: false };
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / HOUR);
  const m = Math.floor((ms % HOUR) / MIN);
  const s = Math.floor((ms % MIN) / 1000);
  const urgent = ms < 12 * HOUR;
  if (d >= 1) return { ms, done: false, short: `${d}d ${h}h`, spoken: `${unit(d, "day")} ${unit(h, "hour")} left`, urgent };
  if (h >= 1) return { ms, done: false, short: `${h}h ${String(m).padStart(2, "0")}m`, spoken: `${unit(h, "hour")} ${unit(m, "minute")} left`, urgent };
  const clock = `${m}:${String(s).padStart(2, "0")}`;
  return { ms, done: false, short: clock, spoken: m >= 1 ? `${unit(m, "minute")} left` : "Less than a minute left", urgent };
}

/** How often the countdown needs to redraw: every second only in the last hour. */
export const tickEvery = (ms: number): number => (ms <= HOUR ? 1000 : 15_000);

/**
 * The few moments worth saying aloud: a screen reader hears a change of band, never every tick. `null` while there is
 * more than a day left.
 */
export function announceBand(ms: number): string | null {
  if (ms <= 0) return "Your Price Lock has ended.";
  if (ms <= 10 * MIN) return "Your Price Lock ends in under 10 minutes.";
  if (ms <= HOUR) return "Your Price Lock ends in under an hour.";
  if (ms <= 12 * HOUR) return "Your Price Lock ends in under 12 hours.";
  if (ms <= DAY) return "Your Price Lock ends in under a day.";
  return null;
}

/** The terms, one sentence to a line. The words are not changed. */
export function termsLines(terms: string): string[] {
  return terms.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
}

export type LockKind = "hidden" | "offer" | "pending" | "active" | "used" | "expired";
export interface LockScreen {
  kind: LockKind;
  lock: PriceLockView | null;
  /** An offer is on the table too (a new lock after one ended or was used). */
  canBuy: boolean;
}

/**
 * What the Price Lock card shows. An active lock whose time has passed reads as ended at once, before the worker marks
 * it. A lock already paid is honoured and shown even if Price Lock was switched off since.
 */
export function lockScreen(state: PriceLockState | null, nowMs: number): LockScreen {
  if (!state) return { kind: "hidden", lock: null, canBuy: false };
  const lock = state.lock && state.lock.status !== "cancelled" ? state.lock : null;
  const canBuy = state.enabled && state.quote.available && state.quote.total != null && state.quote.fee != null;
  if (lock) {
    if (lock.status === "active") {
      const end = lock.expiresAt ? new Date(lock.expiresAt).getTime() : Number.NaN;
      if (Number.isFinite(end) && end <= nowMs) return { kind: "expired", lock, canBuy };
      return { kind: "active", lock, canBuy: false };
    }
    if (lock.status === "pending") return { kind: "pending", lock, canBuy: false };
    if (lock.status === "used") return { kind: "used", lock, canBuy };
    if (lock.status === "expired") return { kind: "expired", lock, canBuy };
  }
  if (canBuy) return { kind: "offer", lock: null, canBuy };
  return { kind: "hidden", lock: null, canBuy: false };
}

/** What a lock can still cover, in minor units. */
export const coverLeft = (lock: Pick<PriceLockView, "cover" | "covered">): number => Math.max(0, lock.cover.minor - lock.covered.minor);

/* ------------------------------------------------------------------ Koolee door to gate */

export type KooleePhase = "none" | "scheduled" | "in_progress" | "done" | "cancelled" | "refunded";
export type KooleeStepKey = "booked" | "picked_up" | "at_airport" | "dropped";
export type KooleeStepState = "done" | "current" | "upcoming" | "stopped";

export interface KooleeStep {
  key: KooleeStepKey;
  label: string;
  /** What this step means, shown while it has not happened. */
  hint: string;
  state: KooleeStepState;
  /** When Koolee reported it. Null for a step passed over (an event never arrived) or not reached. */
  at: string | null;
}

export interface KooleeProgress {
  phase: KooleePhase;
  steps: KooleeStep[];
  headline: string;
  /** The latest event, as one line (Koolee's own sentence). */
  detail: string | null;
  bookingRef: string | null;
  /** The pickup is under way: look again now and then. */
  live: boolean;
  /** Any event came from the development simulator. */
  simulated: boolean;
  /** Time of the latest event. */
  updatedAt: string | null;
}

const STEP_OF: Partial<Record<KooleeEventView["type"], number>> = { pickup_scheduled: 0, picked_up: 1, at_airport: 2, checked_in: 3 };
const TERMINAL = new Set<KooleeEventView["type"]>(["cancelled", "refunded"]);

const AIRPORT_NAME: Record<string, string> = { JFK: "JFK", LGA: "LaGuardia", EWR: "Newark" };

const STEPS: { key: KooleeStepKey; label: string; hint: (airport: string) => string }[] = [
  { key: "booked", label: "Pickup booked", hint: (): string => "Koolee has your booking and a pickup time." },
  { key: "picked_up", label: "Picked up at your door", hint: () => "A courier collects your bags." },
  { key: "at_airport", label: "At the airport", hint: (a) => `Your bags reach ${a}.` },
  { key: "dropped", label: "Dropped at the airline counter", hint: () => "Checked in with the airline, ready to fly." },
];

/**
 * The door-to-gate steps from what Koolee has reported. Events may arrive late or out of order: a later event marks the
 * earlier steps as done even when theirs never came. A cancel or refund stops the line; a new booking after it starts a
 * fresh one.
 */
export function kooleeProgress(timeline: readonly KooleeEventView[], airport?: string | null): KooleeProgress {
  const place = airport ? AIRPORT_NAME[airport.toUpperCase()] ?? airport : "the airport";
  const asc = timeline
    .map((e, i) => ({ e, i, t: new Date(e.at).getTime() }))
    // Oldest first; the API lists newest first, so a tie keeps the later list position as the older event.
    .sort((a, b) => (a.t - b.t) || (b.i - a.i))
    .map((x) => x.e);
  const latest = asc[asc.length - 1] ?? null;
  const bookingRef = [...asc].reverse().find((e) => e.bookingRef)?.bookingRef ?? null;
  const simulated = asc.some((e) => e.id.startsWith("dev_"));

  let run = 0;
  while (run < asc.length && TERMINAL.has(asc[asc.length - 1 - run]!.type)) run += 1;
  const stopped = latest != null && run > 0;
  const before = asc.slice(0, asc.length - run);
  let from = 0;
  for (let i = before.length - 1; i >= 0; i -= 1) if (TERMINAL.has(before[i]!.type)) { from = i + 1; break; }
  const chain = before.slice(from);

  let reached = -1;
  const at: (string | null)[] = [null, null, null, null];
  for (const e of chain) {
    const n = STEP_OF[e.type];
    if (n == null) continue;
    reached = Math.max(reached, n);
    at[n] = e.at;
  }

  const phase: KooleePhase = latest == null ? "none"
    : stopped ? (latest.type === "refunded" ? "refunded" : "cancelled")
    : reached >= 3 ? "done" : reached >= 1 ? "in_progress" : "scheduled";

  const steps: KooleeStep[] = STEPS.map((s, i) => ({
    key: s.key,
    label: s.label,
    hint: s.hint(place),
    at: at[i] ?? null,
    state: i <= reached ? "done" : stopped ? "stopped" : i === reached + 1 ? "current" : "upcoming",
  }));

  const headline = ((): string => {
    switch (phase) {
      case "none": return "Not booked yet";
      case "scheduled": return "Pickup booked";
      case "in_progress": return reached >= 2 ? `Your bags are at ${place}` : "Koolee has your bags";
      case "done": return "Dropped at the airline counter";
      case "cancelled": return "Pickup cancelled";
      case "refunded": return "Pickup refunded";
    }
  })();

  return {
    phase, steps, headline, detail: latest?.text ?? null, bookingRef, simulated,
    live: phase === "scheduled" || phase === "in_progress", updatedAt: latest?.at ?? null,
  };
}

/** A time Koolee reported, in New York time (where the pickup happens): "Thu, Jan 29 · 6:15 PM ET". */
export function kooleeTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/New_York" }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(d);
  return `${day} · ${time} ET`;
}

/* ------------------------------------------------------------------ group cost split */

export interface SplitSummary {
  /** Travelers who owe the organizer something (members with a share that is not void). */
  members: number;
  owed: number;
  /** Said paid, waiting for the organizer. */
  waiting: number;
  /** Confirmed or let go. */
  settled: number;
  /** Every share is void: the booking was cancelled. */
  cancelled: boolean;
  /** Nothing is left to settle. */
  complete: boolean;
  /** Still owed to the organizer, in minor units (the API's own figure). */
  outstandingMinor: number;
  /** Confirmed so far, in minor units. */
  confirmedMinor: number;
  yourShare: GroupShare | null;
  organizer: GroupShare | null;
}

export function splitSummary(split: GroupSplit): SplitSummary {
  const live = split.shares.filter((s) => s.status !== "void");
  const members = live.filter((s) => s.role === "member");
  const count = (st: SettlementStatus) => members.filter((s) => s.status === st).length;
  const owed = count("owed");
  const waiting = count("marked_paid");
  const settled = count("confirmed") + count("waived");
  return {
    members: members.length,
    owed, waiting, settled,
    cancelled: split.shares.length > 0 && live.length === 0,
    complete: members.length > 0 && owed + waiting === 0,
    outstandingMinor: split.outstanding.minor,
    confirmedMinor: members.filter((s) => s.status === "confirmed").reduce((n, s) => n + s.amount.minor, 0),
    yourShare: split.shares.find((s) => s.userId === split.you.userId) ?? null,
    organizer: split.shares.find((s) => s.role === "organizer") ?? null,
  };
}

export interface ShareAction {
  action: SettleRequest["action"];
  /** The member the action is for. */
  userId: string;
  label: string;
  /** primary: the one expected next step. quiet: an undo or a side step. */
  tone: "primary" | "quiet";
  /** Letting a share go asks first. */
  confirm?: boolean;
}

/** What the viewer may do to a share, in the order to show it. */
export function shareActions(split: Pick<GroupSplit, "you">, share: GroupShare, organizerName: string): ShareAction[] {
  if (share.role !== "member" || share.status === "void") return [];
  const isYou = share.userId === split.you.userId;
  if (split.you.role === "member") {
    if (!isYou) return [];
    if (share.status === "owed") return [{ action: "paid", userId: share.userId, label: `I paid ${organizerName}`, tone: "primary" }];
    if (share.status === "marked_paid") return [{ action: "unpaid", userId: share.userId, label: "I haven't paid yet", tone: "quiet" }];
    return [];
  }
  if (share.status === "owed") {
    return [
      { action: "confirm", userId: share.userId, label: "Mark as received", tone: "primary" },
      { action: "waive", userId: share.userId, label: "Let it go", tone: "quiet", confirm: true },
    ];
  }
  if (share.status === "marked_paid") {
    return [
      { action: "confirm", userId: share.userId, label: "Confirm received", tone: "primary" },
      { action: "reopen", userId: share.userId, label: "Not received", tone: "quiet" },
    ];
  }
  return [{ action: "reopen", userId: share.userId, label: "Reopen", tone: "quiet" }];
}

export const SHARE_LABEL: Record<SettlementStatus, string> = {
  organizer: "Paid the bill",
  owed: "Owes",
  marked_paid: "Says paid",
  confirmed: "Settled",
  waived: "Let go",
  void: "Cancelled",
};

export type ShareTone = "neutral" | "ok" | "warn" | "bad" | "info" | "accent";
export const SHARE_TONE: Record<SettlementStatus, ShareTone> = {
  organizer: "neutral", owed: "warn", marked_paid: "info", confirmed: "ok", waived: "neutral", void: "neutral",
};

/** The first name, or the handle, or a plain word: shares can come back without a profile name. */
export function shareName(s: Pick<GroupShare, "name" | "handle">): string {
  const n = s.name?.trim();
  if (n) return n;
  const h = s.handle?.trim();
  return h ? `@${h}` : "A traveler";
}
export const firstName = (s: Pick<GroupShare, "name" | "handle">): string => shareName(s).split(/\s+/)[0]!;
