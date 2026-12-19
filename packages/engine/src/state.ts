import { randomUUID } from "node:crypto";
import { Brief, CardPayload, OptionData, TasteProfile } from "@trip/protocol";
import type { RefineOp, UnmetChange } from "@trip/protocol";
import type {
  Activity, AgentId, BookingRecord, Card, DayPlan, Discovery, Finding, OptionRole, Scores, Slot, SlotDecision, SlotKind, Source, Trait, TripOption, TripStatus, TripUpdate,
} from "@trip/protocol";
import { algos } from "./algos";
import { iso, isoOrNull, jsonb, queueName, type Tx } from "./db";
import { rememberTravel } from "./algos/geo";
import { FLAG_DEFAULTS, loadFlags, tripFlags, type Flags } from "./flags";

/* ------------------------------------------------------------------ */
/* Records                                                              */
/* ------------------------------------------------------------------ */

export interface Actor { kind: "user" | "agent" | "system"; id: string }

export interface TripRec {
  id: string; ownerId: string; status: TripStatus; title: string; brief: Brief; version: number; lastSeq: number;
  shareToken: string | null; createdAt: string; updatedAt: string; progress: { required: number; decided: number };
}

export type SlotRec = Slot;

export interface OptionRec extends TripOption { runId: string | null; srcId: string | null; ord: number; createdAt: string }

export interface CardMeta {
  /** Concierge line emitted right before this primary card is released. */
  pre?: string | null;
  /** Id of the pre-message that was emitted for this card (retired again if the card is pulled back). */
  preId?: string | null;
  /** Dedupe key, e.g. "notice:long_haul". */
  key?: string;
  /** Notice choices mapped to engine actions. */
  actions?: Record<string, unknown>;
  /** A dated find that the journey there or back leaves no room for: which find, and what the journey would have to do. */
  clash?: { discoveryId: string; returnNotBefore?: string | null; arriveNotAfter?: string | null } | null;
  defaultChoice?: string;
  /** Released as already answered (express lane, quiet re-decisions). */
  autoBy?: SlotDecision["by"];
  /** The one helpful line for a long pause on this card has been said. */
  hesitated?: boolean;
  /** Memory prompt: opposite preferences a "Remember" replaces, and where the proposal came from. */
  drop?: string[];
  from?: string;
}

export interface CardRec {
  id: string; tripId: string; slotId: string | null; state: Card["state"]; payload: CardPayload;
  score: Card["score"]; meta: CardMeta; shownAt: string | null; createdAt: string;
}

export type TaskStatus = "pending" | "running" | "done" | "failed" | "cancelled";
export interface TaskRec {
  id: string; runId: string; agent: AgentId; slotId: string | null; status: TaskStatus; attempt: number; key: string;
  error: string | null; progress: { at: string; note: string }[]; startedAt: string | null; finishedAt: string | null;
  /** Only set for tasks created in this tick. */
  input?: unknown;
  output?: unknown;
}

export interface RunRec { id: string; trigger: "user_action" | "speculative" | "resume_check" | "monitor" | "amend"; status: string }
export interface MemoryRec { id: string; key: string; value: unknown; hard: boolean; source: string; confidence: number; evidence: unknown[] }
export interface EventRec { type: string; actor: Actor; payload: unknown; causedBy: unknown | null }

/* ------------------------------------------------------------------ */
/* Engine meta (persisted in trips.next_action)                         */
/* ------------------------------------------------------------------ */

