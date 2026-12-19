import { PLUS, plusEnforced, type Env } from "./config";
import type { Db } from "./db";
import { formatMoney } from "./money";
import { notify } from "./notify";
import { ownerHasPlus } from "./plus";
import type { StayDetails } from "./plan";
import { ProviderError, stayProvider, type Fetch, type MockBehavior } from "./providers";

/*
 * Price watch: the stays of upcoming locked trips that are not booked yet are re-quoted through the stay provider's
 * rate API (never a paid agent run) every few hours. When one drops meaningfully below the price the traveler last
 * saw (the lock snapshot, or the last drop we told them about), they get one "price_drop" notification.
 * With Studio Plus enforced (PLUS_ENFORCE=1), a traveler without Plus has only their next upcoming trip watched.
 */

export const WATCH = {
  intervalHours: 6,
  /** Up to this many days ahead. */
  horizonDays: 180,
  /** A drop counts when it is at least this share of the price and at least `minDropMinor`. */
  dropShare: 0.05,
  minDropMinor: 1_000,
} as const;

interface TripRow { id: string; owner_id: string; version: number; bookings: { slotId?: string; status?: string }[] | null }
interface ItemRow { item_ref: string; kind: "stay"; label: string; amount_minor: string; currency: string; details: StayDetails }
interface WatchRow { item_ref: string; baseline_minor: string; notified_minor: string | null }

export interface WatchDeps { db: Db; env?: Env; fetch?: Fetch; mock?: MockBehavior }

