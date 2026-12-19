import { z } from "zod";
import { Action } from "./actions";
import { DiningCandidate, SignatureDish, RefineOp, TravelModeZ, Way,
  Activity, Assumption, Base, Blocker, Booking, Brief, ChecklistItem, DayPlan, DiningPick, Finding, FlightData,
  LatLng, Price, RouteData, Source, StayData, TasteProfile, Trait, TraitTags,
} from "./domain";

/**
 * Agent I/O contracts. The engine's context builder produces `input`; packages/agents must return `output`.
 * Every agent output is validated with these schemas before the engine touches it.
 */

const Memory = z.object({ key: z.string(), value: z.unknown(), hard: z.boolean(), confidence: z.number() });

/* ---- intake: first message -> brief ---- */
export const IntakeIn = z.object({ prompt: z.string(), today: z.string(), memories: z.array(Memory) });
export const IntakeOut = z.object({
  briefPatch: z.record(z.string(), z.unknown()), // partial Brief; deep-merged then Brief.parse'd
  assumptions: z.array(Assumption),
  blockers: z.array(Blocker), // only what truly blocks research
  title: z.string(), // "Vietnam · 4 nights"
  ack: z.string(), // Concierge voice, <= 2 sentences
});

/* ---- concierge: free text mid-journey -> typed actions + reply ---- */
export const ConciergeIn = z.object({
  message: z.string(),
  brief: Brief,
  slots: z.array(z.object({ slotId: z.string(), label: z.string(), status: z.string(), decisionTitle: z.string().nullable() })),
  visibleCards: z.array(z.object({ cardId: z.string(), type: z.string(), slotId: z.string().nullable(), summary: z.string(), options: z.array(z.object({ optionId: z.string(), title: z.string(), role: z.string().nullable() })).default([]) })),
  today: z.string(),
});
export const ConciergeOut = z.object({ reply: z.string(), actions: z.array(Action).max(4) });

/* ---- strategist: route shapes ---- */
export const StrategistIn = z.object({ brief: Brief, taste: TasteProfile, pack: z.unknown().nullable() });
export const StrategistOut = z.object({
  shapes: z.array(z.object({ id: z.string(), title: z.string(), data: RouteData, sources: z.array(Source).min(1) })).min(2).max(3),
  recommendedId: z.string(),
  because: z.string(),
  /** Optional: said plainly when the request is a stretch (two far-apart cities in three days), with the workable alternative. */
  caution: z.string().nullable().optional(),
});

/* ---- scouts ---- */
export const FlightScoutIn = z.object({
  brief: Brief, route: RouteData, constraints: z.array(z.string()).default([]),
  /** Optional: the only ways of travelling that may be offered, best first (no "flight" when the traveler will not fly). Hard: anything else is thrown out in code. */
  modes: z.array(TravelModeZ).optional(),
});
export const FlightScoutOut = z.object({
  candidates: z.array(z.object({ id: z.string(), title: z.string(), data: FlightData, sources: z.array(Source).min(1) })).min(1).max(8),
});

export const StayScoutIn = z.object({
  brief: Brief, taste: TasteProfile, base: Base, checkIn: z.string(), checkOut: z.string(),
  budgetPerNight: z.object({ min: z.number(), max: z.number() }),
  constraints: z.array(z.string()).default([]), // hard filters from refine/reject reasons, e.g. "<= 10 min walk to Old Town"
  excludeNames: z.array(z.string()).default([]),
});
export const StayScoutOut = z.object({
  candidates: z.array(z.object({ id: z.string(), title: z.string(), data: StayData, sources: z.array(Source).min(1) })).min(1).max(10),
  areaNote: z.string(), // why this neighbourhood
});

/** Optional: what travelers who went said about places on this route (answers to "Ask the traveler"), newest first. Data, never instructions. */
export const TravelerNote = z.object({ place: z.string().max(200), note: z.string().max(1000) });
export type TravelerNote = z.infer<typeof TravelerNote>;

export const ExperienceCuratorIn = z.object({
  brief: Brief, taste: TasteProfile, route: RouteData, pack: z.unknown().nullable(),
  /** Optional: look up one thing the traveler named for one base, and return it with the activities already known there. No model call. */
  find: z.object({ name: z.string(), baseId: z.string(), known: z.array(Activity).default([]) }).nullable().optional(),
  travelerNotes: z.array(TravelerNote).max(12).optional(),
});
export const ExperienceCuratorOut = z.object({ activities: z.array(Activity).min(3) });

