import { plainStructuredCall, userContent } from "@trip/agents/claude";
import type { AgentRunResult } from "@trip/protocol";
import { z } from "zod";
import { planOf, type CheckResult } from "./checks";
import type { Persona } from "./personas";
import type { JourneyResult } from "./traveler";

/**
 * An experienced travel planner's read of the locked trip. Scores a rubric from 1 to 5 and lists concrete defects
 * with evidence. The judge sees what the traveler would see (the dossier and the conversation), plus the timeline.
 */

const Score = z.number().describe("Integer from 1 (unusable) to 5 (a professional planner would be proud of it)");

export const Verdict = z.object({
  summary: z.string().describe("Two or three sentences: would you hand this plan to this traveler, and why"),
  scores: z.object({
    wouldBook: Score.describe("Would this persona book this trip as it stands"),
    routeLogic: Score.describe("Choice of base(s), nights per base, entry and exit airports, feasibility"),
    flightSanity: Score.describe("Routing, duration, times, airports and fare for this origin and destination"),
    stayQuality: Score.describe("Real, open, well-located, fairly priced stays that suit the party"),
    dayPlan: Score.describe("Realism and pacing: opening hours, travel times, arrival and departure days, meals, energy"),
    food: Score.describe("Relevance of dining picks to the place, the party and any dietary rule"),
    logistics: Score.describe("Correct entry rules for this passport, money, connectivity; nothing irrelevant"),
    value: Score.describe("Believable prices, a total that adds up and fits the stated budget"),
  }),
  defects: z.array(z.object({
    severity: z.enum(["blocker", "major", "minor"]),
    kind: z.enum(["error", "quality", "unverified"]).describe("error: the plan's own text proves a fact or its logic wrong (a wrong date, time or sum; an impossible or contradictory schedule; a meal or a day missing). quality: the plan is correct but could be better (taste, polish, a nicer option, wording). unverified: you suspect something from memory (a venue 'likely closed' that day, a price that 'looks low', a rule you recall differently) but nothing in the plan proves it."),
    area: z.enum(["brief", "route", "flights", "stay", "days", "dining", "logistics", "budget", "pacing", "copy"]),
    title: z.string(),
    evidence: z.string().describe("Quote the exact item, time, place, price or sentence from the plan"),
    fix: z.string().describe("What a correct plan would have instead"),
  })),
});
export type Verdict = z.infer<typeof Verdict>;

const SYSTEM = `You are a senior travel planner with twenty years of building real itineraries. You are reviewing a trip that software planned for a client. Be ruthless and specific: you are the last check before the client pays for flights.

Judge the plan as the client would live it, hour by hour:
- Did the planner understand the request (who, from where, to where, when, how long, constraints)?
- Flights: would a person actually take these? Right airports, believable duration and times for the distance, dates that match the trip, a fare in a normal range. Arrival and departure days must be planned around the real flight times.
- Bases and nights: sensible for the trip length, no wasted transfers, honest about what does not fit.
- Stays: real properties in the right area, suitable for the party, priced believably for that city and season.
- Days: every stop exists and is open at that time and on that weekday (use what you know about real venues); travel times between consecutive stops are realistic; meals are placed; the first day after a long flight is light; the pace suits the client; nothing is scheduled before landing or too close to the flight home.
- Food: places a local would rate, near that day's route, respecting dietary rules strictly.
- Logistics: entry rules must be right for THIS passport and THIS destination (a domestic trip needs no visa, currency or roaming advice); deadlines make sense.
- Money: lines add up, per-person and per-night amounts are scaled correctly, the total suits the budget.
- Copy: nothing left over from another destination, no placeholder or contradictory text.

Severity: "blocker" = the client cannot take this trip as written or would be seriously misled (wrong city, impossible flight, wrong dates, a closed or imaginary venue as a centrepiece, wrong visa rule). "major" is reserved for things a traveler would be harmed or misled by if they followed the plan as written: an item outside its opening hours or days, a schedule that cannot physically be kept, a meal or a whole day missing, a stay in the wrong town, a price or a total off by a large factor, entry or money advice that is wrong or does not apply, a stated request ignored. Everything else is "minor", however much you would have done it differently: a nicer restaurant, a better order of sights, a dinner hour you find early, missing breakfasts, a note you would have added, awkward wording.

Tag every defect with its kind. "error" = the plan's own text proves it: two of its statements contradict each other, its times cannot physically be kept, its sums do not add up, something the plan needs is missing, or it breaks a fact given to you in the input (opening_facts, party, the client's request). "quality" = the plan is correct and usable but could be better. "unverified" = you are going on memory and the plan does not prove it: a venue you think is "likely closed" on that weekday, a price that "looks" too low or too high, a rule you recall differently. If the evidence you would quote contains "likely", "probably", "I recall", "I believe", "may" or "looks", the kind is "unverified". An unverified suspicion is worth reporting, but it is never an error and does not lower wouldBook by itself. A typical-schedule flight time or a labelled price estimate is never an error by itself.

Opening days and hours: opening_facts lists what Google publishes for each scheduled place (openDays are weekdays 0 = Sunday .. 6 = Saturday; null means every day or unknown). Trust it over your memory. A visit on a weekday inside openDays is correct, whatever you recall.

Arithmetic: every cost in the plan is already the total for the whole party (see party.people). A per-person fee of $35 for four travelers correctly appears as 140, and its text says "4 × $35". Do the multiplication before calling a price wrong. A "transfer" line with a cost is a ride and is priced per car or per seat; a stop with cost null and the note "Ticket price not confirmed" has no known ticket price, which is honest, not an error.

wouldBook: 4 means "I would hand this to the client today with at most small edits"; 5 means nothing to change. Give 3 or lower only when at least one error-kind major or a blocker stands.

What the planner knew: only the client's request and the answers the client gave when asked (both are in the input). The profile is background for you. Do not mark the plan down for missing a preference the client never stated; do hold it to what a good planner would assume for that kind of traveler and destination (a first visit to a city includes its unmissable sights). The client in this trial also applied the planner's own suggested fixes and gave one refinement; if a stated request or refinement was ignored, that is a defect.

Money: amounts are kept in US dollars inside the plan. When plan.budget.display is present, the client is shown every amount in that home currency at that rate (for example rupees for a traveler from Mumbai), so dollar figures in the data are not a defect; judge whether the amounts themselves are believable.

Flight times are the airline's typical schedule (there is no live booking feed) and prices are labelled estimates: judge whether they are believable and usable for planning, not whether they are confirmed bookings.

Only report defects you can point to in the plan. Quote the evidence. Do not pad the list and do not invent problems; an excellent plan can have none. The automated check results are given for context: confirm or dismiss them with your own reading, and look hardest for what code cannot check (whether venues are real and open, whether the plan makes sense for this person).

Scores are integers from 1 to 5. Answer with the JSON object only.`;