export interface Prior {
  optionId: string | null; by: SlotDecision["by"]; reason: string | null; name: string | null; amount: number | null; note?: string | null;
  /** The agent's own id for the option (stable across re-runs), used to recognise it again. */
  srcId?: string | null;
  /** A price re-check before locking: the pick is kept whatever comes back; only the price is refreshed. */
  recheck?: boolean;
}
export interface SlotMeta {
  label: string; constraints: string[]; prior: Prior | null;
  /** Reasons every candidate of the last research was thrown out by the sanity checks; sent back to the agent on the one automatic re-run. */
  guard?: string[];
  /** A refine that compares ("closer", "cheaper"): the option it was said about, so the answer can be checked against it. */
  compare?: { optionId: string; wants: "closer" | "cheaper" } | null;
  /** Changes the slot's inputs hash without changing its inputs: forces fresh research (retry after a failure, price re-check). */
  nonce?: string | null;
  /** How many times the traveler has refined this slot; the third one gets a sharper question and a wider search. */
  refines?: number;
  sharpAsked?: boolean;
  /** Getting there: the journey home may not leave before this local time ("2027-04-11T18:30"), set when the traveler chose to keep a dated find. */
  returnNotBefore?: string | null;
  /** Getting there: the journey out must arrive by this local time. */
  arriveNotAfter?: string | null;
}
export interface SolverHints {
  energyBudgetByDay: Record<string, number>; drop: string[]; pin: { activityId: string; dayIndex: number }[];
  /** The most stops a day may hold after the traveler asked for it to be lighter (one fewer than it had). */
  maxStops?: Record<string, number>;
  /** "Start later": the first stop of an ordinary day, minutes from midnight. */
  dayStartMin?: number;
  /** "Earlier nights": nothing the planner chose ends after this minute. */
  dayEndMin?: number;
  /** "Less walking" / "more walking": the longest leg made on foot, in km. */
  walkMaxKm?: number;
  /** "More time at X": minutes on site, by activity id. */
  durations?: Record<string, number>;
  /* ---- for one refine only (never kept) ---- */
  /** What could not be done and is already known when the request is read ("X is not on the plan"). */
  said?: string[];
  /** What the plan that comes back is checked for. */
  expect?: { added?: string[]; walking?: "less" | "more"; food?: number; longer?: Record<string, number> };
  /** Things asked for by name that are not in the researched pool: looked up before the days are rebuilt. */
  find?: { name: string; dayIndex: number | null }[];
}
export interface DaysMeta { /** A refine is waiting for something the traveler named to be looked up. */ finding?: { key: string; name: string; dayIndex: number | null; baseId: string } | null; /** What that look-up found: the activity, and the words the traveler used for it. */ found?: { id: string; name: string } | null; /** The schedule has been re-timed with measured road minutes. */ measured?: boolean; hash: string; schedule: DayPlan[]; unused: string[]; refine: { text: string; dayIndex: number | null; /** The request as exact operations, when it came as such (a Critic fix button). */ ops?: RefineOp[] | null } | null; base: DayPlan[] | null; /** What the last refine asked for that the rebuilt plan does not have, with the reason, until the plan is shown. */ unmet?: { asked: string; reason: string }[]; /** The story-only second pass was requested for this plan. */ storyAsked?: boolean; storyDays?: number[] }
export interface HistoryEntry { seq: number; slotId: string; cardId: string | null; optionId: string | null }