export async function priceWatchSweep(deps: WatchDeps, o: { now?: Date; limit?: number; /** Only these trips (tests). */ only?: readonly string[] } = {}): Promise<{ trips: number; checked: number; dropped: number }> {
  const { db } = deps;
  const now = o.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const until = new Date(now.getTime() + WATCH.horizonDays * 86_400_000).toISOString().slice(0, 10);
  const since = new Date(now.getTime() - WATCH.intervalHours * 3_600_000);
  const limit = PLUS.free.priceWatchLimit;
  // Free tier, when enforced: only the owner's first `limit` upcoming watchable trips (by start date) are watched.
  const freeTier = plusEnforced(deps.env ?? process.env) && limit != null
    ? db`and (${ownerHasPlus(db, now)} or (
        select count(*) from trips t2 join price_snapshots s2 on s2.trip_id = t2.id and s2.trip_version = t2.version
        where t2.owner_id = t.owner_id and t2.status in ('ready', 'booked') and t2.brief->'dates'->>'start' > ${today} and t2.brief->'dates'->>'start' <= ${until}
          and (t2.brief->'dates'->>'start', t2.id) < (t.brief->'dates'->>'start', t.id)
      ) < ${limit})`
    : db``;
  const trips = await db<TripRow[]>`
    select t.id, t.owner_id, t.version, t.next_action->'bookings' as bookings from trips t
    join price_snapshots s on s.trip_id = t.id and s.trip_version = t.version
    where t.status in ('ready', 'booked') and t.brief->'dates'->>'start' > ${today} and t.brief->'dates'->>'start' <= ${until}
      and exists (select 1 from price_snapshot_items i where i.trip_id = t.id and i.trip_version = t.version and i.kind = 'stay')
      and not exists (select 1 from price_watch w where w.trip_id = t.id and w.checked_at > ${since})
      ${freeTier}
      ${o.only ? db`and t.id = any(${[...o.only]}::uuid[])` : db``}
    order by t.brief->'dates'->>'start' limit ${o.limit ?? 20}`;
  if (trips.length === 0) return { trips: 0, checked: 0, dropped: 0 };
  const provider = stayProvider({ env: deps.env, fetch: deps.fetch, mock: deps.mock });
  let checked = 0;
  let dropped = 0;
  for (const t of trips) {
    // Booked already (on the trip, or through our checkout): nothing to watch.
    const booked = new Set((Array.isArray(t.bookings) ? t.bookings : []).filter((b) => b.status === "attached" && b.slotId).map((b) => b.slotId as string));
    const ours = await db<{ item_ref: string }[]>`select i.item_ref from order_items i join orders o on o.id = i.order_id where o.trip_id = ${t.id} and i.status = 'confirmed'`;
    for (const r of ours) booked.add(r.item_ref);
    const items = await db<ItemRow[]>`
      select item_ref, kind, label, amount_minor, currency, details from price_snapshot_items where trip_id = ${t.id} and trip_version = ${t.version} and kind = 'stay'`;
    const seen = new Map((await db<WatchRow[]>`select item_ref, baseline_minor, notified_minor from price_watch where trip_id = ${t.id}`).map((w) => [w.item_ref, w] as const));
    const drops: { label: string; was: number; now: number; currency: string }[] = [];
    for (const it of items) {
      const planned = Number(it.amount_minor);
      if (booked.has(it.item_ref) || it.details?.kind !== "stay") {
        // Nothing to quote, but the trip counts as looked at (so the next pass moves on to other trips).
        await db`
          insert into price_watch (trip_id, item_ref, kind, label, currency, baseline_minor, last_minor, checked_at)
          values (${t.id}, ${it.item_ref}, 'stay', ${it.label}, ${it.currency}, ${planned}, ${planned}, ${now})
          on conflict (trip_id, item_ref) do update set checked_at = excluded.checked_at`;
        continue;
      }
      let price: number;
      try {
        const q = await provider.quote({ itemRef: it.item_ref, kind: "stay", label: it.label, plannedMinor: planned, currency: it.currency, details: it.details }, { adults: it.details.adults, children: it.details.children, rooms: it.details.rooms });
        price = q.currency === it.currency ? q.amountMinor : planned;
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        await db`
          insert into price_watch (trip_id, item_ref, kind, label, currency, baseline_minor, last_minor, checked_at)
          values (${t.id}, ${it.item_ref}, 'stay', ${it.label}, ${it.currency}, ${planned}, ${planned}, ${now})
          on conflict (trip_id, item_ref) do update set checked_at = excluded.checked_at`;
        continue;
      }
      checked += 1;
      const w = seen.get(it.item_ref);
      const baseline = w ? Number(w.baseline_minor) : planned;
      const reference = w?.notified_minor != null ? Number(w.notified_minor) : baseline;
      const drop = reference - price;
      const meaningful = drop >= WATCH.minDropMinor && drop >= reference * WATCH.dropShare;
      await db`
        insert into price_watch (trip_id, item_ref, kind, label, currency, baseline_minor, last_minor, notified_minor, checked_at, notified_at)
        values (${t.id}, ${it.item_ref}, 'stay', ${it.label}, ${it.currency}, ${baseline}, ${price}, ${meaningful ? price : null}, ${now}, ${meaningful ? now : null})
        on conflict (trip_id, item_ref) do update set last_minor = excluded.last_minor, checked_at = excluded.checked_at,
          notified_minor = coalesce(excluded.notified_minor, price_watch.notified_minor), notified_at = coalesce(excluded.notified_at, price_watch.notified_at)`;
      if (meaningful) drops.push({ label: it.label, was: reference, now: price, currency: it.currency });
    }
    if (drops.length > 0) {
      const first = drops[0]!;
      const more = drops.length > 1 ? ` (and ${drops.length - 1} more)` : "";
      await notify(db, {
        userId: t.owner_id, kind: "price_drop", tripId: t.id,
        text: `Price drop: ${first.label} is now ${formatMoney(first.now, first.currency)}, down from ${formatMoney(first.was, first.currency)}${more}.`,
        href: `/trips/${t.id}?checkout=1`,
        data: { items: drops.map((d) => ({ label: d.label, wasMinor: d.was, nowMinor: d.now, currency: d.currency })) },
      });
      dropped += drops.length;
    }
  }
  return { trips: trips.length, checked, dropped };
}