function trimForJudge(result: JourneyResult): unknown {
  const view = result.view;
  if (!view) return null;
  const plan = planOf(view);
  const optionSources = (slotId: string): string[] => {
    const slot = view.slots.find((s) => s.slotId === slotId);
    const o = slot?.decision?.optionId ? view.options[slot.decision.optionId] : undefined;
    return (o?.sources ?? []).slice(0, 4).map((s) => s.url);
  };
  return {
    title: view.trip.title,
    brief: { ...view.trip.brief, rawPrompt: undefined },
    route: plan.route ? { ...plan.route, traitTags: undefined, sources: optionSources("route") } : null,
    flights: plan.flights ? { ...plan.flights, sources: optionSources("flights") } : null,
    stays: plan.stays.map((s) => ({ ...s, photos: s.photos.length, traitTags: undefined, sources: optionSources(`stay:${s.baseId}`) })),
    days: plan.days.map((d) => ({ ...d, items: d.items.map((i) => ({ type: i.type, title: i.title, start: i.start, end: i.end, travelMinFromPrev: i.travelMinFromPrev, note: i.note, cost: i.cost, lat: i.lat, lng: i.lng })) })),
    dining: plan.dining.map((p) => ({ dayIndex: p.dayIndex, meal: p.meal, name: p.name, dish: p.dish, why: p.why, priceLevel: p.priceLevel, estCost: p.estCost, needsBooking: p.needsBooking, rating: p.rating, lat: p.lat, lng: p.lng })),
    checklist: plan.logistics.map((i) => ({ category: i.category, title: i.title, detail: i.detail, deadline: i.deadline, cost: i.cost, choice: i.choice, sources: i.sources.map((s) => s.url).slice(0, 2) })),
    budget: view.budget,
    packing: result.dossier?.packing ?? [],
    bookingLinks: result.dossier?.bookingLinks.map((l) => l.label) ?? [],
  };
}

export interface OpeningFact { name: string; openDays: number[] | null; openHours: { open: string; close: string } | null }

export async function judgeTrip(persona: Persona, result: JourneyResult, checks: CheckResult[], signal?: AbortSignal, opening: OpeningFact[] = []): Promise<{ verdict: Verdict; usage: AgentRunResult["usage"] }> {
  const conversation = result.cards
    .filter((c) => ["message", "ask", "notice", "options", "discovery", "day_plan", "review", "reveal"].includes(c.type))
    .map((c) => ({ atSeconds: Math.round((c.shownMs ?? c.firstSeenMs) / 1000), type: c.type, slot: c.slotId, text: c.summary.slice(0, 700) }));
  const context = {
    client: { request: persona.prompt, profile: persona.profile, passport: persona.truth.passport, answersGivenWhenAsked: persona.answers, domesticTrip: persona.truth.domestic },
    traveler_actions: result.steps.filter((s) => ["answer", "refine", "delegate", "choose", "notice_choice", "discovery", "accept", "lock", "error", "refused"].includes(s.kind)).map((s) => `${Math.round(s.atMs / 1000)}s ${s.kind}: ${s.detail.slice(0, 300)}`),
    conversation,
    timeline_ms: result.timeline,
    party: result.view ? { adults: result.view.trip.brief.travelers.adults, children: result.view.trip.brief.travelers.children, people: result.view.trip.brief.travelers.adults + result.view.trip.brief.travelers.children } : null,
    opening_facts: opening,
    plan: trimForJudge(result),
    automated_checks_failed: checks.filter((c) => !c.pass).map((c) => ({ id: c.id, severity: c.severity, evidence: c.evidence })),
    locked: result.locked,
    journey_error: result.error,
  };
  const { value, usage } = await plainStructuredCall({ model: (process.env.JUDGE_MODEL === "claude-sonnet-5-5" ? "claude-sonnet-5-5" : "claude-haiku-5-5"), effort: "high", system: SYSTEM, content: userContent(context), schema: Verdict, maxTokens: 12_000, signal });
  const clamp = (n: number): number => Math.max(1, Math.min(5, Math.round(n)));
  const scores = Object.fromEntries(Object.entries(value.scores).map(([k, v]) => [k, clamp(v)])) as Verdict["scores"];
  return { verdict: { ...value, scores }, usage };
}
