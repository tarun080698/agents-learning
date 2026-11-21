import { AGENT_IO, TaskMessage } from "@trip/protocol";
import type { AgentId, AgentOutput } from "@trip/protocol";
import { AIRPORTS } from "./airports";
import type { ClaimedTask, Db, WorkerApi } from "./contracts";
import { jsonb, queueName } from "./db";
import { EngineError } from "./errors";
import { isActive, say } from "./ops";
import { transferKey } from "./days";
import { fxNeeded, lookupFx } from "./fx";
import { WALK_MAX_KM, haversineKm, pairKey, rememberTravel } from "./algos/geo";
import { loadFlags } from "./flags";
import { getDayTravel, getFxLookup, getTransferMeasure, isMock } from "./mode";
import { applyFailure, applyResult } from "./results";
import { tick } from "./tick";

/** A task is tried at most this many times (claims), then its slot fails. */
export const MAX_ATTEMPTS = 2;
/**
 * A `running` task whose worker has not reported in for this long may be claimed again (the worker is presumed gone).
 * Workers send a heartbeat every few seconds; a worker that never does is given the queue's old visibility timeout.
 */
const staleSeconds = (): number => Number(process.env.TASK_STALE_SECONDS ?? 20);
const silentSeconds = (): number => Number(process.env.TASK_SILENT_SECONDS ?? 180);

async function readQueue(db: Db, args: { qty: number; vtSeconds: number }): Promise<{ msgId: number; taskId: string }[]> {
  if (args.qty <= 0) return [];
  const queue = queueName();
  const rows = await db`select msg_id, message from pgmq.read(${queue}, ${Math.max(1, Math.floor(args.vtSeconds))}::integer, ${Math.floor(args.qty)}::integer)`;
  const out: { msgId: number; taskId: string }[] = [];
  for (const r of rows) {
    const msg = TaskMessage.safeParse(r.message);
    if (msg.success) out.push({ msgId: Number(r.msg_id), taskId: msg.data.taskId });
    else await db`select pgmq.archive(${queue}, ${String(r.msg_id)}::bigint)`; // not ours: park it
  }
  return out;
}

async function archiveMessage(db: Db, msgId: number): Promise<void> {
  await db`select pgmq.archive(${queueName()}, ${String(msgId)}::bigint)`;
}

async function claimTask(db: Db, taskId: string): Promise<ClaimedTask | null> {
  const rows = await db`
    update tasks set status = 'running', attempt = attempt + 1, started_at = now(), heartbeat_at = now(), error = null, queue = ${queueName()}
    where id = ${taskId}
      and (status = 'pending' or (status = 'running' and (
        (heartbeat_at is not null and heartbeat_at < now() - make_interval(secs => ${staleSeconds()}::double precision))
        or (heartbeat_at is null and started_at < now() - make_interval(secs => ${silentSeconds()}::double precision)))))
    returning id, trip_id, agent, input, attempt`;
  const r = rows[0];
  if (!r) return null;
  return { taskId: r.id as string, tripId: r.trip_id as string, agent: r.agent as AgentId, input: r.input as unknown, attempt: Number(r.attempt) };
}

async function reportProgress(db: Db, taskId: string, note: string): Promise<void> {
  const entry = [{ at: new Date().toISOString(), note: note.slice(0, 280) }];
  await db`
    update tasks
    set progress = (case when jsonb_array_length(progress) >= 20 then progress - 0 else progress end) || ${jsonb(db, entry)}
    where id = ${taskId} and status = 'running'`;
}

async function taskRef(db: Db, taskId: string): Promise<{ tripId: string; agent: AgentId } | null> {
  const rows = await db`select trip_id, agent from tasks where id = ${taskId}`;
  const r = rows[0];
  return r ? { tripId: r.trip_id as string, agent: r.agent as AgentId } : null;
}

/**
 * Real driving times between each proposed shape's airports and its first / last base, looked up before the tick
 * (never inside the transaction). Anything that cannot be measured is left to the solver's distance estimate.
 */
async function measureTransfers(out: AgentOutput<"strategist">): Promise<Record<string, number>> {
  const measure = getTransferMeasure();
  if (!measure || isMock()) return {};
  const jobs = new Map<string, Promise<number | null>>();
  for (const shape of out.shapes) {
    const first = shape.data.bases[0];
    const last = shape.data.bases[shape.data.bases.length - 1];
    const entry = AIRPORTS[shape.data.entryAirport.toUpperCase()];
    const exit = AIRPORTS[shape.data.exitAirport.toUpperCase()];
    if (first && entry) {
      const key = transferKey("in", shape.data.entryAirport, first.id);
      if (!jobs.has(key)) jobs.set(key, measure(entry, first));
    }
    if (last && exit) {
      const key = transferKey("out", shape.data.exitAirport, last.id);
      if (!jobs.has(key)) jobs.set(key, measure(last, exit));
    }
  }
  const found: Record<string, number> = {};
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 6_000));
  await Promise.all([...jobs].map(async ([key, job]) => {
    const minutes = await Promise.race([job.catch(() => null), timeout]);
    if (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0 && minutes < 600) found[key] = Math.round(minutes);
  }));
  return found;
}