export interface Meta {
  nextAction: string | null;
  titleHead: string | null;
  intakeDone: boolean;
  flags: { express: boolean; focus: string | null; amending: boolean };
  slots: Record<string, SlotMeta>;
  duels: { asked: Trait[]; shown: number; skipsInRow: number; /** How many were shown in each chapter of the journey. */ chapters?: Record<string, number> };
  discovery: { key: string | null; pool: Discovery[]; shown: string[]; chapters: string[]; accepted: Discovery[]; /** Finds the traveler said no to: nothing like them is scheduled. */ declined?: { id: string; title: string }[] };
  activities: { key: string; items: Activity[] } | null;
  days: DaysMeta | null;
  daysHints: SolverHints;
  findings: { days: Finding[]; final: Finding[] };
  notices: string[];
  memoryPrompted: boolean;
  history: HistoryEntry[];
  lockedAt: string | null;
  versions: { version: number; lockedAt: string; total: number }[];
  delegatesInRow: number;
  expressOffered: boolean;
  acked: string[];
  /** Measured road minutes between an airport and a stay, keyed by `transferKey`. Filled in real mode when stays arrive. */
  transfers: Record<string, number>;
  /** Measured road minutes between stops of the day plan, keyed by `pairKey` (filled in real mode when the days are composed). */
  travel?: Record<string, number>;
  /** Whether this trip's research came from demo agents (set from the first finished task; a trip never mixes the two silently). */
  mock?: boolean | null;
  /** Exchange rate for showing amounts in the traveler's home currency (looked up by the host, never inside a tick). */
  fx?: { currency: string; rate: number; asOf: string } | null;
  /** The first reply, when it was shown before the intake finished (it is not said twice). */
  earlyAck?: string | null;
  /** Hash the final check was started for ahead of time (dining and checklist assumed accepted as offered). */
  reviewSpec?: string | null;
  /** A lock that is waiting for prices to be re-checked. `moved` lists slots whose price changed by more than the threshold. */
  lockRecheck: { at: string; slots: string[]; moved: string[] } | null;
  /** The traveler was shown that the plan is over their budget and chose to lock anyway (the total they agreed to). */
  overBudgetOk?: number | null;
  /* ---- after the plan ---- */
  /** Booking confirmations attached to (or waiting on) items of the plan. */
  bookings?: BookingRecord[];
  /** Confirmations being read: task id -> where the traveler dropped it. */
  bookingJobs?: Record<string, { hintSlotId: string | null; hintItemId: string | null; fileId: string | null; fileName: string | null }>;
  /** Required bookable items and how many carry a booking (kept for trip lists). */
  bookingProgress?: { booked: number; total: number };
  /** The Trip Monitor's "Updates" list, newest last, and what it has already said. */
  updates?: TripUpdate[];
  monitor?: { lastCheckedAt: string | null; seen: string[]; /** Price re-check tasks: task key -> slot. */ price?: Record<string, string> };
  /** Debrief after the trip. `returned` is set by "I'm back". */
  debrief?: { offered: boolean; done: boolean; returnedAt?: string | null; keeperKey?: string | null };
  /** The status the trip had before it was archived. */
  archivedFrom?: TripStatus | null;
  /** The optional budget question has been put (it is asked once per trip, answered or not). */
  budgetAsked?: boolean;
  /** The vibe board has been served (it is shown once). */
  vibeShown?: boolean;
  /** What the traveler said in a refine about how they travel ("no flight legs", "by train"): a hard rule from then on. */
  travelSaid?: string[];
  /** Changes asked of the day plan that the plan could not take, until the traveler has acknowledged each. */
  unmet?: UnmetChange[];
  /** The way in and out the checklist was written (and checked) for: a different way means it is looked at again. */
  logisticsWay?: string | null;
  /** Dated finds whose clash with the journey home (or out) has been put to the traveler: discovery id -> way key. */
  findClash?: Record<string, string>;
  /** A copy of another traveler's trip: that trip's public link and title. */
  lineage?: { shareToken: string; title: string } | null;
}

export const defaultMeta = (): Meta => ({
  nextAction: null,
  titleHead: null,
  intakeDone: false,
  flags: { express: false, focus: null, amending: false },
  slots: {},
  duels: { asked: [], shown: 0, skipsInRow: 0 },
  discovery: { key: null, pool: [], shown: [], chapters: [], accepted: [] },
  activities: null,
  days: null,
  daysHints: { energyBudgetByDay: {}, drop: [], pin: [] },
  findings: { days: [], final: [] },
  notices: [],
  memoryPrompted: false,
  history: [],
  lockedAt: null,
  versions: [],
  delegatesInRow: 0,
  expressOffered: false,
  acked: [],
  transfers: {},
  lockRecheck: null,
});

function hydrateMeta(raw: unknown): Meta {
  const d = defaultMeta();
  if (!raw || typeof raw !== "object") return d;
  const r = raw as Partial<Meta>;
  return {
    ...d,
    ...r,
    flags: { ...d.flags, ...(r.flags ?? {}) },
    duels: { ...d.duels, ...(r.duels ?? {}) },
    discovery: { ...d.discovery, ...(r.discovery ?? {}) },
    daysHints: { ...d.daysHints, ...(r.daysHints ?? {}) },
    findings: { ...d.findings, ...(r.findings ?? {}) },
  };
}