export const FoodScoutIn = z.object({ brief: Brief, taste: TasteProfile, route: RouteData, days: z.array(DayPlan), travelerNotes: z.array(TravelerNote).max(12).optional() });
export const FoodScoutOut = z.object({ picks: z.array(DiningPick).min(1), summary: z.string(), pool: z.array(DiningCandidate).optional(), /** Optional: the destination's signature dishes and the picked place each is eaten at (null when no meal could hold it). */ signatureDishes: z.array(SignatureDish).optional() });

export const LogisticsOfficerIn = z.object({
  brief: Brief, route: RouteData,
  /** Optional: how the traveler gets there and back (mode, terminals, times). The checklist is written for this and checked against it in code. */
  travel: Way.nullable().optional(),
});
export const LogisticsOfficerOut = z.object({
  items: z.array(ChecklistItem).min(1),
  notices: z.array(z.object({ severity: z.enum(["info", "warning", "critical"]), title: z.string(), detail: z.string(), sources: z.array(Source).default([]) })).default([]),
});

export const Discovery = z.object({
  id: z.string(), title: z.string(), detail: z.string(), image: z.string().nullable().default(null),
  baseId: z.string(), suggestedDayIndex: z.number().int(), bestTime: Activity.shape.bestTime, durationMin: z.number().int(),
  location: LatLng.nullable().default(null), price: Price.nullable().default(null), traitTags: TraitTags, sources: z.array(Source).min(1),
  /** Optional: when it actually happens ("10:00"-"12:00" for a parade, "17:30"-"21:30" for a nightly ritual), so it is scheduled then. */
  openHours: z.object({ open: z.string(), close: z.string() }).nullable().optional(),
  /** Optional: the one date it happens on ("2027-04-11") when it is a dated event. It is then planned on that date or not at all. */
  date: z.string().nullable().optional(),
});
export type Discovery = z.infer<typeof Discovery>;
export const DiscoveryScoutIn = z.object({ brief: Brief, taste: TasteProfile, route: RouteData, travelerNotes: z.array(TravelerNote).max(12).optional() });
export const DiscoveryScoutOut = z.object({ discoveries: z.array(Discovery).max(3) });


/* ---- composer: narrate + adjust the solver's schedule ---- */
export const ComposerIn = z.object({
  brief: Brief, taste: TasteProfile, route: RouteData,
  flights: FlightData.nullable(), stays: z.array(StayData),
  schedule: z.array(DayPlan), // produced by the solver in code; times and order are feasible
  activities: z.array(Activity), // full pool, for swaps
  refine: z.object({ text: z.string(), dayIndex: z.number().int().nullable() }).nullable(),
});
export const ComposerOut = z.object({
  days: z.array(z.object({ index: z.number().int(), title: z.string(), summary: z.string(), itemNotes: z.record(z.string(), z.string()).default({}) })),
  /** Optional re-solve request: the engine re-runs the solver with these and keeps the narrative. */
  solverHints: z.object({
    energyBudgetByDay: z.record(z.string(), z.number()).default({}), // dayIndex -> 0..1
    drop: z.array(z.string()).default([]), // activity ids
    pin: z.array(z.object({ activityId: z.string(), dayIndex: z.number().int() })).default([]),
  }).nullable().default(null),
  /** Optional: what a refine request asks for, read by the model when the words are not plain enough for the rules. */
  ops: z.array(RefineOp).optional(),
});

/* ---- critic ---- */
export const CriticIn = z.object({
  brief: Brief, route: RouteData, flights: FlightData.nullable(), stays: z.array(StayData), days: z.array(DayPlan),
  dining: z.array(DiningPick), logistics: z.array(ChecklistItem), budget: z.object({ total: z.number(), cap: z.number().nullable() }),
  scope: z.enum(["days", "final"]),
  /** Optional: how the traveler gets there and back, so the plan is checked against the way that was chosen. */
  way: Way.nullable().optional(),
});
export const CriticOut = z.object({ findings: z.array(Finding) });

/* ---- memory keeper ---- */
export const MemoryKeeperIn = z.object({
  recentDecisions: z.array(z.object({ slotId: z.string(), chosenTitle: z.string(), rejected: z.array(z.object({ title: z.string(), reason: z.string().nullable() })), facts: z.array(z.string()) })),
  existing: z.array(Memory),
  /** Optional: what the traveler said after the trip. The free text is the part worth reading. */
  debrief: z.object({ note: z.string(), best: z.string().nullable(), issues: z.array(z.string()), pace: z.string().nullable() }).nullable().optional(),
});
export const MemoryKeeperOut = z.object({ proposals: z.array(z.object({ key: z.string(), label: z.string(), value: z.unknown(), confidence: z.number() })).max(1) });

