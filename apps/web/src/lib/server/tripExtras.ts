import type { Db, EngineApi } from "./engine";

export interface TripExtra {
  /** First photo the trip has: the chosen stay if it has one, then any stay, then any other researched place. */
  photo: string | null;
  /** Locked total, or the running total of what is decided so far. */
  total: number | null;
  currency: string | null;
  /** True when `total` is the locked plan's figure rather than a running sum. */
  final: boolean;
}

const RUNNING_TOTALS = 4;

/**
 * What the trips list shows beyond the engine's TripSummary: a destination photo and a total. Read straight
 * from the ledger tables; the running total of unlocked trips comes from the engine's own budget (a few, newest first).
 */
export async function tripExtras(db: Db, userId: string, engine?: EngineApi): Promise<Record<string, TripExtra>> {
  const rows = await db<{ id: string; status: string; photo: string | null; total: string | null; currency: string | null }[]>`
    select t.id, t.status,
      (select jsonb_path_query_first(o.data, '$.**.photos[0]') #>> '{}'
         from options o
        where o.trip_id = t.id and o.status <> 'rejected' and jsonb_path_exists(o.data, '$.**.photos[0]')
        order by (o.status = 'chosen') desc, (o.slot_id like 'stay:%') desc, o.created_at
        limit 1) as photo,
      l.total, l.currency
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
    out[r.id] = { photo, total, currency: r.currency, final: total != null && r.status !== "planning" && r.status !== "draft" };
  }

  if (engine) {
    const open = rows.filter((r) => r.status === "planning").slice(0, RUNNING_TOTALS);
    await Promise.all(open.map(async (r) => {
      try {
        const view = await engine.getTripView(db, { tripId: r.id, userId });
        const extra = out[r.id];
        if (view && extra && view.budget.total > 0) { extra.total = view.budget.total; extra.currency = view.budget.currency; extra.final = false; }
      } catch { /* the card simply shows no total */ }
    }));
  }
  return out;
}
