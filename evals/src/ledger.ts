/**
 * What has been spent, from the cost ledger (model calls plus the estimate for Google calls). Read-only.
 *
 *   pnpm --filter @trip/evals ledger -- --since 2026-11-21T17:00:00Z      # total and per trip since then
 *   pnpm --filter @trip/evals ledger -- --trip <tripId>                   # one trip, per agent, with tokens and timings
 */
import { createDb } from "@trip/engine";

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  const v = i < 0 ? undefined : process.argv[i + 1];
  return v && !v.startsWith("--") ? v : null;
}
const usd = (n: number): string => `$${n.toFixed(3)}`;

const db = createDb();
try {
  const tripId = arg("trip");
  if (tripId) {
    const rows = await db<{ agent: string | null; model: string | null; calls: string; input: string; output: string; cached: string; searches: string; api: string; usd: string }[]>`
      select agent, model, count(*)::text as calls, coalesce(sum(input_tokens), 0)::text as input, coalesce(sum(output_tokens), 0)::text as output,
             coalesce(sum(cache_read_tokens), 0)::text as cached, coalesce(sum(searches), 0)::text as searches, coalesce(sum(api_calls), 0)::text as api, coalesce(sum(usd), 0)::text as usd
      from cost_ledger where trip_id = ${tripId} group by agent, model order by sum(usd) desc`;
    let total = 0;
    let models = 0;
    for (const r of rows) {
      total += Number(r.usd);
      if (r.model) models += Number(r.usd);
      console.log(`${(r.agent ?? "-").padEnd(20)} ${(r.model ?? "(tools)").padEnd(18)} rows ${r.calls.padStart(3)}  in ${r.input.padStart(7)}  out ${r.output.padStart(6)}  cached ${r.cached.padStart(7)}  searches ${r.searches.padStart(2)}  api ${r.api.padStart(3)}  ${usd(Number(r.usd))}`);
    }
    console.log(`total ${usd(total)} (rows with a model ${usd(models)}, rows without ${usd(total - models)})`);
    const tasks = await db<{ agent: string; slot_id: string | null; status: string; attempt: number; started_at: Date | null; finished_at: Date | null; error: string | null }[]>`
      select agent, slot_id, status, attempt, started_at, finished_at, error from tasks where trip_id = ${tripId} order by started_at nulls last`;
    const t0 = tasks.find((t) => t.started_at)?.started_at?.getTime() ?? 0;
    for (const t of tasks) {
      const s = t.started_at?.getTime() ?? null;
      const e = t.finished_at?.getTime() ?? null;
      console.log(`  ${s == null ? "     -" : `${((s - t0) / 1000).toFixed(1).padStart(6)}s`} ${t.agent.padEnd(20)} ${(t.slot_id ?? "-").padEnd(18)} ${t.status.padEnd(9)} attempt ${t.attempt} ${s != null && e != null ? `${((e - s) / 1000).toFixed(1)}s` : ""} ${t.error ? t.error.slice(0, 160) : ""}`);
    }
  } else {
    const since = new Date(arg("since") ?? new Date(Date.now() - 24 * 3600_000).toISOString());
    const rows = await db<{ trip_id: string | null; usd: string; models: string; first: Date }[]>`
      select trip_id, coalesce(sum(usd), 0)::text as usd, coalesce(sum(usd) filter (where model is not null), 0)::text as models, min(created_at) as first
      from cost_ledger where created_at >= ${since} group by trip_id order by min(created_at)`;
    let total = 0;
    for (const r of rows) {
      total += Number(r.usd);
      console.log(`${r.first.toISOString()} ${r.trip_id ?? "(no trip)"} ${usd(Number(r.usd))} (model rows ${usd(Number(r.models))})`);
    }
    console.log(`total since ${since.toISOString()}: ${usd(total)}`);
  }
} finally {
  await db.end({ timeout: 5 });
}
