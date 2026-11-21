import type { Db, EngineApi } from "./engine";

export interface TripExtra {
  /** First photo the trip has: the chosen stay if it has one, then any stay, then any other researched place. */
  photo: string | null;
  /** Locked total, or the running total of what is decided so far. */
  total: number | null;
  currency: string | null;
  /** True when `total` is the locked plan's figure rather than a running sum. */
  final: boolean;
  /** The trip's home-currency rate, when it shows prices in one. */
  display: { currency: string; rate: number; asOf: string } | null;
  /** Researched by demo agents (recorded per trip by the engine; older trips are judged by their cost ledger). */
  mock: boolean;
}

const RUNNING_TOTALS = 4;

/**
 * What the trips list shows beyond the engine's TripSummary: a destination photo and a total. Read straight
 * from the ledger tables; the running total of unlocked trips comes from the engine's own budget (a few, newest first).
 */
export async function tripExtras(db: Db, userId: string, engine?: EngineApi): Promise<Record<string, TripExtra>> {
  const rows = await db<{ id: string; status: string; photo: string | null; total: string | null; currency: string | null; want: string | null; fx: { currency?: unknown; rate?: unknown; asOf?: unknown } | null; mock: boolean | null }[]>`
    select t.id, t.status,
      (select jsonb_path_query_first(o.data, '$.**.photos[0]') #>> '{}'
         from options o
        where o.trip_id = t.id and o.status <> 'rejected' and jsonb_path_exists(o.data, '$.**.photos[0]')
        order by (o.status = 'chosen') desc, (o.slot_id like 'stay:%') desc, o.created_at
        limit 1) as photo,
      l.total, l.currency,
      t.brief->'budget'->>'displayCurrency' as want, t.next_action->'fx' as fx,
      coalesce((t.next_action->>'mock')::boolean,
        exists (select 1 from cost_ledger c where c.trip_id = t.id and c.model = 'mock')
        and not exists (select 1 from cost_ledger c where c.trip_id = t.id and c.model is not null and c.model <> 'mock')) as mock
    from trips t
    left join lateral (
      select e.payload->>'total' as total, e.payload->>'currency' as currency
        from trip_events e where e.trip_id = t.id and e.type = 'trip.locked' order by e.seq desc limit 1
    ) l on true
    where t.owner_id = ${userId}
    order by t.updated_at desc
    limit 200`;

  const out: Record<string, TripExtra> = {};
  for (const r of rows) {
    const total = r.total != null && Number.isFinite(Number(r.total)) ? Number(r.total) : null;
    const photo = typeof r.photo === "string" && r.photo.startsWith("/api/photo?") ? r.photo : null;
    // The rate is the one the engine stored for this trip; it only counts while it is for the currency the brief asks for.
    const fx = r.fx && typeof r.fx.currency === "string" && typeof r.fx.rate === "number" && r.fx.rate > 0 && r.fx.currency === r.want
      ? { currency: r.fx.currency, rate: r.fx.rate, asOf: typeof r.fx.asOf === "string" ? r.fx.asOf : "" } : null;
    out[r.id] = { photo, total, currency: r.currency, final: total != null && r.status !== "planning" && r.status !== "draft", display: fx, mock: r.mock === true };
  }

  if (engine) {
    const open = rows.filter((r) => r.status === "planning").slice(0, RUNNING_TOTALS);
    await Promise.all(open.map(async (r) => {
      try {
        const view = await engine.getTripView(db, { tripId: r.id, userId });
        const extra = out[r.id];
        if (view && extra && view.budget.total > 0) { extra.total = view.budget.total; extra.currency = view.budget.currency; extra.final = false; extra.display = view.budget.display ?? extra.display; }
      } catch { /* the card simply shows no total */ }
    }));
  }
  return out;
}