const SLOT_LABELS: Record<SlotKind, string> = {
  brief: "Brief", route: "Route shape", flights: "Flights", stay: "Stay", days: "Day plans", dining: "Dining", logistics: "Before you go", review: "Review & lock",
};
const SCORE_KEYS = ["readiness", "leverage", "infoGain", "urgency"] as const;

/* ------------------------------------------------------------------ */
/* In-memory trip state (one tick = load -> mutate -> persist)          */
/* ------------------------------------------------------------------ */

export class TripState {
  trip: TripRec;
  meta: Meta;
  slots: SlotRec[] = [];
  options: OptionRec[] = [];
  cards: CardRec[] = [];
  tasks: TaskRec[] = [];
  runs: RunRec[] = [];
  memories: MemoryRec[] = [];
  taste: TasteProfile;

  events: EventRec[] = [];
  /** Task ids to send to the queue when the tick commits. */
  enqueue: string[] = [];
  /** Finished tasks whose stored output should be re-applied (same idempotency key requested again). */
  replays: string[] = [];
  replayed = new Set<string>();
  memoryOps: { key: string; label: string; value: unknown; /** Opposite preferences this one replaces. */ drop?: string[]; /** Where it was learned ("debrief"). */ from?: string }[] = [];
  /** The uploaded file a `booking_submit` refers to, looked up by the host before the reducer runs. */
  fileInfo: { id: string; name: string; mime: string; text: string | null } | null = null;
  /** Feature flags for this trip (see flags.ts). */
  flags: Flags = { ...FLAG_DEFAULTS };
  /** Usage reported with completed tasks, rolled up into runs.usage on persist. */
  costRows: { taskId: string; agent: string; usage: Record<string, unknown> }[] = [];
  actor: Actor = { kind: "system", id: "engine" };

  private snap = new Map<string, string>();
  private clockMs = 0;

  constructor(trip: TripRec, meta: Meta, taste: TasteProfile) {
    this.trip = trip;
    this.meta = meta;
    this.taste = taste;
  }

  uuid(): string { return randomUUID(); }

  /** Strictly increasing timestamps inside a trip, so cards shown in one tick keep their order. */
  clock(): string {
    this.clockMs = Math.max(Date.now(), this.clockMs + 1);
    return new Date(this.clockMs).toISOString();
  }

  /** Buffers a ledger event and returns the seq it will get. */
  event(type: string, payload: unknown = {}, causedBy: unknown = null): number {
    this.events.push({ type, actor: this.actor, payload, causedBy });
    return this.trip.lastSeq + this.events.length;
  }

  slot(id: string): SlotRec | undefined { return this.slots.find((x) => x.slotId === id); }
  option(id: string | null | undefined): OptionRec | undefined { return id ? this.options.find((x) => x.id === id) : undefined; }
  card(id: string): CardRec | undefined { return this.cards.find((x) => x.id === id); }
  task(id: string): TaskRec | undefined { return this.tasks.find((x) => x.id === id); }
  optionsOf(slotId: string): OptionRec[] { return this.options.filter((x) => x.slotId === slotId).sort((a, b) => a.ord - b.ord); }
  slotMeta(slotId: string): SlotMeta {
    let m = this.meta.slots[slotId];
    if (!m) {
      const kind = (slotId.startsWith("stay:") ? "stay" : slotId) as SlotKind;
      m = { label: SLOT_LABELS[kind] ?? slotId, constraints: [], prior: null };
      this.meta.slots[slotId] = m;
    }
    return m;
  }

  addSlot(a: { slotId: string; kind: SlotKind; required: boolean; dependsOn: string[]; status?: Slot["status"]; speculative?: boolean; label?: string }): SlotRec {
    const existing = this.slot(a.slotId);
    if (existing) return existing;
    const m = this.slotMeta(a.slotId);
    if (a.label) m.label = a.label;
    const rec: SlotRec = {
      slotId: a.slotId, kind: a.kind, label: m.label, required: a.required, dependsOn: a.dependsOn, status: a.status ?? "empty",
      inputsHash: null, speculative: a.speculative ?? false, decision: null,
    };
    this.slots.push(rec);
    return rec;
  }

