import type { AgentId } from "@trip/protocol";

export type Effort = "low" | "medium" | "high";
export type ModelId = "claude-opus-5-5" | "claude-sonnet-5-5" | "claude-haiku-5-5";

export interface AgentMeta {
  /** Display name in the crew bar. */
  name: string;
  /** One-line persona (sets judgment and tone). */
  persona: string;
  model: ModelId;
  effort: Effort;
  /** Fast mode (Opus 5.5 only): higher output speed at premium pricing, used on the critical path. */
  fast: boolean;
  /** "adaptive" everywhere except where the first reply waits on a trivial extraction (Haiku accepts "off" at low effort). */
  thinking?: "adaptive" | "off";
  /** Hard wall-clock limit for one run. */
  timeoutMs: number;
  /** Tool names available to the agent (custom tools plus server tools). */
  tools: string[];
  /** Caps for server tools (per run). */
  maxSearches: number;
  maxFetches: number;
  /** Multiplier on MOCK_DELAY_MS for the mock's simulated latency. */
  mockDelayFactor: number;
}

const WEB = ["web_search", "web_fetch"];

/**
 * Defaults. Every agent runs on Haiku unless an override says otherwise. Effort is "low" wherever the traveler is
 * waiting on the answer: at "medium" and "high" Haiku spent most of each run thinking (a Critic run wrote about 5,900
 * tokens and took 27 s, the Curator 17,000 and 81 s), which put a weekend trip at 261 s from prompt to lock. Overrides come from the `agent_settings`
 * table (edited on the /admin page) and are applied with `setAgentOverrides`; read the effective values with
 * `agentConfig(agent)`, never from AGENT_META directly.
 */
export const AGENT_META: Record<AgentId, AgentMeta> = {
  intake: {
    name: "Intake Analyst", persona: "Reads between the lines. Never asks what it can infer.",
    model: "claude-haiku-5-5", effort: "low", fast: false, thinking: "off", timeoutMs: 15_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 0.3,
  },
  concierge: {
    name: "Concierge", persona: "Warm, brief, decisive. Always leads with a pick and a reason.",
    model: "claude-haiku-5-5", effort: "low", fast: true, timeoutMs: 20_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 0.4,
  },
  strategist: {
    name: "Route Strategist", persona: "Thinks in nights, distances and seasons.",
    model: "claude-haiku-5-5", effort: "low", fast: true, timeoutMs: 60_000, tools: ["climate", "web_search"], maxSearches: 2, maxFetches: 0, mockDelayFactor: 1,
  },
  composer: {
    name: "Itinerary Composer", persona: "Choreographer. Clusters by neighborhood, respects jet lag and energy.",
    model: "claude-haiku-5-5", effort: "low", fast: true, timeoutMs: 45_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 1.2,
  },
  flight_scout: {
    name: "Flight Scout", persona: "Fare hunter, allergic to bad layovers.",
    model: "claude-haiku-5-5", effort: "medium", fast: false, timeoutMs: 90_000, tools: ["fx_rate", ...WEB], maxSearches: 6, maxFetches: 2, mockDelayFactor: 2.5,
  },
  stay_scout: {
    name: "Stay Scout", persona: "Picks the neighborhood before the hotel.",
    model: "claude-haiku-5-5", effort: "low", fast: false, timeoutMs: 90_000, tools: ["places_search", "fx_rate", ...WEB], maxSearches: 4, maxFetches: 2, mockDelayFactor: 2,
  },
  experience_curator: {
    name: "Experience Curator", persona: "Local insider. Icons plus a few things guidebooks skip.",
    model: "claude-haiku-5-5", effort: "low", fast: false, timeoutMs: 90_000, tools: ["places_search", "places_details", ...WEB], maxSearches: 4, maxFetches: 2, mockDelayFactor: 1.8,
  },
  food_scout: {
    name: "Food Scout", persona: "Street-food obsessive; dietary rules are hard limits.",
    model: "claude-haiku-5-5", effort: "low", fast: false, timeoutMs: 90_000, tools: ["places_search", ...WEB], maxSearches: 4, maxFetches: 2, mockDelayFactor: 1.8,
  },
  logistics_officer: {
    name: "Logistics Officer", persona: "Checklist brain: visas, health, money, connectivity, safety.",
    model: "claude-haiku-5-5", effort: "low", fast: false, timeoutMs: 90_000, tools: ["climate", "fx_rate", ...WEB], maxSearches: 4, maxFetches: 3, mockDelayFactor: 1.5,
  },
  discovery_scout: {
    name: "Discovery Scout", persona: "The friend who always knows what is on this week.",
    model: "claude-haiku-5-5", effort: "low", fast: false, timeoutMs: 90_000, tools: ["places_search", ...WEB], maxSearches: 4, maxFetches: 2, mockDelayFactor: 1.5,
  },
  critic: {
    name: "Critic", persona: "Red team. Assumes the plan is broken until proven otherwise.",
    model: "claude-haiku-5-5", effort: "low", fast: true, timeoutMs: 60_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 1,
  },
  memory_keeper: {
    name: "Memory Keeper", persona: "Archivist. Never saves a guess silently.",
    model: "claude-haiku-5-5", effort: "low", fast: false, timeoutMs: 15_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 0.3,
  },
  booking_assistant: {
    name: "Booking Assistant", persona: "The closer. Reads a confirmation and says exactly what was booked.",
    model: "claude-haiku-5-5", effort: "low", fast: false, thinking: "off", timeoutMs: 45_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 0.8,
  },
  pack_builder: {
    name: "Pack Builder", persona: "Patient researcher with a fact-checker on its shoulder.",
    model: "claude-haiku-5-5", effort: "medium", fast: false, timeoutMs: 240_000, tools: ["places_search", ...WEB], maxSearches: 10, maxFetches: 6, mockDelayFactor: 2,
  },
};

