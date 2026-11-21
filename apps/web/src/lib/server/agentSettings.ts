import { AGENT_META, ALLOWED_EFFORTS, ALLOWED_MODELS, MODEL_LABELS, MODEL_PRICES, type Effort, type ModelId } from "@trip/agents/meta";
import type { Db } from "./engine";

export interface AgentSettingRow {
  agent: string;
  name: string;
  persona: string;
  defaultModel: ModelId;
  defaultEffort: Effort;
  model: ModelId; // effective
  effort: Effort; // effective
  overridden: boolean;
  usesWeb: boolean;
  last7d: AgentRuns;
}
/** Real runs only (the ledger's model is not 'mock'). The averages are null when there is nothing to average. */
export interface AgentRuns { runs: number; usd: number; avgSeconds: number | null; avgUsd: number | null }
export interface AgentSettings {
  agents: AgentSettingRow[];
  models: { id: ModelId; label: string; input: number; output: number }[];
  efforts: readonly Effort[];
}

const isModel = (m: unknown): m is ModelId => (ALLOWED_MODELS as readonly string[]).includes(m as string);
const isEffort = (e: unknown): e is Effort => (ALLOWED_EFFORTS as readonly string[]).includes(e as string);

const NO_RUNS: AgentRuns = { runs: 0, usd: 0, avgSeconds: null, avgUsd: null };

/**
 * Runs, spend and the two averages per agent over the last `days` days, real runs only. A run is a ledger row;
 * its cost is the row's. Seconds come from the tasks those rows were written for (started to finished, completed
 * tasks only), each task counted once however many ledger rows it has.
 */
export async function loadAgentRuns(db: Db, days = 7): Promise<Map<string, AgentRuns>> {
  const since = new Date(Date.now() - Math.max(1, days) * 86_400_000);
  const rows = await db<{ agent: string | null; runs: number; usd: number; avg_seconds: number | null }[]>`
    with real as (
      select agent, task_id, usd from public.cost_ledger where created_at > ${since} and model <> 'mock'
    ),
    spend as (
      select agent, count(*)::int as runs, coalesce(sum(usd), 0)::float8 as usd from real group by agent
    ),
    took as (
      select k.agent, avg(extract(epoch from (k.finished_at - k.started_at)))::float8 as avg_seconds
      from public.tasks k
      where k.status = 'done' and k.started_at is not null and k.finished_at is not null
        and k.id in (select task_id from real where task_id is not null)
      group by k.agent
    )
    select s.agent, s.runs, s.usd, t.avg_seconds from spend s left join took t on t.agent = s.agent`;
  return new Map(rows.filter((r) => r.agent != null).map((r) => [r.agent as string, {
    runs: r.runs, usd: r.usd, avgSeconds: r.avg_seconds != null && Number.isFinite(r.avg_seconds) ? Math.max(0, r.avg_seconds) : null, avgUsd: r.runs > 0 ? r.usd / r.runs : null,
  }]));
}

export async function loadAgentSettings(db: Db): Promise<AgentSettings> {
  const [rows, spendBy] = await Promise.all([
    db<{ agent: string; model: string | null; effort: string | null }[]>`select agent, model, effort from public.agent_settings`,
    loadAgentRuns(db),
  ]);
  const byAgent = new Map(rows.map((r) => [r.agent, r]));
  const agents = Object.entries(AGENT_META).map(([agent, meta]) => {
    const o = byAgent.get(agent);
    const model = isModel(o?.model) ? o.model : meta.model;
    const effort = isEffort(o?.effort) ? o.effort : meta.effort;
    const s = spendBy.get(agent);
    return {
      agent, name: meta.name, persona: meta.persona, defaultModel: meta.model, defaultEffort: meta.effort,
      model, effort, overridden: model !== meta.model || effort !== meta.effort,
      usesWeb: meta.maxSearches > 0, last7d: s ?? NO_RUNS,
    };
  });
  return {
    agents,
    models: ALLOWED_MODELS.map((id) => ({ id, label: MODEL_LABELS[id], ...MODEL_PRICES[id] })),
    efforts: ALLOWED_EFFORTS,
  };
}

/** Saves one agent's setting. Values equal to the code default clear the override. Returns an error string or null. */
export async function saveAgentSetting(db: Db, userId: string, input: { agent?: unknown; model?: unknown; effort?: unknown }): Promise<string | null> {
  const agent = typeof input.agent === "string" ? input.agent : "";
  const meta = (AGENT_META as Record<string, (typeof AGENT_META)[keyof typeof AGENT_META]>)[agent];
  if (!meta) return "Unknown agent.";
  if (input.model != null && !isModel(input.model)) return "That model is not allowed. Choose Haiku 5.5 or Sonnet 5.5.";
  if (input.effort != null && !isEffort(input.effort)) return "Effort must be low, medium or high.";
  const model = isModel(input.model) && input.model !== meta.model ? input.model : null;
  const effort = isEffort(input.effort) && input.effort !== meta.effort ? input.effort : null;
  if (!model && !effort) {
    await db`delete from public.agent_settings where agent = ${agent}`;
    return null;
  }
  await db`
    insert into public.agent_settings (agent, model, effort, updated_at, updated_by)
    values (${agent}, ${model}, ${effort}, now(), ${userId})
    on conflict (agent) do update set model = excluded.model, effort = excluded.effort, updated_at = now(), updated_by = excluded.updated_by`;
  return null;
}

/** Sets every agent to one model (or clears all overrides when it is the default everywhere). */
export async function saveAllAgents(db: Db, userId: string, model: unknown): Promise<string | null> {
  if (!isModel(model)) return "That model is not allowed. Choose Haiku 5.5 or Sonnet 5.5.";
  for (const agent of Object.keys(AGENT_META)) {
    const err = await saveAgentSetting(db, userId, { agent, model });
    if (err) return err;
  }
  return null;
}
