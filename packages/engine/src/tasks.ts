import { AGENT_IO } from "@trip/protocol";
import type { AgentId } from "@trip/protocol";
import { isActive } from "./ops";
import type { RunRec, TaskRec, TripState } from "./state";

export const taskKey = (agent: AgentId, slotId: string | null, hash: string): string => `${agent}:${slotId ?? "-"}:${hash}`;

export type EnsureResult = "created" | "active" | "replay" | "revived" | "skipped";

/**
 * Idempotent task creation. One row per (trip, `agent:slotId:inputsHash`):
 *  - nothing there      -> create + enqueue
 *  - pending / running  -> leave it
 *  - done               -> re-apply its stored output (no new agent call)
 *  - cancelled / failed -> revive the same row and enqueue it again
 */
export function ensureTask(s: TripState, a: { agent: AgentId; slotId: string | null; hash: string; input: unknown; speculative?: boolean; trigger?: RunRec["trigger"] }): EnsureResult {
  const key = taskKey(a.agent, a.slotId, a.hash);
  const existing = s.tasks.find((t) => t.key === key);
  if (existing) {
    if (isActive(existing)) return "active";
    if (existing.status === "done") {
      if (s.replayed.has(key)) return "skipped";
      s.replayed.add(key);
      s.replays.push(existing.id);
      return "replay";
    }
    existing.status = "pending";
    existing.attempt = 0;
    existing.error = null;
    existing.startedAt = null;
    existing.finishedAt = null;
    s.enqueue.push(existing.id);
    s.event("task.revived", { taskId: existing.id, agent: existing.agent, slotId: existing.slotId });
    return "revived";
  }
  const input: unknown = AGENT_IO[a.agent].in.parse(a.input);
  const run = s.run(a.trigger ?? (a.speculative ? "speculative" : s.meta.flags.amending ? "amend" : "user_action"));
  const task: TaskRec = {
    id: s.uuid(), runId: run.id, agent: a.agent, slotId: a.slotId, status: "pending", attempt: 0, key, error: null, progress: [],
    startedAt: null, finishedAt: null, input,
  };
  s.tasks.push(task);
  s.enqueue.push(task.id);
  s.event("task.created", { taskId: task.id, agent: a.agent, slotId: a.slotId, key, speculative: Boolean(a.speculative) });
  return "created";
}

export const hasActiveTask = (s: TripState, pred: (t: TaskRec) => boolean): boolean => s.tasks.some((t) => isActive(t) && pred(t));
