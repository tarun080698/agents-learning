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

export const AGENT_META: Record<AgentId, AgentMeta> = {
  intake: {
    name: "Intake Analyst", persona: "Reads between the lines. Never asks what it can infer.",
    model: "claude-haiku-5-5", effort: "low", fast: false, thinking: "off", timeoutMs: 15_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 0.3,
  },
  concierge: {
    name: "Concierge", persona: "Warm, brief, decisive. Always leads with a pick and a reason.",
    model: "claude-opus-5-5", effort: "low", fast: true, timeoutMs: 20_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 0.4,
  },
  strategist: {
    name: "Route Strategist", persona: "Thinks in nights, distances and seasons.",
    model: "claude-opus-5-5", effort: "high", fast: true, timeoutMs: 45_000, tools: ["places_search", "climate", "web_search"], maxSearches: 2, maxFetches: 0, mockDelayFactor: 1,
  },
  composer: {
    name: "Itinerary Composer", persona: "Choreographer. Clusters by neighborhood, respects jet lag and energy.",
    model: "claude-opus-5-5", effort: "medium", fast: true, timeoutMs: 45_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 1.2,
  },
  flight_scout: {
    name: "Flight Scout", persona: "Fare hunter, allergic to bad layovers.",
    model: "claude-sonnet-5-5", effort: "medium", fast: false, timeoutMs: 90_000, tools: ["fx_rate", ...WEB], maxSearches: 6, maxFetches: 2, mockDelayFactor: 2.5,
  },
  stay_scout: {
    name: "Stay Scout", persona: "Picks the neighborhood before the hotel.",
    model: "claude-sonnet-5-5", effort: "medium", fast: false, timeoutMs: 90_000, tools: ["places_search", "fx_rate", ...WEB], maxSearches: 4, maxFetches: 2, mockDelayFactor: 2,
  },
  experience_curator: {
    name: "Experience Curator", persona: "Local insider. Icons plus a few things guidebooks skip.",
    model: "claude-sonnet-5-5", effort: "medium", fast: false, timeoutMs: 90_000, tools: ["places_search", "places_details", ...WEB], maxSearches: 4, maxFetches: 2, mockDelayFactor: 1.8,
  },
  food_scout: {
    name: "Food Scout", persona: "Street-food obsessive; dietary rules are hard limits.",
    model: "claude-sonnet-5-5", effort: "medium", fast: false, timeoutMs: 90_000, tools: ["places_search", ...WEB], maxSearches: 4, maxFetches: 2, mockDelayFactor: 1.8,
  },
  logistics_officer: {
    name: "Logistics Officer", persona: "Checklist brain: visas, health, money, connectivity, safety.",
    model: "claude-sonnet-5-5", effort: "medium", fast: false, timeoutMs: 90_000, tools: ["climate", "fx_rate", ...WEB], maxSearches: 4, maxFetches: 3, mockDelayFactor: 1.5,
  },
  discovery_scout: {
    name: "Discovery Scout", persona: "The friend who always knows what is on this week.",
    model: "claude-sonnet-5-5", effort: "medium", fast: false, timeoutMs: 90_000, tools: ["places_search", ...WEB], maxSearches: 4, maxFetches: 2, mockDelayFactor: 1.5,
  },
  critic: {
    name: "Critic", persona: "Red team. Assumes the plan is broken until proven otherwise.",
    model: "claude-opus-5-5", effort: "high", fast: false, timeoutMs: 60_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 1,
  },
  memory_keeper: {
    name: "Memory Keeper", persona: "Archivist. Never saves a guess silently.",
    model: "claude-haiku-5-5", effort: "low", fast: false, timeoutMs: 15_000, tools: [], maxSearches: 0, maxFetches: 0, mockDelayFactor: 0.3,
  },
  pack_builder: {
    name: "Pack Builder", persona: "Patient researcher with a fact-checker on its shoulder.",
    model: "claude-sonnet-5-5", effort: "medium", fast: false, timeoutMs: 240_000, tools: ["places_search", ...WEB], maxSearches: 10, maxFetches: 6, mockDelayFactor: 2,
  },
};