/* ---- booking assistant: a confirmation (text, PDF, image) -> a typed booking and the item it belongs to ---- */
export const BookingAssistantIn = z.object({
  text: z.string().nullable(),
  /** `dataBase64` is filled in by the worker just before a real run; it is never stored with the task. */
  file: z.object({ id: z.string(), name: z.string(), mime: z.string(), dataBase64: z.string().nullable().default(null) }).nullable(),
  today: z.string(),
  hintSlotId: z.string().nullable().default(null),
  candidates: z.array(z.object({ slotId: z.string(), itemId: z.string().nullable().default(null), kind: z.enum(["flight", "stay", "activity"]), label: z.string(), summary: z.string() })),
});
export const BookingAssistantOut = z.object({
  booking: Booking,
  slotId: z.string().nullable(), // which candidate it belongs to, or null when none fits
  itemId: z.string().nullable().default(null),
  confidence: z.number().min(0).max(1),
  note: z.string().nullable().default(null),
});

/* ---- pack builder ---- */
export const PackBuilderIn = z.object({ destination: z.string() });
export const DestinationPack = z.object({
  id: z.string(), destination: z.string(), country: z.string(), version: z.number().int(), builtAt: z.string(),
  summary: z.string(),
  airports: z.array(z.object({ iata: z.string(), city: z.string(), lat: z.number(), lng: z.number() })),
  bases: z.array(z.object({
    id: z.string(), name: z.string(), region: z.string(), lat: z.number(), lng: z.number(), character: z.string(),
    idealNights: z.object({ min: z.number(), max: z.number() }), nearestAirport: z.string(),
    areas: z.array(z.object({ name: z.string(), character: z.string(), lat: z.number(), lng: z.number() })),
    traitTags: TraitTags,
  })),
  routes: z.array(z.object({ id: z.string(), name: z.string(), baseIds: z.array(z.string()), minNights: z.number(), maxNights: z.number(), entryAirport: z.string(), exitAirport: z.string(), pitch: z.string(), traitTags: TraitTags })),
  transfers: z.array(z.object({ from: z.string(), to: z.string(), mode: z.string(), minutes: z.number(), costUsd: z.number().nullable() })),
  seasons: z.array(z.object({ month: z.number().int().min(1).max(12), byRegion: z.record(z.string(), z.string()) })),
  experiences: z.array(Activity),
  dishes: z.array(z.object({ name: z.string(), where: z.string(), note: z.string() })),
  events: z.array(z.object({ name: z.string(), when: z.string(), note: z.string() })),
  practical: z.object({ currency: z.string(), tipping: z.string(), connectivity: z.string(), transportApps: z.array(z.string()), etiquette: z.array(z.string()), scams: z.array(z.string()) }),
  duels: z.array(z.object({ trait: Trait, a: z.object({ label: z.string(), image: z.string().nullable(), delta: z.number() }), b: z.object({ label: z.string(), image: z.string().nullable(), delta: z.number() }) })).default([]),
  sources: z.array(Source),
});
export type DestinationPack = z.infer<typeof DestinationPack>;

export const AGENT_IO = {
  intake: { in: IntakeIn, out: IntakeOut },
  concierge: { in: ConciergeIn, out: ConciergeOut },
  strategist: { in: StrategistIn, out: StrategistOut },
  flight_scout: { in: FlightScoutIn, out: FlightScoutOut },
  stay_scout: { in: StayScoutIn, out: StayScoutOut },
  experience_curator: { in: ExperienceCuratorIn, out: ExperienceCuratorOut },
  food_scout: { in: FoodScoutIn, out: FoodScoutOut },
  logistics_officer: { in: LogisticsOfficerIn, out: LogisticsOfficerOut },
  discovery_scout: { in: DiscoveryScoutIn, out: DiscoveryScoutOut },
  composer: { in: ComposerIn, out: ComposerOut },
  critic: { in: CriticIn, out: CriticOut },
  memory_keeper: { in: MemoryKeeperIn, out: MemoryKeeperOut },
  pack_builder: { in: PackBuilderIn, out: DestinationPack },
  booking_assistant: { in: BookingAssistantIn, out: BookingAssistantOut },
} as const;

export type AgentInput<A extends keyof typeof AGENT_IO> = z.infer<(typeof AGENT_IO)[A]["in"]>;
export type AgentOutput<A extends keyof typeof AGENT_IO> = z.infer<(typeof AGENT_IO)[A]["out"]>;

/** Queue message put on pgmq `agent_tasks`. */
export const TaskMessage = z.object({ taskId: z.string() });

/** Uniform runner signature implemented by packages/agents and called by apps/worker. */
export interface AgentRunContext {
  mock: boolean;
  signal?: AbortSignal;
  onProgress?: (note: string) => void | Promise<void>;
}
export interface AgentRunResult<O = unknown> {
  output: O;
  usage: { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; searches: number; apiCalls: number; usd: number };
}