/** Models an agent may be switched to from the admin page. Opus is deliberately not offered. */
export const ALLOWED_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5"] as const satisfies readonly ModelId[];
export const ALLOWED_EFFORTS = ["low", "medium", "high"] as const satisfies readonly Effort[];
export const MODEL_LABELS: Record<ModelId, string> = {
  "claude-haiku-5-5": "Haiku 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-opus-5-5": "Opus 5.5",
};
/** USD per million tokens (input / output), for the admin page. */
export const MODEL_PRICES: Record<ModelId, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

export interface AgentOverride { model?: ModelId; effort?: Effort }
let overrides: Partial<Record<AgentId, AgentOverride>> = {};

const isAllowedModel = (m: unknown): m is ModelId => (ALLOWED_MODELS as readonly string[]).includes(m as string);
const isEffort = (e: unknown): e is Effort => (ALLOWED_EFFORTS as readonly string[]).includes(e as string);

/** Replaces all overrides. Unknown agents, models outside ALLOWED_MODELS and bad efforts are ignored. */
export function setAgentOverrides(next: Partial<Record<string, { model?: string | null; effort?: string | null }>>): void {
  const clean: Partial<Record<AgentId, AgentOverride>> = {};
  for (const [agent, o] of Object.entries(next)) {
    if (!(agent in AGENT_META) || !o) continue;
    const entry: AgentOverride = {};
    if (isAllowedModel(o.model)) entry.model = o.model;
    if (isEffort(o.effort)) entry.effort = o.effort;
    if (entry.model || entry.effort) clean[agent as AgentId] = entry;
  }
  overrides = clean;
}
export const getAgentOverrides = (): Partial<Record<AgentId, AgentOverride>> => ({ ...overrides });

/** Effective settings for one agent: defaults plus overrides. Fast mode exists on Opus only, so it is off elsewhere. */
export function agentConfig(agent: AgentId): AgentMeta {
  const base = AGENT_META[agent];
  const o = overrides[agent];
  const model = o?.model ?? base.model;
  return { ...base, model, effort: o?.effort ?? base.effort, fast: base.fast && model === "claude-opus-5-5" };
}
