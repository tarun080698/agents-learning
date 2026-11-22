import { z } from "zod";
import { RefineOp } from "./domain";

/** Everything the UI (or the Concierge, on the user's behalf) can ask the engine to do. */
export const Action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("say"), text: z.string().min(1) }), // free text; interpreted by the Concierge
  z.object({ type: z.literal("answer"), cardId: z.string(), answers: z.record(z.string(), z.string()) }), // ask card: questionId -> value
  z.object({ type: z.literal("edit_brief"), patch: z.record(z.string(), z.unknown()), confirmed: z.boolean().default(false) }), // partial Brief (deep-merged)
  z.object({ type: z.literal("duel_pick"), cardId: z.string(), choice: z.enum(["a", "b", "skip"]) }),
  z.object({ type: z.literal("choose"), slotId: z.string(), optionId: z.string(), reason: z.string().optional() }),
  z.object({ type: z.literal("reject"), slotId: z.string(), optionId: z.string(), reason: z.string().optional() }),
  z.object({ type: z.literal("refine"), slotId: z.string(), text: z.string(), dayIndex: z.number().int().optional(), /** Optional: the same request as exact operations (a Critic fix button sends the finding's `fix.ops`). */ ops: z.array(RefineOp).optional() }),
  z.object({ type: z.literal("delegate"), slotId: z.string() }), // "You pick"
  z.object({ type: z.literal("express") }), // "Plan it for me": delegate every open slot
  z.object({ type: z.literal("accept"), cardId: z.string() }), // accept a day_plan / dining / checklist card as-is
  z.object({ type: z.literal("discovery"), cardId: z.string(), accept: z.boolean() }),
  z.object({ type: z.literal("notice_choice"), cardId: z.string(), choice: z.string() }),
  z.object({ type: z.literal("checklist_set"), cardId: z.string(), itemId: z.string(), choice: z.enum(["remind", "add", "skip", "done"]) }),
  z.object({ type: z.literal("memory_answer"), cardId: z.string(), choice: z.enum(["remember", "trip_only"]) }),
  z.object({ type: z.literal("gate"), cardId: z.string(), accept: z.boolean() }),
  z.object({ type: z.literal("reopen"), slotId: z.string(), /** Optional: true once the traveler has seen what reopening touches. */ confirmed: z.boolean().optional() }),
  z.object({ type: z.literal("waive"), slotId: z.string() }),
  z.object({ type: z.literal("bring_own"), slotId: z.string(), details: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal("undo") }),
  z.object({ type: z.literal("lock") }),
  z.object({ type: z.literal("amend"), text: z.string() }),
  z.object({ type: z.literal("focus"), slotId: z.string() }), // "show me hotels first"
  z.object({ type: z.literal("explain"), slotId: z.string() }), // "why this one?"
  /* ---- after the plan (all additive) ---- */
  // A booking confirmation, pasted (`text`) or uploaded (`fileId`); `slotId` / `itemId` say where the traveler dropped it.
  z.object({ type: z.literal("booking_submit"), text: z.string().max(20000).optional(), fileId: z.string().optional(), fileName: z.string().max(200).optional(), slotId: z.string().optional(), itemId: z.string().optional() }),
  z.object({ type: z.literal("booking_mark"), slotId: z.string(), itemId: z.string().optional(), code: z.string().max(80).optional(), provider: z.string().max(120).optional() }), // "Mark as booked"
  z.object({ type: z.literal("booking_resolve"), bookingId: z.string(), choice: z.enum(["attach", "update_plan", "discard"]) }),
  z.object({ type: z.literal("booking_remove"), bookingId: z.string() }),
  z.object({ type: z.literal("archive"), archived: z.boolean().default(true) }),
  z.object({ type: z.literal("debrief_start") }), // "I'm back"
  z.object({ type: z.literal("debrief_answer"), cardId: z.string(), bestId: z.string().nullable().default(null), issues: z.array(z.string()).max(8).default([]), note: z.string().max(600).optional(), pace: z.enum(["too_slow", "right", "too_packed"]) }),
  z.object({ type: z.literal("vibe_pick"), cardId: z.string(), picks: z.array(z.string()).max(9) }),
  z.object({ type: z.literal("hesitate"), cardId: z.string() }), // engagement signal: a long pause on an unanswered card
]);
export type Action = z.infer<typeof Action>;
export type ActionType = Action["type"];