  run(trigger: RunRec["trigger"]): RunRec {
    let r = this.runs.find((x) => x.trigger === trigger && x.status !== "done" && x.status !== "cancelled");
    if (!r) {
      r = { id: this.uuid(), trigger, status: "running" };
      this.runs.push(r);
    }
    return r;
  }

  /** Remember what the DB currently holds so `persist` only writes differences. */
  remember(): void {
    this.snap.clear();
    for (const x of this.slots) this.snap.set(`slot:${x.slotId}`, JSON.stringify(x));
    for (const x of this.options) this.snap.set(`option:${x.id}`, JSON.stringify(x));
    for (const x of this.cards) this.snap.set(`card:${x.id}`, JSON.stringify(x));
    for (const x of this.tasks) this.snap.set(`task:${x.id}`, JSON.stringify(taskCore(x)));
    for (const x of this.runs) this.snap.set(`run:${x.id}`, JSON.stringify(x));
    this.snap.set("taste", JSON.stringify(this.taste));
    for (const c of this.cards) {
      const t = Date.parse(c.shownAt ?? c.createdAt);
      if (t > this.clockMs) this.clockMs = t;
    }
  }

  changed(key: string, value: unknown): "new" | "dirty" | null {
    const before = this.snap.get(key);
    if (before === undefined) return "new";
    return before === JSON.stringify(value) ? null : "dirty";
  }

  removed(prefix: string, liveIds: Set<string>): string[] {
    const out: string[] = [];
    for (const k of this.snap.keys()) if (k.startsWith(prefix) && !liveIds.has(k.slice(prefix.length))) out.push(k.slice(prefix.length));
    return out;
  }
}

const taskCore = (t: TaskRec): Omit<TaskRec, "input" | "output"> => {
  const { input: _i, output: _o, ...rest } = t;
  return rest;
};

/* ------------------------------------------------------------------ */
/* Row <-> record mapping                                               */
/* ------------------------------------------------------------------ */

interface OptionEnvelope { scores: Scores | null; because: string | null; srcId: string | null; ord: number }

export function cardToProtocol(c: CardRec): Card {
  const score: Card["score"] = {};
  for (const k of SCORE_KEYS) { const v = c.score[k]; if (typeof v === "number") score[k] = v; }
  return { id: c.id, tripId: c.tripId, slotId: c.slotId, state: c.state, payload: c.payload, score, shownAt: c.shownAt, createdAt: c.createdAt };
}

export function optionToProtocol(o: OptionRec): TripOption {
  return { id: o.id, slotId: o.slotId, role: o.role, title: o.title, because: o.because, data: o.data, scores: o.scores, sources: o.sources, status: o.status, rejection: o.rejection };
}

