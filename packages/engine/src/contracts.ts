/**
 * Cross-package contracts. These signatures are FIXED: the web app, the worker, the agents package and the
 * engine internals are built in parallel against them. Change them only by editing this file deliberately.
 */
import type postgres from "postgres";
import type {
  Action, Activity, AgentId, Brief, BudgetSummary, Card, DayPlan, DestinationPack, Dossier, FlightData, ForkChanges, ImpactPreview,
  OptionRole, RouteData, Scores, Slot, StayData, TasteProfile, Trait, TripOption, TripSummary, TripView,
} from "@trip/protocol";

export type Db = postgres.Sql;

/* ------------------------------------------------------------------ */
/* 1. Public engine API (used by apps/web API routes and evals)         */
/* ------------------------------------------------------------------ */
export interface EngineApi {
  /** Creates the trip, records the prompt as a user_message card, enqueues the intake task. */
  createTrip(db: Db, args: { ownerId: string; prompt: string }): Promise<{ tripId: string }>;
  /**
   * Copies a shared, locked trip for another traveler (approved 18 Dec 2026, additive). Every decision is kept as a
   * suggestion; `changes` (dates, party, home airport, budget) are applied and the staleness checks re-plan only what
   * they touch. Takes the share token, not a trip id: only trips their owner shared can be copied.
   */
  forkTrip(db: Db, args: { ownerId: string; shareToken: string; changes?: ForkChanges }): Promise<{ tripId: string }>;
  /** Applies one action atomically (per-trip advisory lock): events, slot changes, new tasks, card ops. */
  dispatch(db: Db, args: { tripId: string; userId: string; action: Action }): Promise<{ ok: true; seq: number } | { ok: false; error: string }>;
  getTripView(db: Db, args: { tripId: string; userId: string }): Promise<TripView | null>;
  listTrips(db: Db, args: { userId: string }): Promise<TripSummary[]>;
  getDossier(db: Db, args: { tripId: string; userId: string }): Promise<Dossier | null>;
  getSharedDossier(db: Db, args: { shareToken: string }): Promise<Dossier | null>;
  listMemories(db: Db, args: { userId: string }): Promise<{ id: string; key: string; label: string; value: unknown; hard: boolean; source: string; confidence: number }[]>;
  deleteMemory(db: Db, args: { userId: string; id: string }): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* 2. Worker API (used by apps/worker)                                  */
/* ------------------------------------------------------------------ */
export interface ClaimedTask { taskId: string; tripId: string; agent: AgentId; input: unknown; attempt: number }
export interface WorkerApi {
  /** Reads up to `qty` messages from pgmq `agent_tasks` with a visibility timeout (seconds). */
  readQueue(db: Db, args: { qty: number; vtSeconds: number }): Promise<{ msgId: number; taskId: string }[]>;
  archiveMessage(db: Db, msgId: number): Promise<void>;
  /** Marks the task running. Returns null when the task is missing, cancelled or already finished (then just archive). */
  claimTask(db: Db, taskId: string): Promise<ClaimedTask | null>;
  reportProgress(db: Db, taskId: string, note: string): Promise<void>;
  /** Validates output with AGENT_IO[agent].out, then runs the engine tick (rank, plan, direct). Discards if cancelled. */
  completeTask(db: Db, args: { taskId: string; output: unknown; usage?: Record<string, unknown> }): Promise<void>;
  /** attempt < maxAttempts && retryable -> re-enqueue; otherwise slot becomes `failed`. */
  failTask(db: Db, args: { taskId: string; error: string; retryable: boolean; usage?: Record<string, unknown> }): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* 3. Algorithms (pure, deterministic, unit-tested; packages/engine/src/algos) */
/* ------------------------------------------------------------------ */
export interface RankInput<D> { id: string; title: string; data: D }
export interface Ranked { id: string; scores: Scores; role: OptionRole | null }
export interface Algos {
  /** Scores every candidate, returns them best-first; the top three distinct picks carry roles best_fit / best_value / wildcard. */
  rankStays(c: RankInput<StayData>[], ctx: { taste: TasteProfile; brief: Brief; center: { lat: number; lng: number } }): Ranked[];
  rankFlights(c: RankInput<FlightData>[], ctx: { taste: TasteProfile; brief: Brief }): Ranked[];
  rankRoutes(c: RankInput<RouteData>[], ctx: { taste: TasteProfile; brief: Brief }): Ranked[];

  initialTaste(memories: { key: string; value: unknown }[]): TasteProfile;
  applyTasteEvidence(p: TasteProfile, e: { trait: Trait; delta: number; why: string; seq: number }): TasteProfile;
  /** Chooses the next duel by information gain (uncertainty x how much the trait separates current candidates). Null when nothing is worth asking. */
  pickDuel(args: { taste: TasteProfile; bank: DuelSpec[]; asked: Trait[]; candidateTags?: Partial<Record<Trait, number>>[] }): (DuelSpec & { infoGain: number }) | null;

  /**
   * Packs activities into feasible days. Honors opening days/hours, travel time between stops, meal windows,
   * arrival/departure times, an energy budget per day derived from pace, anchors and pins. Deterministic.
   */
  solveDays(args: {
    startDate: string; // ISO date of day 0
    route: RouteData; flights: FlightData | null; stays: StayData[];
    activities: Activity[]; anchors: { activityId: string; dayIndex: number }[];
    pace: "relaxed" | "moderate" | "packed";
    energyBudgetByDay?: Record<number, number>; drop?: string[]; pin?: { activityId: string; dayIndex: number }[];
    travelMinutes?: (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => number; // default: haversine at 25 km/h + 10 min
    /** Measured road minutes airport -> first stay and last stay -> airport. Default: distance at 35 km/h + 15 min (min 20) when the airport is known, else 45. */
    airportTransferMin?: { arrival?: number | null; departure?: number | null };
  }): { days: DayPlan[]; unusedActivityIds: string[] };

  computeBudget(args: { brief: Brief; slots: Slot[]; options: TripOption[] }): BudgetSummary;
  /** Which slots a brief/decision change reopens, re-checks or keeps (uses inputs hashes). */
  previewImpact(args: { slots: Slot[]; changed: { slotId: string; fields?: string[] } }): ImpactPreview;
  buildDossier(args: { tripId: string; title: string; version: number; lockedAt: string | null; brief: Brief; slots: Slot[]; options: TripOption[]; budget: BudgetSummary }): Dossier;
}
export interface DuelSpec { trait: Trait; a: { label: string; image: string | null; delta: number }; b: { label: string; image: string | null; delta: number } }

/* ------------------------------------------------------------------ */
/* 4. Knowledge (packages/knowledge)                                    */
/* ------------------------------------------------------------------ */
export interface KnowledgeApi {
  /** Synchronous lookup in bundled packs by free-text destination ("Vietnam", "vietnam trip", "Hoi An"). */
  findPack(query: string): DestinationPack | null;
  /** Generic duels usable for any destination (images may be null). */
  DUEL_BANK: DuelSpec[];
}

export type { Card, Slot, TripOption, TripView };
