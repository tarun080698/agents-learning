import { Action, type AgentInput, type AgentOutput } from "@trip/protocol";
import { z } from "zod";
import { structuredCall, userContent, type RunCtx } from "../claude";
import { isIsoDate } from "../shared/dates";
import { SYSTEM } from "./prompt";

const BriefPatch = z.object({
  destination: z.string(), startDate: z.string(), endDate: z.string(), nights: z.number(), adults: z.number(), children: z.number(),
  budgetLevel: z.enum(["low", "mid", "high", "unchanged"]), budgetCapUsd: z.number(), pace: z.enum(["relaxed", "moderate", "packed", "unchanged"]),
  originCity: z.string(), originAirport: z.string(), addInterests: z.array(z.string()), addAvoid: z.array(z.string()), addMustDo: z.array(z.string()), addDietary: z.array(z.string()),
}).describe('Only for edit_brief. "" / -1 / "unchanged" / [] mean no change.');

const WireAction = z.object({
  type: z.enum(["choose", "reject", "refine", "delegate", "express", "edit_brief", "answer", "duel_pick", "discovery", "notice_choice", "checklist_set", "memory_answer", "gate", "accept", "undo", "lock", "explain", "focus", "reopen", "waive", "amend"]),
  slotId: z.string(), optionId: z.string(), cardId: z.string(), text: z.string(), dayIndex: z.number(), choice: z.string(), accept: z.boolean(),
  answers: z.array(z.object({ questionId: z.string(), value: z.string() })),
  briefPatch: BriefPatch,
});
const Wire = z.object({ reply: z.string(), actions: z.array(WireAction) });
type WireAction = z.infer<typeof WireAction>;

function patchOf(p: z.infer<typeof BriefPatch>, brief: AgentInput<"concierge">["brief"]): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (p.destination.trim()) patch.destination = { query: p.destination.trim() };
  const start = isIsoDate(p.startDate) ? p.startDate.slice(0, 10) : null;
  const end = isIsoDate(p.endDate) ? p.endDate.slice(0, 10) : null;
  if (start || end) patch.dates = { ...(start ? { start } : {}), ...(end ? { end } : {}), hint: null };
  if (p.nights >= 1) patch.nights = Math.round(p.nights);
  if (p.adults >= 1 || p.children >= 1) patch.travelers = { adults: p.adults >= 1 ? Math.round(p.adults) : brief.travelers.adults, children: p.children >= 0 ? Math.round(p.children) : brief.travelers.children };
  if (p.budgetLevel !== "unchanged" || p.budgetCapUsd > 0) patch.budget = { ...(p.budgetLevel !== "unchanged" ? { level: p.budgetLevel } : {}), ...(p.budgetCapUsd > 0 ? { cap: Math.round(p.budgetCapUsd) } : {}) };
  if (p.pace !== "unchanged") patch.pace = p.pace;
  if (p.originCity.trim() || p.originAirport.trim()) patch.origin = { city: p.originCity.trim() || null, airport: /^[A-Za-z]{3}$/.test(p.originAirport.trim()) ? p.originAirport.trim().toUpperCase() : null };
  const merge = (current: string[], add: string[]) => [...new Set([...current, ...add.map((s) => s.trim().toLowerCase()).filter(Boolean)])];
  if (p.addInterests.length) patch.interests = merge(brief.interests, p.addInterests);
  const hard: Record<string, string[]> = {};
  if (p.addAvoid.length) hard.avoid = merge(brief.hard.avoid, p.addAvoid);
  if (p.addMustDo.length) hard.mustDo = merge(brief.hard.mustDo, p.addMustDo);
  if (p.addDietary.length) hard.dietary = merge(brief.hard.dietary, p.addDietary);
  if (Object.keys(hard).length) patch.hard = hard;
  return patch;
}

/** Builds a protocol Action from the flat wire action, or null when it is incomplete or refers to ids that are not on screen. */
function toAction(a: WireAction, input: AgentInput<"concierge">): Action | null {
  const slotIds = new Set(input.slots.map((s) => s.slotId));
  const cards = new Map(input.visibleCards.map((c) => [c.cardId, c]));
  const slot = slotIds.has(a.slotId) ? a.slotId : null;
  const card = cards.get(a.cardId) ?? null;
  const optionOnScreen = (slotId: string, optionId: string) => input.visibleCards.some((c) => c.slotId === slotId && c.options.some((o) => o.optionId === optionId));
  let candidate: unknown = null;
  switch (a.type) {
    case "choose":
    case "reject":
      if (slot && optionOnScreen(slot, a.optionId)) candidate = { type: a.type, slotId: slot, optionId: a.optionId, ...(a.text.trim() ? { reason: a.text.trim() } : {}) };
      break;
    case "refine":
      if (slot && a.text.trim()) candidate = { type: "refine", slotId: slot, text: a.text.trim(), ...(slot === "days" && a.dayIndex >= 0 ? { dayIndex: Math.round(a.dayIndex) } : {}) };
      break;
    case "delegate": case "explain": case "focus": case "reopen": case "waive":
      if (slot) candidate = { type: a.type, slotId: slot };
      break;
    case "express": case "undo": case "lock":
      candidate = { type: a.type };
      break;
    case "amend":
      if (a.text.trim()) candidate = { type: "amend", text: a.text.trim() };
      break;
    case "edit_brief": {
      const patch = patchOf(a.briefPatch, input.brief);
      if (Object.keys(patch).length) candidate = { type: "edit_brief", patch, confirmed: false };
      break;
    }
    case "answer":
      if (card && a.answers.length) candidate = { type: "answer", cardId: card.cardId, answers: Object.fromEntries(a.answers.map((x) => [x.questionId, x.value])) };
      break;
    case "duel_pick": case "notice_choice": case "memory_answer":
      if (card && a.choice.trim()) candidate = { type: a.type, cardId: card.cardId, choice: a.choice.trim() };
      break;
    case "checklist_set":
      if (card && a.text.trim() && a.choice.trim()) candidate = { type: "checklist_set", cardId: card.cardId, itemId: a.text.trim(), choice: a.choice.trim() };
      break;
    case "discovery": case "gate":
      if (card) candidate = { type: a.type, cardId: card.cardId, accept: a.accept };
      break;
    case "accept":
      if (card) candidate = { type: "accept", cardId: card.cardId };
      break;
  }
  const parsed = Action.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export async function run(input: AgentInput<"concierge">, ctx: RunCtx): Promise<AgentOutput<"concierge">> {
  ctx.note("reading your message");
  return structuredCall({
    agent: "concierge", run: ctx, system: SYSTEM, wire: Wire, maxTokens: 6_000,
    content: userContent({
      message: input.message, today: input.today,
      brief: { destination: input.brief.destination, dates: input.brief.dates, nights: input.brief.nights, travelers: input.brief.travelers, budget: input.brief.budget, origin: input.brief.origin, pace: input.brief.pace, interests: input.brief.interests, hard: input.brief.hard },
      slots: input.slots, visibleCards: input.visibleCards,
    }),
    toOutput: (w) => ({ reply: w.reply.trim(), actions: w.actions.map((a) => toAction(a, input)).filter((a): a is Action => a !== null).slice(0, 4) }),
  });
}