export async function loadState(tx: Tx, tripId: string): Promise<TripState | null> {
  const [tripRows, slotRows, optionRows, cardRows, taskRows, runRows, tasteRows] = await Promise.all([
    tx`select * from trips where id = ${tripId}`,
    tx`select * from slots where trip_id = ${tripId} order by slot_id`,
    tx`select * from options where trip_id = ${tripId} order by created_at, id`,
    tx`select * from cards where trip_id = ${tripId} order by created_at, id`,
    tx`select id, run_id, agent, slot_id, status, attempt, idempotency_key, error, progress, started_at, finished_at from tasks where trip_id = ${tripId} order by idempotency_key`,
    tx`select id, trigger, status from runs where trip_id = ${tripId} order by created_at`,
    tx`select traits, evidence from taste_profiles where trip_id = ${tripId}`,
  ]);
  const t = tripRows[0];
  if (!t) return null;
  const memRows = await tx`select id, key, value, hard, source, confidence, evidence from memories where user_id = ${t.owner_id as string}`;

  const trip: TripRec = {
    id: t.id as string, ownerId: t.owner_id as string, status: t.status as TripStatus, title: t.title as string, brief: Brief.parse(t.brief ?? {}),
    version: Number(t.version), lastSeq: Number(t.last_seq), shareToken: (t.share_token as string | null) ?? null,
    createdAt: iso(t.created_at), updatedAt: iso(t.updated_at), progress: (t.progress as TripRec["progress"]) ?? { required: 0, decided: 0 },
  };
  const memories: MemoryRec[] = memRows.map((m) => ({
    id: m.id as string, key: m.key as string, value: m.value as unknown, hard: Boolean(m.hard), source: m.source as string,
    confidence: Number(m.confidence), evidence: Array.isArray(m.evidence) ? (m.evidence as unknown[]) : [],
  }));
  const tasteRow = tasteRows[0];
  const taste: TasteProfile = tasteRow && Object.keys((tasteRow.traits as object) ?? {}).length > 0
    ? TasteProfile.parse({ traits: tasteRow.traits, evidence: tasteRow.evidence ?? [] })
    : algos.initialTaste(memories.map((m) => ({ key: m.key, value: m.value })));

  const s = new TripState(trip, hydrateMeta(t.next_action), taste);
  // Road minutes measured for this trip are facts about the map: the travel model reads them wherever the plan is built or shown.
  rememberTravel(s.meta.travel);
  s.flags = tripFlags(await loadFlags(tx), t.flags);
  s.memories = memories;
  s.slots = slotRows.map((r) => ({
    slotId: r.slot_id as string, kind: r.kind as SlotKind, label: s.slotMeta(r.slot_id as string).label, required: Boolean(r.required),
    dependsOn: (r.depends_on as string[]) ?? [], status: r.status as Slot["status"], inputsHash: (r.inputs_hash as string | null) ?? null,
    speculative: Boolean(r.speculative), decision: (r.decision as SlotDecision | null) ?? null,
  }));
  s.options = optionRows.map((r, i) => {
    const { _meta, ...data } = r.data as Record<string, unknown> & { _meta?: Partial<OptionEnvelope> };
    return {
      id: r.id as string, slotId: r.slot_id as string, role: (r.role as OptionRole | null) ?? null, title: r.title as string,
      because: _meta?.because ?? null, data: OptionData.parse(data), scores: _meta?.scores ?? null, sources: r.sources as Source[],
      status: r.status as TripOption["status"], rejection: (r.rejection as string | null) ?? null,
      runId: (r.run_id as string | null) ?? null, srcId: _meta?.srcId ?? null, ord: _meta?.ord ?? i, createdAt: iso(r.created_at),
    };
  });
  s.cards = cardRows.map((r) => {
    const { meta, ...score } = (r.score ?? {}) as Record<string, unknown> & { meta?: CardMeta };
    return {
      id: r.id as string, tripId, slotId: (r.slot_id as string | null) ?? null, state: r.state as Card["state"], payload: r.payload as CardPayload,
      score: score as Card["score"], meta: meta ?? {}, shownAt: isoOrNull(r.shown_at), createdAt: iso(r.created_at),
    };
  });
  s.tasks = taskRows.map((r) => ({
    id: r.id as string, runId: r.run_id as string, agent: r.agent as AgentId, slotId: (r.slot_id as string | null) ?? null, status: r.status as TaskStatus,
    attempt: Number(r.attempt), key: r.idempotency_key as string, error: (r.error as string | null) ?? null,
    progress: Array.isArray(r.progress) ? (r.progress as TaskRec["progress"]) : [], startedAt: isoOrNull(r.started_at), finishedAt: isoOrNull(r.finished_at),
  }));
  s.runs = runRows.map((r) => ({ id: r.id as string, trigger: r.trigger as RunRec["trigger"], status: r.status as string }));
  s.remember();
  return s;
}

