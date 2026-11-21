import { JOURNEY_FLAGS } from "@trip/engine";
import { byFlags, funnel, timeToLock, type FlagBreakdown, type FlaggedTrip, type FunnelRow, type Mode, type TimeToLock } from "@/lib/insights";
import type { Db } from "./engine";

export interface AgentCost { agent: string; calls: number; usd: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; searches: number; apiCalls: number }
export interface AgentLatency {
  agent: string;
  real: { n: number; p50: number | null; p90: number | null };
  mock: { n: number; p50: number | null; p90: number | null };
  total: number; failed: number; cancelled: number; retried: number;
  /** From the ledger: retry attempts, tasks brought back for a second use, and failures recorded as events. */
  retryEvents: number; revived: number; failEvents: number;
  /** Running right now with no heartbeat for longer than a worker's reporting interval allows. */
  stalled: number;
}
export interface Reliability {
  /** Slots that ended in "failed", by kind (a failed dining search asks the traveler: retry or skip). */
  slotFailures: { slot: string; count: number }[];
  /** Why slots were reopened: the traveler asked, an upstream change moved an agreed plan, or a pick stopped holding. */
  reopened: { reason: string; count: number }[];
  notices: { created: number; answered: number };
  discoveriesUnplaced: number;
  slotsWaived: number;
  heartbeatTracked: number;
  stalledNow: number;
}
export interface RecentTrip {
  id: string; title: string; status: string; version: number; mode: Mode; owner: string; usd: number;
  createdAt: string; lockedAt: string | null; lockSec: number | null; decided: number; required: number; shareToken: string | null;
}
export interface Insights {
  generatedAt: string;
  days: number | null;
  trips: { total: number; real: number; mock: number; unknown: number; locked: number };
  funnel: { all: FunnelRow[]; real: FunnelRow[]; mock: FunnelRow[] };
  timeToLock: { real: TimeToLock; mock: TimeToLock };
  /** The funnel and time to lock per value of each journey flag that was varied among these trips (trips.flags). */
  byFlags: FlagBreakdown[];
  cost: {
    totalUsd: number; realTrips: number; lockedRealTrips: number;
    /** All real spend (abandoned trips included) divided by the real trips that locked: what a finished plan costs to produce. */
    perLockedTripUsd: number | null;
    /** Average spend of a real trip that did lock. */
    avgLockedTripUsd: number | null;
    medianTripUsd: number | null; maxTripUsd: number | null;
    byAgent: AgentCost[];
  };
  agents: AgentLatency[];
  reliability: Reliability;
  engagement: {
    duels: { shown: number; answered: number; skipped: number };
    decisions: { total: number; delegated: number };
    delegateActions: number;
    refines: { slot: string; count: number; trips: number }[];
    undo: number; express: { uses: number; trips: number };
    says: number; rejects: number; reopens: number; amends: number;
    discoveries: { shown: number; accepted: number; declined: number };
    tripsWithActions: number;
  };
  recent: RecentTrip[];
}

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const numOrNull = (v: unknown): number | null => (v == null ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

/**
 * Everything on /admin, computed from the ledger tables in a handful of read-only queries.
 * A trip is "mock" when its cost_ledger rows carry model 'mock', "real" when any row carries a real model,
 * and "unknown" when no agent has reported yet.
 */
export async function loadInsights(db: Db, opts: { days?: number | null } = {}): Promise<Insights> {
  const days = opts.days != null && opts.days > 0 ? Math.min(3650, Math.floor(opts.days)) : null;
  const since = days ? new Date(Date.now() - days * 86_400_000) : new Date(0);

  return db.begin("read only", async (sql) => {
    // Per-trip mode, spend and the first time each funnel step was reached.
    const tripRows = await sql`
      with scope as (select * from trips where created_at >= ${since}),
      spend as (
        select s.id,
          count(c.id) filter (where c.model is not null and c.model <> 'mock') as real_rows,
          count(c.id) filter (where c.model = 'mock') as mock_rows,
          coalesce(sum(c.usd), 0) as usd
        from scope s left join cost_ledger c on c.trip_id = s.id group by s.id
      ),
      dec as (
        select e.trip_id, e.payload->>'slotId' as slot_id, min(e.created_at) as at
        from trip_events e join scope s on s.id = e.trip_id where e.type = 'decision.made' group by 1, 2
      ),
      stays as (
        select sl.trip_id, count(*) as n, count(d.at) as decided, max(d.at) as at
        from slots sl join scope s on s.id = sl.trip_id
        left join dec d on d.trip_id = sl.trip_id and d.slot_id = sl.slot_id
        where sl.kind = 'stay' group by 1
      ),
      locks as (
        select e.trip_id, min(e.created_at) as at from trip_events e join scope s on s.id = e.trip_id where e.type = 'trip.locked' group by 1
      )
      select s.id, s.title, s.status, s.version, s.share_token, s.created_at, s.progress, s.flags,
        case when sp.real_rows > 0 then 'real' when sp.mock_rows > 0 then 'mock' else 'unknown' end as mode,
        sp.usd,
        case when u.is_anonymous then 'guest' else coalesce(u.email, 'unknown') end as owner,
        (select at from dec where trip_id = s.id and slot_id = 'brief') as brief_at,
        (select at from dec where trip_id = s.id and slot_id = 'route') as route_at,
        (select at from dec where trip_id = s.id and slot_id = 'flights') as flights_at,
        (select at from stays where trip_id = s.id and n > 0 and decided = n) as stays_at,
        (select at from dec where trip_id = s.id and slot_id = 'days') as days_at,
        l.at as locked_at
      from scope s
      join spend sp on sp.id = s.id
      left join locks l on l.trip_id = s.id
      left join auth.users u on u.id = s.owner_id
      order by s.created_at desc`;

    const milestones: FlaggedTrip[] = tripRows.map((r) => ({
      id: String(r.id), mode: r.mode as Mode, created: iso(r.created_at) as string,
      brief: iso(r.brief_at), route: iso(r.route_at), flights: iso(r.flights_at), stays: iso(r.stays_at), days: iso(r.days_at), locked: iso(r.locked_at),
      flags: r.flags && typeof r.flags === "object" && !Array.isArray(r.flags) ? (r.flags as Record<string, unknown>) : null,
    }));
    const of = (m: Mode) => milestones.filter((t) => t.mode === m);

    const costRows = await sql`
      select c.agent, count(*) as calls, coalesce(sum(c.usd), 0) as usd, coalesce(sum(c.input_tokens), 0) as input_tokens,
        coalesce(sum(c.output_tokens), 0) as output_tokens, coalesce(sum(c.cache_read_tokens), 0) as cache_read_tokens,
        coalesce(sum(c.searches), 0) as searches, coalesce(sum(c.api_calls), 0) as api_calls
      from cost_ledger c join trips t on t.id = c.trip_id
      where t.created_at >= ${since} and c.model is not null and c.model <> 'mock'
      group by c.agent order by usd desc`;

    const agentRows = await sql`
      with mode as (
        select t.id, bool_or(c.model is not null and c.model <> 'mock') as is_real
        from trips t left join cost_ledger c on c.trip_id = t.id where t.created_at >= ${since} group by t.id
      ),
      k as (
        select k.agent, k.status, k.attempt, coalesce(m.is_real, false) as is_real,
          case when k.status = 'done' and k.started_at is not null and k.finished_at is not null
               then extract(epoch from (k.finished_at - k.started_at)) * 1000 end as ms
        from tasks k join mode m on m.id = k.trip_id
      )
      select agent,
        count(*) as total,
        count(*) filter (where status = 'failed') as failed,
        count(*) filter (where status = 'cancelled') as cancelled,
        count(*) filter (where attempt > 1) as retried,
        count(ms) filter (where is_real) as real_n,
        percentile_cont(0.5) within group (order by ms) filter (where is_real) as real_p50,
        percentile_cont(0.9) within group (order by ms) filter (where is_real) as real_p90,
        count(ms) filter (where not is_real) as mock_n,
        percentile_cont(0.5) within group (order by ms) filter (where not is_real) as mock_p50,
        percentile_cont(0.9) within group (order by ms) filter (where not is_real) as mock_p90
      from k group by agent order by real_p50 desc nulls last, agent`;

    // Retries, revivals and failures as the ledger recorded them, and anything running without a recent heartbeat.
    const taskEventRows = await sql`
      select e.payload->>'agent' as agent,
        count(*) filter (where e.type = 'task.retry') as retries,
        count(*) filter (where e.type = 'task.revived') as revived,
        count(*) filter (where e.type = 'task.failed') as failed
      from trip_events e join trips t on t.id = e.trip_id
      where t.created_at >= ${since} and e.type in ('task.retry', 'task.revived', 'task.failed')
      group by 1`;
    const stalledRows = await sql`
      select k.agent, count(*) as stalled
      from tasks k join trips t on t.id = k.trip_id
      where t.created_at >= ${since} and k.status = 'running' and coalesce(k.heartbeat_at, k.started_at) < now() - interval '60 seconds'
      group by 1`;
    const [hb] = await sql`
      select count(*) filter (where k.heartbeat_at is not null) as tracked
      from tasks k join trips t on t.id = k.trip_id where t.created_at >= ${since}`;
    const slotFailRows = await sql`
      select split_part(e.payload->>'slotId', ':', 1) as slot, count(*) as count
      from trip_events e join trips t on t.id = e.trip_id
      where t.created_at >= ${since} and e.type = 'slot.failed' group by 1 order by count desc`;
    const reopenRows = await sql`
      select coalesce(e.payload->>'reason', 'unknown') as reason, count(*) as count
      from trip_events e join trips t on t.id = e.trip_id
      where t.created_at >= ${since} and e.type = 'slot.reopened' group by 1 order by count desc`;
    const [rel] = await sql`
      select
        count(*) filter (where e.type = 'notice.created') as notices,
        count(*) filter (where e.type = 'action.notice_choice') as notice_answers,
        count(*) filter (where e.type = 'discovery.unplaced') as unplaced,
        count(*) filter (where e.type = 'slot.waived') as waived
      from trip_events e join trips t on t.id = e.trip_id
      where t.created_at >= ${since} and e.type in ('notice.created', 'action.notice_choice', 'discovery.unplaced', 'slot.waived')`;
    const byAgent = new Map(taskEventRows.map((r) => [String(r.agent), r]));
    const stalledBy = new Map(stalledRows.map((r) => [String(r.agent), num(r.stalled)]));

    const [eng] = await sql`
      with ev as (
        select e.trip_id, e.type, e.payload from trip_events e join trips t on t.id = e.trip_id
        where t.created_at >= ${since} and (e.type like 'action.%' or e.type in ('decision.made', 'slot.reopened', 'trip.amending'))
      )
      select
        count(*) filter (where type = 'action.duel_pick' and payload->>'choice' in ('a', 'b')) as duel_answered,
        count(*) filter (where type = 'action.duel_pick' and payload->>'choice' = 'skip') as duel_skipped,
        count(*) filter (where type = 'decision.made' and payload->>'optionId' is not null) as decisions,
        count(*) filter (where type = 'decision.made' and payload->>'optionId' is not null and payload->>'by' in ('delegated', 'express')) as delegated,
        count(*) filter (where type = 'action.delegate') as delegate_actions,
        count(*) filter (where type = 'action.undo') as undo,
        count(*) filter (where type = 'action.express') as express,
        count(distinct trip_id) filter (where type = 'action.express') as express_trips,
        count(*) filter (where type = 'action.say') as says,
        count(*) filter (where type = 'action.reject') as rejects,
        count(*) filter (where type in ('action.reopen', 'slot.reopened')) as reopens,
        count(*) filter (where type in ('action.amend', 'trip.amending')) as amends,
        count(*) filter (where type = 'action.discovery' and payload->>'accept' = 'true') as disc_accepted,
        count(*) filter (where type = 'action.discovery' and payload->>'accept' = 'false') as disc_declined,
        count(distinct trip_id) filter (where type like 'action.%') as trips_with_actions
      from ev`;

    const [shown] = await sql`
      select count(*) filter (where c.type = 'duel') as duels, count(*) filter (where c.type = 'discovery') as discoveries
      from cards c join trips t on t.id = c.trip_id
      where t.created_at >= ${since} and (c.shown_at is not null or c.state in ('shown', 'answered'))`;

    const refineRows = await sql`
      select split_part(e.payload->>'slotId', ':', 1) as slot, count(*) as count, count(distinct e.trip_id) as trips
      from trip_events e join trips t on t.id = e.trip_id
      where t.created_at >= ${since} and e.type = 'action.refine'
      group by 1 order by count desc`;

    const real = tripRows.filter((r) => r.mode === "real");
    const realUsd = real.map((r) => num(r.usd));
    const lockedReal = real.filter((r) => r.locked_at != null);
    const totalUsd = realUsd.reduce((a, b) => a + b, 0);
    const sorted = [...realUsd].sort((a, b) => a - b);

    return {
      generatedAt: new Date().toISOString(),
      days,
      trips: {
        total: tripRows.length, real: real.length, mock: tripRows.filter((r) => r.mode === "mock").length,
        unknown: tripRows.filter((r) => r.mode === "unknown").length, locked: tripRows.filter((r) => r.locked_at != null).length,
      },
      funnel: { all: funnel(milestones), real: funnel(of("real")), mock: funnel(of("mock")) },
      timeToLock: { real: timeToLock(milestones, "real"), mock: timeToLock(milestones, "mock") },
      byFlags: byFlags(milestones, JOURNEY_FLAGS),
      cost: {
        totalUsd, realTrips: real.length, lockedRealTrips: lockedReal.length,
        perLockedTripUsd: lockedReal.length > 0 ? totalUsd / lockedReal.length : null,
        avgLockedTripUsd: lockedReal.length > 0 ? lockedReal.reduce((a, r) => a + num(r.usd), 0) / lockedReal.length : null,
        medianTripUsd: sorted.length > 0 ? (sorted[Math.floor((sorted.length - 1) / 2)] as number) : null,
        maxTripUsd: sorted.length > 0 ? (sorted[sorted.length - 1] as number) : null,
        byAgent: costRows.map((r) => ({
          agent: String(r.agent ?? "unknown"), calls: num(r.calls), usd: num(r.usd), inputTokens: num(r.input_tokens), outputTokens: num(r.output_tokens),
          cacheReadTokens: num(r.cache_read_tokens), searches: num(r.searches), apiCalls: num(r.api_calls),
        })),
      },
      agents: agentRows.map((r) => ({
        agent: String(r.agent),
        real: { n: num(r.real_n), p50: numOrNull(r.real_p50), p90: numOrNull(r.real_p90) },
        mock: { n: num(r.mock_n), p50: numOrNull(r.mock_p50), p90: numOrNull(r.mock_p90) },
        total: num(r.total), failed: num(r.failed), cancelled: num(r.cancelled), retried: num(r.retried),
        retryEvents: num(byAgent.get(String(r.agent))?.retries), revived: num(byAgent.get(String(r.agent))?.revived), failEvents: num(byAgent.get(String(r.agent))?.failed),
        stalled: stalledBy.get(String(r.agent)) ?? 0,
      })),
      reliability: {
        slotFailures: slotFailRows.map((r) => ({ slot: String(r.slot ?? "unknown"), count: num(r.count) })),
        reopened: reopenRows.map((r) => ({ reason: String(r.reason), count: num(r.count) })),
        notices: { created: num(rel?.notices), answered: num(rel?.notice_answers) },
        discoveriesUnplaced: num(rel?.unplaced), slotsWaived: num(rel?.waived),
        heartbeatTracked: num(hb?.tracked), stalledNow: [...stalledBy.values()].reduce((a, b) => a + b, 0),
      },
      engagement: {
        duels: { shown: num(shown?.duels), answered: num(eng?.duel_answered), skipped: num(eng?.duel_skipped) },
        decisions: { total: num(eng?.decisions), delegated: num(eng?.delegated) },
        delegateActions: num(eng?.delegate_actions),
        refines: refineRows.map((r) => ({ slot: String(r.slot ?? "unknown"), count: num(r.count), trips: num(r.trips) })),
        undo: num(eng?.undo), express: { uses: num(eng?.express), trips: num(eng?.express_trips) },
        says: num(eng?.says), rejects: num(eng?.rejects), reopens: num(eng?.reopens), amends: num(eng?.amends),
        discoveries: { shown: num(shown?.discoveries), accepted: num(eng?.disc_accepted), declined: num(eng?.disc_declined) },
        tripsWithActions: num(eng?.trips_with_actions),
      },
      recent: tripRows.slice(0, 30).map((r) => {
        const created = iso(r.created_at) as string;
        const locked = iso(r.locked_at);
        const progress = (r.progress ?? {}) as { decided?: number; required?: number };
        return {
          id: String(r.id), title: String(r.title), status: String(r.status), version: num(r.version), mode: r.mode as Mode, owner: String(r.owner), usd: num(r.usd),
          createdAt: created, lockedAt: locked, lockSec: locked ? Math.max(0, (Date.parse(locked) - Date.parse(created)) / 1000) : null,
          decided: num(progress.decided), required: num(progress.required), shareToken: r.share_token ? String(r.share_token) : null,
        };
      }),
    } satisfies Insights;
  }) as Promise<Insights>;
}
