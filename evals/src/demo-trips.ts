// Lists (default) or deletes (--delete) trips planned by demo agents.
// A trip counts as demo when the engine tagged it (next_action.mock = true) or any of its agent runs used the mock model.
// Run from packages/engine: npx tsx --env-file=../../.env.local ../../scripts/demo-trips.ts [--delete]
import { createDb } from "@trip/engine";

const db = createDb();
try {
  const rows = await db<{ id: string; title: string; status: string; email: string | null; created_at: Date }[]>`
    select t.id, t.title, t.status, u.email, t.created_at
    from public.trips t left join auth.users u on u.id = t.owner_id
    where (t.next_action->>'mock') = 'true'
       or exists (select 1 from public.cost_ledger c where c.trip_id = t.id and c.model = 'mock')
    order by t.created_at`;
  const total = (await db<{ n: number }[]>`select count(*)::int as n from public.trips`)[0]!.n;
  const byOwner = new Map<string, number>();
  for (const r of rows) byOwner.set(r.email ?? "guest", (byOwner.get(r.email ?? "guest") ?? 0) + 1);
  console.log(`demo trips: ${rows.length} of ${total} trips`);
  for (const [who, n] of byOwner) console.log(`  ${who}: ${n}`);
  if (process.argv.includes("--delete") && rows.length > 0) {
    const ids = rows.map((r) => r.id);
    const gone = await db`delete from public.trips where id in ${db(ids)} returning id`;
    const left = (await db<{ n: number }[]>`select count(*)::int as n from public.trips`)[0]!.n;
    console.log(`deleted ${gone.length} trips (their cards, options, tasks and events go with them); ${left} trips remain`);
  }
} finally {
  await db.end({ timeout: 5 });
}
