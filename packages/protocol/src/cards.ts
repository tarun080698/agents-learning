import { z } from "zod";
import { Assumption, BudgetSummary, ChecklistItem, DayPlan, DiningPick, Finding, Source, Trait, UnmetChange } from "./domain";

/**
 * Cards are everything the conversation lane shows. The Director creates them as `candidate`
 * and releases them (`shown`). Answered cards stay in the feed, read-only.
 * The feed = cards with state shown|answered, ordered by shownAt.
 */

const base = { title: z.string().nullable().default(null) };

export const UserMessageCard = z.object({ type: z.literal("user_message"), text: z.string() });
export const MessageCard = z.object({ type: z.literal("message"), text: z.string() }); // Concierge, <= 2 sentences

export const AskCard = z.object({
  type: z.literal("ask"),
  ...base,
  assumptions: z.array(Assumption).default([]), // editable chips shown above the questions
  questions: z.array(z.object({
    id: z.string(), // "dates" | "origin" | "destination" | "nights" | custom
    prompt: z.string(),
    input: z.enum(["chips", "date_range", "text"]),
    chips: z.array(z.object({ value: z.string(), label: z.string() })).default([]),
    answer: z.string().nullable().default(null),
  })).max(2),
});

export const DuelCard = z.object({
  type: z.literal("duel"),
  trait: Trait,
  infoGain: z.number(),
  a: z.object({ label: z.string(), image: z.string().nullable().default(null), delta: z.number() }), // delta applied to trait mean if picked
  b: z.object({ label: z.string(), image: z.string().nullable().default(null), delta: z.number() }),
  picked: z.enum(["a", "b", "skip"]).nullable().default(null),
});

export const OptionsCard = z.object({
  type: z.literal("options"),
  ...base,
  slotId: z.string(),
  optionIds: z.array(z.string()).min(1).max(3), // order: best_fit, best_value, wildcard
  pickId: z.string(), // the recommendation
  because: z.string(),
  refineChips: z.array(z.string()).default([]),
  chosenId: z.string().nullable().default(null),
  delegated: z.boolean().default(false),
});

export const NoticeCard = z.object({
  type: z.literal("notice"),
  severity: z.enum(["info", "warning", "critical"]),
  title: z.string(),
  detail: z.string(),
  choices: z.array(z.object({ value: z.string(), label: z.string() })).default([]),
  choice: z.string().nullable().default(null),
  sources: z.array(Source).default([]),
});

export const DiscoveryCard = z.object({
  type: z.literal("discovery"),
  discoveryId: z.string(),
  title: z.string(),
  detail: z.string(),
  image: z.string().nullable().default(null),
  addLabel: z.string(), // "Add to Day 1"
  accepted: z.boolean().nullable().default(null),
  sources: z.array(Source).default([]),
});

export const DayPlanCard = z.object({
  type: z.literal("day_plan"),
  ...base,
  slotId: z.literal("days"),
  optionId: z.string(),
  days: z.array(DayPlan),
  findings: z.array(Finding).default([]), // Critic notes attached to the plan
  accepted: z.boolean().default(false),
  /** Set when a plan the traveler had already agreed to is shown again because something upstream changed: the days (1-based) that differ and why. */
  reopened: z.object({ days: z.array(z.number()), reason: z.string() }).nullable().optional(),
  /** Optional: changes the traveler asked for that this plan does not have, each with the reason. Shown above the days; the plan is not "done" while any is unacknowledged. */
  unmet: z.array(UnmetChange).optional(),
});

export const DiningCard = z.object({
  type: z.literal("dining"),
  slotId: z.literal("dining"),
  optionId: z.string(),
  picks: z.array(DiningPick),
  summary: z.string(),
  accepted: z.boolean().default(false),
});

export const ChecklistCard = z.object({
  type: z.literal("checklist"),
  slotId: z.literal("logistics"),
  optionId: z.string(),
  items: z.array(ChecklistItem),
  accepted: z.boolean().default(false),
});

export const MemoryPromptCard = z.object({
  type: z.literal("memory_prompt"),
  key: z.string(),
  label: z.string(), // "Remember that you like staying walkable to the center?"
  value: z.unknown(),
  choice: z.enum(["remember", "trip_only"]).nullable().default(null),
});

export const ImpactPreview = z.object({ reopens: z.array(z.string()), rechecks: z.array(z.string()), keeps: z.array(z.string()) }); // slot labels
export type ImpactPreview = z.infer<typeof ImpactPreview>;

export const GateCard = z.object({
  type: z.literal("gate"),
  gate: z.enum(["change_brief", "lock", "amend", "express"]),
  title: z.string(),
  detail: z.string(),
  impact: ImpactPreview.nullable().default(null),
  pendingAction: z.unknown().nullable().default(null), // the action applied on accept
  confirmLabel: z.string(),
  cancelLabel: z.string().default("Cancel"),
  accepted: z.boolean().nullable().default(null),
});

export const ReviewCard = z.object({
  type: z.literal("review"),
  findings: z.array(Finding),
  budget: BudgetSummary,
  canLock: z.boolean(),
  locked: z.boolean().default(false),
});

export const RevealCard = z.object({
  type: z.literal("reveal"),
  title: z.string(),
  subtitle: z.string(),
  version: z.number().int(),
  total: z.number(),
  currency: z.string(),
  shareToken: z.string().nullable().default(null),
});

/** Served once instead of duels when the `duels.style` flag says so: tap the tiles that feel like the trip. */
export const VibeBoardCard = z.object({
  type: z.literal("vibe_board"),
  tiles: z.array(z.object({ id: z.string(), label: z.string(), image: z.string().nullable().default(null), trait: Trait, delta: z.number() })).min(2).max(9),
  picked: z.array(z.string()).nullable().default(null), // null until answered; [] = skipped
});

/** After the trip: three quick questions. The answers become memory proposals, each confirmed with one tap. */
export const DebriefCard = z.object({
  type: z.literal("debrief"),
  title: z.string(),
  activities: z.array(z.object({ id: z.string(), title: z.string() })).default([]), // "best part": pick one
  issueChips: z.array(z.object({ value: z.string(), label: z.string() })).default([]),
  bestId: z.string().nullable().default(null),
  issues: z.array(z.string()).default([]),
  note: z.string().nullable().default(null),
  pace: z.enum(["too_slow", "right", "too_packed"]).nullable().default(null),
  answered: z.boolean().default(false),
});

export const CardPayload = z.discriminatedUnion("type", [
  UserMessageCard, MessageCard, AskCard, DuelCard, OptionsCard, NoticeCard, DiscoveryCard, DayPlanCard,
  DiningCard, ChecklistCard, MemoryPromptCard, GateCard, ReviewCard, RevealCard, VibeBoardCard, DebriefCard,
]);
export type CardPayload = z.infer<typeof CardPayload>;
export type CardType = CardPayload["type"];

export const CardState = z.enum(["candidate", "shown", "answered", "retired"]);
export const Card = z.object({
  id: z.string(),
  tripId: z.string(),
  slotId: z.string().nullable(),
  state: CardState,
  payload: CardPayload,
  score: z.object({ readiness: z.number(), leverage: z.number(), infoGain: z.number(), urgency: z.number() }).partial().default({}),
  shownAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Card = z.infer<typeof Card>;
