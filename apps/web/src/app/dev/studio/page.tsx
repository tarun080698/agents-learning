import type { Metadata } from "next";
import { GROUND_STAGES } from "@/fixtures/boston";
import type { FixtureScenario } from "@/fixtures/vietnam";
import { DevStudio } from "./DevStudio";

export const metadata: Metadata = { title: "Studio fixture" };

const SCENARIOS: readonly FixtureScenario[] = ["changes", "after", "vibe", "mismatch", "archived", "intake", "reply"];
/** The fixture state a scenario is built on, unless ?state= says otherwise. */
const BASE: Partial<Record<FixtureScenario, "full" | "early" | "done">> = { after: "done", mismatch: "done", archived: "done", intake: "early", reply: "early" };

/**
 * Fixture Studio: no auth, no engine. ?state=full|early|done, ?map=static to skip the live map, ?until=<cardId> to end
 * the feed at one card, ?mock=0 to render as a real-agents trip (no "Demo data" badge), ?research=soft|hard to show the
 * paused-research notice, ?currency=AUD|INR|EUR|GBP|JPY|CAD to show prices in a home currency, ?hesitate=<ms> to send
 * the hesitation signal after that long without input (it is off on fixture pages otherwise), and ?scenario=:
 *   changes  : the engine's notices (tight fit, reopened day plan, failed dining, rate range)
 *   after    : a finished trip: 2 of 3 booked, one monitor notice, the debrief card, a memory prompt
 *   mismatch : a locked trip with a booking confirmation that does not match (three choices), and the Booking sheet
 *   archived : a locked trip that was archived (read-only, with "Restore")
 *   vibe     : the vibe board in place of the duels
 *   intake   : the first second of a trip (the traveler's sentence, the intake at work); reply: the early reply is in
 *
 * Trips that are not made by air have their own fixtures: ?trip=boston (New York to Boston, a family of four, by
 * train, coach or car) with ?stage=ask (dates and the optional budget on one card) | budget (the budget on a card
 * of its own) | plan (every card open: getting there, a day plan with what you do at each stop, dishes to try,
 * getting around) | refined (a change request that could only partly be done) | done (locked); and ?trip=goa
 * (Mumbai to Goa: an overnight train, a sleeper coach and a flight on one card, prices in INR).
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ state?: string; map?: string; until?: string; mock?: string; research?: string; currency?: string; scenario?: string; trip?: string; stage?: string }> }) {
  const sp = await searchParams;
  const scenario = SCENARIOS.find((s) => s === sp.scenario) ?? null;
  const state = sp.state === "early" || sp.state === "done" || sp.state === "full" ? sp.state : ((scenario ? BASE[scenario] : undefined) ?? "full");
  return <DevStudio state={state} mapMode={sp.map === "static" ? "static" : "auto"} until={typeof sp.until === "string" ? sp.until : null} mock={sp.mock !== "0"} research={sp.research === "soft" || sp.research === "hard" ? sp.research : "ok"} currency={typeof sp.currency === "string" ? sp.currency : null} scenario={scenario} trip={sp.trip === "boston" || sp.trip === "goa" ? sp.trip : null} stage={GROUND_STAGES.find((s) => s === sp.stage) ?? "plan"} />;
}
