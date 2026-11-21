import { AGENT_IO, type AgentId, type AgentInput, type AgentOutput, type AgentRunContext, type AgentRunResult } from "@trip/protocol";
import { makeRunCtx, meterToUsage, withRunTools, type RunCtx } from "./claude";
import { run as booking_assistant } from "./booking_assistant/run";
import { run as composer } from "./composer/run";
import { run as concierge } from "./concierge/run";
import { run as critic } from "./critic/run";
import { run as discovery_scout } from "./discovery_scout/run";
import { AgentOutputError, attachUsage } from "./errors";
import { run as experience_curator } from "./experience_curator/run";
import { run as flight_scout } from "./flight_scout/run";
import { run as food_scout } from "./food_scout/run";
import { run as intake } from "./intake/run";
import { run as logistics_officer } from "./logistics_officer/run";
import { run as memory_keeper } from "./memory_keeper/run";
import { run as pack_builder } from "./pack_builder/run";
import { run as stay_scout } from "./stay_scout/run";
import { run as strategist } from "./strategist/run";

type Runner<A extends AgentId> = (input: AgentInput<A>, ctx: RunCtx) => Promise<AgentOutput<A>>;

const RUNNERS: { [A in AgentId]: Runner<A> } = {
  intake, concierge, strategist, composer, flight_scout, stay_scout, experience_curator, food_scout,
  logistics_officer, discovery_scout, critic, memory_keeper, pack_builder, booking_assistant,
};

/** Runs an agent against the Claude API. `input` has already been parsed with AGENT_IO[agent].in; the caller owns the timeout. */
export async function runReal<A extends AgentId>(agent: A, input: unknown, ctx: AgentRunContext): Promise<AgentRunResult> {
  const signal = ctx.signal ?? new AbortController().signal;
  const run = makeRunCtx(agent, signal, ctx.onProgress);
  const runner = RUNNERS[agent] as Runner<AgentId>;
  // Tool calls made anywhere in the run (pre-fetches and the model's own) are counted on the run's meter.
  try {
    const output = await withRunTools(run, () => runner(input as never, run));
    const parsed = AGENT_IO[agent].out.safeParse(output);
    if (!parsed.success) throw new AgentOutputError(agent, parsed.error.message.slice(0, 600));
    return { output: parsed.data, usage: meterToUsage(run.meter) };
  } catch (error) {
    // A failed run still spent tokens and searches: the error carries what the meter had counted.
    attachUsage(error, meterToUsage(run.meter));
    throw error;
  }
}
