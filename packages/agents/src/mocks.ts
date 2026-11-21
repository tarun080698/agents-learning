import { AGENT_IO, type AgentId, type AgentRunContext, type AgentRunResult } from "@trip/protocol";
import { mock as booking_assistant } from "./booking_assistant/mock";
import { mock as composer } from "./composer/mock";
import { mock as concierge } from "./concierge/mock";
import { mock as critic } from "./critic/mock";
import { mock as discovery_scout } from "./discovery_scout/mock";
import { AgentOutputError } from "./errors";
import { mock as experience_curator } from "./experience_curator/mock";
import { mock as flight_scout } from "./flight_scout/mock";
import { mock as food_scout } from "./food_scout/mock";
import { mock as intake } from "./intake/mock";
import { mock as logistics_officer } from "./logistics_officer/mock";
import { mock as memory_keeper } from "./memory_keeper/mock";
import { mock as pack_builder } from "./pack_builder/mock";
import { mockPause } from "./shared/mock";
import type { MockFn } from "./shared/types";
import { mock as stay_scout } from "./stay_scout/mock";
import { mock as strategist } from "./strategist/mock";

export const MOCKS: { [A in AgentId]: MockFn<A> } = {
  intake, concierge, strategist, composer, flight_scout, stay_scout, experience_curator, food_scout,
  logistics_officer, discovery_scout, critic, memory_keeper, pack_builder, booking_assistant,
};

export const MOCK_USAGE = (): AgentRunResult["usage"] => ({ model: "mock", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, searches: 0, apiCalls: 0, usd: 0 });

/** Runs the deterministic mock for an agent: no network, simulated latency, 2-3 progress notes, schema-valid output. */
export async function runMock<A extends AgentId>(agent: A, input: unknown, ctx: AgentRunContext): Promise<AgentRunResult> {
  const fn = MOCKS[agent] as MockFn<AgentId>;
  const { output, notes } = fn(input as never);
  const parsed = AGENT_IO[agent].out.safeParse(output);
  if (!parsed.success) throw new AgentOutputError(agent, parsed.error.message.slice(0, 400));
  await mockPause(agent, JSON.stringify(input).slice(0, 2000), notes.slice(0, 3), ctx);
  return { output: parsed.data, usage: MOCK_USAGE() };
}