/** Writes every difference between the loaded snapshot and the current state. Must run inside the tick transaction. */
export async function persist(tx: Tx, s: TripState): Promise<number> {
  const tripId = s.trip.id;

  for (const r of s.runs) {
    const c = s.changed(`run:${r.id}`, r);
    if (c === "new") await tx`insert into runs (id, trip_id, trigger, status) values (${r.id}, ${tripId}, ${r.trigger}, ${r.status})`;
    else if (c === "dirty") await tx`update runs set status = ${r.status}, updated_at = now() where id = ${r.id}`;
  }

  for (const id of s.removed("slot:", new Set(s.slots.map((x) => x.slotId)))) await tx`delete from slots where trip_id = ${tripId} and slot_id = ${id}`;
  for (const x of s.slots) {
    x.label = s.slotMeta(x.slotId).label;
    const c = s.changed(`slot:${x.slotId}`, x);
    if (!c) continue;
    await tx`
      insert into slots (trip_id, slot_id, kind, required, depends_on, status, inputs_hash, speculative, decision)
      values (${tripId}, ${x.slotId}, ${x.kind}, ${x.required}, ${x.dependsOn}, ${x.status}, ${x.inputsHash}, ${x.speculative}, ${x.decision ? jsonb(tx, x.decision) : null})
      on conflict (trip_id, slot_id) do update set kind = excluded.kind, required = excluded.required, depends_on = excluded.depends_on,
        status = excluded.status, inputs_hash = excluded.inputs_hash, speculative = excluded.speculative, decision = excluded.decision, updated_at = now()`;
  }

  for (const id of s.removed("option:", new Set(s.options.map((x) => x.id)))) await tx`delete from options where id = ${id}`;
  for (const x of s.options) {
    const c = s.changed(`option:${x.id}`, x);
    if (!c) continue;
    const env: OptionEnvelope = { scores: x.scores, because: x.because, srcId: x.srcId, ord: x.ord };
    const data = jsonb(tx, { ...x.data, _meta: env });
    if (c === "new") {
      await tx`
        insert into options (id, trip_id, slot_id, run_id, role, title, data, sources, status, rejection, created_at)
        values (${x.id}, ${tripId}, ${x.slotId}, ${x.runId}, ${x.role}, ${x.title}, ${data}, ${jsonb(tx, x.sources)}, ${x.status}, ${x.rejection}, ${x.createdAt})`;
    } else {
      await tx`update options set role = ${x.role}, title = ${x.title}, data = ${data}, sources = ${jsonb(tx, x.sources)}, status = ${x.status}, rejection = ${x.rejection} where id = ${x.id}`;
    }
  }

  for (const x of s.cards) {
    const c = s.changed(`card:${x.id}`, x);
    if (!c) continue;
    const score = jsonb(tx, { ...x.score, meta: x.meta });
    if (c === "new") {
      await tx`
        insert into cards (id, trip_id, type, slot_id, payload, score, state, shown_at, created_at)
        values (${x.id}, ${tripId}, ${x.payload.type}, ${x.slotId}, ${jsonb(tx, x.payload)}, ${score}, ${x.state}, ${x.shownAt}, ${x.createdAt})`;
    } else {
      await tx`update cards set payload = ${jsonb(tx, x.payload)}, score = ${score}, state = ${x.state}, shown_at = ${x.shownAt}, slot_id = ${x.slotId} where id = ${x.id}`;
    }
  }

  for (const x of s.tasks) {
    const c = s.changed(`task:${x.id}`, taskCore(x));
    if (!c) continue;
    if (c === "new") {
      await tx`
        insert into tasks (id, run_id, trip_id, agent, slot_id, status, attempt, idempotency_key, input, output, error, progress, started_at, finished_at, queue)
        values (${x.id}, ${x.runId}, ${tripId}, ${x.agent}, ${x.slotId}, ${x.status}, ${x.attempt}, ${x.key}, ${jsonb(tx, x.input ?? {})},
          ${x.output === undefined ? null : jsonb(tx, x.output)}, ${x.error}, ${jsonb(tx, x.progress)}, ${x.startedAt}, ${x.finishedAt}, ${queueName()})`;
    } else if (x.output !== undefined) {
      await tx`update tasks set status = ${x.status}, attempt = ${x.attempt}, error = ${x.error}, output = ${jsonb(tx, x.output)}, started_at = ${x.startedAt}, finished_at = ${x.finishedAt} where id = ${x.id}`;
    } else {
      await tx`update tasks set status = ${x.status}, attempt = ${x.attempt}, error = ${x.error}, started_at = ${x.startedAt}, finished_at = ${x.finishedAt} where id = ${x.id}`;
    }
  }

  if (s.changed("taste", s.taste)) {
    await tx`
      insert into taste_profiles (trip_id, traits, evidence) values (${tripId}, ${jsonb(tx, s.taste.traits)}, ${jsonb(tx, s.taste.evidence)})
      on conflict (trip_id) do update set traits = excluded.traits, evidence = excluded.evidence, updated_at = now()`;
  }

  for (const m of s.memoryOps) {
    if (m.drop && m.drop.length > 0) await tx`delete from memories where user_id = ${s.trip.ownerId} and key in ${tx(m.drop)}`;
    await tx`
      insert into memories (user_id, key, value, hard, source, confidence, evidence)
      values (${s.trip.ownerId}, ${m.key}, ${jsonb(tx, m.value ?? null)}, false, 'confirmed', 0.9, ${jsonb(tx, [{ label: m.label, tripId, title: s.trip.title, at: new Date().toISOString(), ...(m.from ? { from: m.from } : {}) }])})
      on conflict (user_id, key) do update set value = excluded.value, source = 'confirmed', confidence = greatest(memories.confidence, 0.9),
        evidence = memories.evidence || excluded.evidence, updated_at = now()`;
  }

  // Usage is rolled up per run; the per-call cost_ledger rows are written by the worker that made the calls.
  for (const c of s.costRows) {
    const u = c.usage;
    const n = (k: string): number => (typeof u[k] === "number" && Number.isFinite(u[k] as number) ? (u[k] as number) : 0);
    const runId = s.task(c.taskId)?.runId;
    if (!runId) continue;
    await tx`
      update runs set updated_at = now(), usage = jsonb_build_object(
        'tasks', coalesce((usage->>'tasks')::int, 0) + 1,
        'inputTokens', coalesce((usage->>'inputTokens')::numeric, 0) + ${n("inputTokens")}::numeric,
        'outputTokens', coalesce((usage->>'outputTokens')::numeric, 0) + ${n("outputTokens")}::numeric,
        'cacheReadTokens', coalesce((usage->>'cacheReadTokens')::numeric, 0) + ${n("cacheReadTokens")}::numeric,
        'searches', coalesce((usage->>'searches')::numeric, 0) + ${n("searches")}::numeric,
        'apiCalls', coalesce((usage->>'apiCalls')::numeric, 0) + ${n("apiCalls")}::numeric,
        'usd', coalesce((usage->>'usd')::numeric, 0) + ${n("usd")}::numeric)
      where id = ${runId}`;
  }

  // Ledger: seq is assigned by append_event; under the per-trip lock it must match what reducers predicted.
  let seq = s.trip.lastSeq;
  for (const e of s.events) {
    const rows = await tx`select public.append_event(${tripId}, ${e.type}, ${jsonb(tx, e.actor)}, ${jsonb(tx, e.payload ?? {})}, ${e.causedBy == null ? null : jsonb(tx, e.causedBy)}) as seq`;
    const got = Number(rows[0]?.seq);
    if (got !== seq + 1) throw new Error(`ledger seq mismatch for trip ${tripId}: expected ${seq + 1}, got ${got}`);
    seq = got;
  }
  s.trip.lastSeq = seq;
  s.events = [];

  await tx`
    update trips set status = ${s.trip.status}, title = ${s.trip.title}, brief = ${jsonb(tx, s.trip.brief)}, version = ${s.trip.version},
      progress = ${jsonb(tx, s.trip.progress)}, next_action = ${jsonb(tx, s.meta)}, share_token = ${s.trip.shareToken}, updated_at = now()
    where id = ${tripId}`;

  const queue = queueName();
  for (const taskId of s.enqueue) await tx`select pgmq.send(${queue}, ${jsonb(tx, { taskId })})`;
  s.enqueue = [];
  return seq;
}
