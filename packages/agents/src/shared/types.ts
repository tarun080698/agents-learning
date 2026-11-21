import type { AgentId, AgentInput, AgentOutput } from "@trip/protocol";

/** A deterministic mock: pure function of the (schema-parsed) input. `notes` are shown as crew progress. */
export interface MockResult<A extends AgentId> { output: AgentOutput<A>; notes: string[] }
export type MockFn<A extends AgentId> = (input: AgentInput<A>) => MockResult<A>;