/** The points of one day that need a road time: every located stop that is further than a walk from another one (eight at most). */
export function dayPoints(items: { lat: number | null; lng: number | null; type: string }[]): { lat: number; lng: number }[] {
  const seen = new Set<string>();
  const pts: { lat: number; lng: number }[] = [];
  for (const i of items) {
    if (i.lat == null || i.lng == null || (i.lat === 0 && i.lng === 0) || i.type === "arrival" || i.type === "departure") continue;
    const k = `${i.lat.toFixed(4)},${i.lng.toFixed(4)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    pts.push({ lat: i.lat, lng: i.lng });
  }
  const far = pts.filter((p) => pts.some((q) => q !== p && haversineKm(p, q) >= WALK_MAX_KM));
  return far.slice(0, 8);
}

/**
 * Measured road minutes between the stops of each day of the schedule the Composer was given, looked up before the
 * tick (never inside it): one matrix per day, skipping days that are all on foot and pairs already measured.
 * Anything that cannot be measured is left to the distance estimate.
 */
async function measureDays(db: Db, tripId: string): Promise<Record<string, number>> {
  const measure = getDayTravel();
  if (!measure || isMock()) return {};
  try {
    if (!(await loadFlags(db))["days.measured_travel"]) return {};
    const rows = await db`select next_action->'days'->'schedule' as schedule, next_action->'travel' as travel from trips where id = ${tripId}`;
    const schedule = (rows[0]?.schedule ?? []) as { items: { lat: number | null; lng: number | null; type: string }[] }[];
    const known = (rows[0]?.travel ?? {}) as Record<string, number>;
    const found: Record<string, number> = {};
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 6_000));
    await Promise.all((Array.isArray(schedule) ? schedule : []).map(async (day) => {
      const pts = dayPoints(day.items ?? []);
      if (pts.length < 2 || pts.every((a) => pts.every((b) => a === b || known[pairKey(a, b)] !== undefined))) return;
      const matrix = await Promise.race([measure(pts).catch(() => null), timeout]);
      if (!matrix) return;
      pts.forEach((a, i) => pts.forEach((b, j) => {
        const m = matrix[i]?.[j];
        if (i !== j && typeof m === "number" && Number.isFinite(m) && m > 0 && m < 600) found[pairKey(a, b)] = Math.round(m);
      }));
    }));
    return found;
  } catch {
    return {};
  }
}

/**
 * The rate for showing the trip in the traveler's home currency, looked up before the tick (never inside it) and only
 * when the trip wants one and has none yet (or has one for another currency). Null = nothing to change.
 */
async function displayRate(db: Db, tripId: string): Promise<{ currency: string; rate: number; asOf: string } | null> {
  if (!getFxLookup()) return null;
  try {
    const rows = await db`select brief->'budget' as budget, next_action->'fx' as fx from trips where id = ${tripId}`;
    const budget = (rows[0]?.budget ?? null) as { currency?: string; displayCurrency?: string | null } | null;
    if (!budget) return null;
    const need = fxNeeded({ currency: budget.currency ?? "USD", displayCurrency: budget.displayCurrency ?? null }, (rows[0]?.fx ?? null) as { currency: string; rate: number; asOf: string } | null);
    return need ? await lookupFx(need) : null;
  } catch {
    return null;
  }
}

async function completeTask(db: Db, args: { taskId: string; output: unknown; usage?: Record<string, unknown> }): Promise<void> {
  const ref = await taskRef(db, args.taskId);
  if (!ref) return;
  const schema = AGENT_IO[ref.agent]?.out;
  const parsed = schema ? schema.safeParse(args.output) : null;
  if (!parsed || !parsed.success) {
    const why = parsed ? parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : "unknown agent";
    return failTask(db, { taskId: args.taskId, error: `invalid output (${why})`, retryable: true });
  }
  const output: unknown = parsed.data;
  const transfers = ref.agent === "strategist" ? await measureTransfers(output as AgentOutput<"strategist">) : {};
  const fx = await displayRate(db, ref.tripId);
  const travel = ref.agent === "composer" ? await measureDays(db, ref.tripId) : {};
  try {
    await tick(db, ref.tripId, { kind: "agent", id: ref.agent }, (s) => {
      const task = s.task(args.taskId);
      // Cancelled (inputs changed) or already finished: the result is discarded.
      if (!task || !isActive(task)) return;
      task.status = "done";
      task.finishedAt = s.clock();
      task.error = null;
      task.output = output;
      if (args.usage) s.costRows.push({ taskId: task.id, agent: task.agent, usage: args.usage });
      // Recorded per trip, from what actually ran: a trip researched by demo agents says so wherever it is viewed.
      const model = typeof args.usage?.model === "string" ? args.usage.model : null;
      if (model) s.meta.mock = (s.meta.mock ?? false) || /^mock\b/i.test(model);
      Object.assign(s.meta.transfers, transfers);
      if (Object.keys(travel).length > 0) { s.meta.travel = { ...(s.meta.travel ?? {}), ...travel }; rememberTravel(travel); }
      if (fx) s.meta.fx = fx;
      s.event("task.done", { taskId: task.id, agent: task.agent, slotId: task.slotId });
      applyResult(s, task, output);
    });
  } catch (err) {
    if (err instanceof EngineError && err.code === "not_found") return;
    throw err;
  }
}

async function failTask(db: Db, args: { taskId: string; error: string; retryable: boolean; usage?: Record<string, unknown> }): Promise<void> {
  const ref = await taskRef(db, args.taskId);
  if (!ref) return;
  try {
    await tick(db, ref.tripId, { kind: "agent", id: ref.agent }, (s) => {
      const task = s.task(args.taskId);
      if (!task || !isActive(task)) return;
      const error = args.error.slice(0, 2000);
      // What a failed attempt spent still counts towards the run.
      if (args.usage) s.costRows.push({ taskId: task.id, agent: task.agent, usage: args.usage });
      if (args.retryable && task.attempt < MAX_ATTEMPTS) {
        task.status = "pending";
        task.error = error;
        task.startedAt = null;
        s.enqueue.push(task.id);
        s.event("task.retry", { taskId: task.id, agent: task.agent, attempt: task.attempt, error: error.slice(0, 300) });
        return;
      }
      task.status = "failed";
      task.error = error;
      task.finishedAt = s.clock();
      applyFailure(s, task, error);
    });
  } catch (err) {
    if (err instanceof EngineError && err.code === "not_found") return;
    throw err;
  }
}

/**
 * The Concierge's first sentence, shown while the intake is still writing the rest of the brief. Only for a running
 * intake task, only once, and only before the brief exists; the finished intake then does not repeat it.
 */
export async function earlyReply(db: Db, taskId: string, text: string): Promise<void> {
  const clean = text.replace(/\s+/g, " ").trim();
  const ref = await taskRef(db, taskId);
  if (!ref || ref.agent !== "intake" || !clean) return;
  try {
    await tick(db, ref.tripId, { kind: "agent", id: "intake" }, (s) => {
      const task = s.task(taskId);
      if (!task || task.status !== "running" || s.meta.intakeDone || s.meta.earlyAck) return;
      s.meta.earlyAck = clean;
      say(s, clean);
    });
  } catch (err) {
    if (err instanceof EngineError && err.code === "not_found") return;
    throw err;
  }
}

/** "Still on it": called by the worker every few seconds for each task it is running. */
export async function heartbeatTask(db: Db, taskId: string): Promise<void> {
  await db`update tasks set heartbeat_at = now() where id = ${taskId} and status = 'running'`;
}

/**
 * Hands a running task back, untouched, because its worker is stopping: it becomes pending again without using up
 * an attempt, and a fresh queue message makes it available at once. Returns false when the task was not running.
 */
export async function releaseTask(db: Db, taskId: string): Promise<boolean> {
  const rows = await db`
    update tasks set status = 'pending', attempt = greatest(attempt - 1, 0), started_at = null, heartbeat_at = null
    where id = ${taskId} and status = 'running' returning id`;
  if (rows.length === 0) return false;
  await db`select pgmq.send(${queueName()}, ${jsonb(db, { taskId })})`;
  return true;
}

/**
 * On worker start: tasks left `running` by a worker that died (no heartbeat for `staleSeconds`) go back to pending
 * and are queued again, so a restart never costs a trip the queue's visibility timeout. Only tasks of this worker's own
 * queue are taken: a mock or end-to-end worker and the real worker never adopt each other's work. Returns how many
 * were recovered.
 */
const DEFAULT_QUEUE = "agent_tasks";
export async function recoverOrphanedTasks(db: Db): Promise<number> {
  const rows = await db`
    update tasks set status = 'pending', attempt = greatest(attempt - 1, 0), started_at = null, heartbeat_at = null
    where status = 'running' and coalesce(queue, ${DEFAULT_QUEUE}) = ${queueName()}
      and coalesce(heartbeat_at, started_at) < now() - make_interval(secs => ${staleSeconds()}::double precision)
    returning id`;
  for (const r of rows) await db`select pgmq.send(${queueName()}, ${jsonb(db, { taskId: r.id as string })})`;
  return rows.length;
}

export const workerApi: WorkerApi = { readQueue, archiveMessage, claimTask, reportProgress, completeTask, failTask };
