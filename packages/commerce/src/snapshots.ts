import { Dossier } from "@trip/protocol";
import type { PriceCompareItem, PriceComparison, PricedKind } from "@trip/protocol";
import { iso, isUuid, jsonb, num, numOrNull, type Db, type Sql } from "./db";
import { convertMinor, normCurrency } from "./money";
import { partyOf, planItems, readRoute, type PlanDossier, type PlanItem } from "./plan";

/*
 * Price snapshots: what each priced item (flights, stays, activities) cost when a trip was locked. Taken by a worker
 * sweep over "locked trips without a snapshot for their version", from the dossier the engine stored with the lock, so
 * every lock path is covered without touching the engine. A copy compares today's prices with its source's snapshot.
 */

/** Units of `to` per 1 unit of `from`, or null when unknown. */
export type FxLookup = (from: string, to: string) => Promise<number | null>;

export interface Snapshot {
  tripId: string;
  version: number;
  currency: string;
  party: number;
  nights: number | null;
  totalMinor: number;
  lockedAt: string | null;
  capturedAt: string;
  items: SnapshotItem[];
}
export interface SnapshotItem { itemRef: string; kind: PricedKind; label: string; amountMinor: number; currency: string; nights: number | null; freshness: string | null; details: Record<string, unknown> }

const tripNights = (d: PlanDossier): number | null => {
  if (d.brief.nights != null && d.brief.nights > 0) return d.brief.nights;
  const r = readRoute(d);
  return r ? r.bases.reduce((a, b) => a + b.nights, 0) : null;
};

/** The snapshot a dossier gives (pure). */
export function snapshotOf(d: PlanDossier): Omit<Snapshot, "capturedAt"> {
  const items = planItems(d).map((i): SnapshotItem => ({ itemRef: i.itemRef, kind: i.kind, label: i.label, amountMinor: i.amountMinor, currency: i.currency, nights: i.nights, freshness: i.freshness, details: i.details as unknown as Record<string, unknown> }));
  return {
    tripId: d.tripId, version: d.version, currency: normCurrency(d.budget.currency), party: partyOf(d), nights: tripNights(d),
    totalMinor: items.reduce((a, i) => a + i.amountMinor, 0), lockedAt: d.lockedAt, items,
  };
}

/** Stores a snapshot once per trip version (a second call for the same version does nothing). */
export async function writeSnapshot(db: Db, d: PlanDossier, o: { tripId?: string; version?: number } = {}): Promise<boolean> {
  const s = snapshotOf(d);
  const tripId = o.tripId ?? s.tripId;
  const version = o.version ?? s.version;
  if (!isUuid(tripId)) return false;
  return db.begin(async (tx) => {
    const [head] = await tx`
      insert into price_snapshots (trip_id, trip_version, currency, party, nights, total_minor, locked_at)
      values (${tripId}, ${version}, ${s.currency}, ${s.party}, ${s.nights}, ${s.totalMinor}, ${s.lockedAt})
      on conflict (trip_id, trip_version) do nothing returning trip_id`;
    if (!head) return false;
    for (const i of s.items) {
      await tx`
        insert into price_snapshot_items (trip_id, trip_version, item_ref, kind, label, amount_minor, currency, nights, freshness, details)
        values (${tripId}, ${version}, ${i.itemRef}, ${i.kind}, ${i.label.slice(0, 200)}, ${i.amountMinor}, ${i.currency}, ${i.nights}, ${i.freshness}, ${jsonb(tx, i.details)})
        on conflict do nothing`;
    }
    return true;
  });
}

/**
 * The sweep: every locked trip whose current version has no snapshot gets one, from the dossier stored with its
 * latest lock. A trip whose stored dossier cannot be read still gets an empty snapshot, so it is not looked at again.
 */
export async function snapshotSweep(db: Db, o: { limit?: number } = {}): Promise<{ taken: number; empty: number }> {
  const rows = await db<{ id: string; version: number; payload: { version?: number; dossier?: unknown } | null }[]>`
    select t.id, t.version, e.payload from trips t
    join lateral (select payload from trip_events e where e.trip_id = t.id and e.type = 'trip.locked' order by e.seq desc limit 1) e on true
    where t.status in ('ready', 'booked', 'traveling', 'completed') and t.version > 0
      and not exists (select 1 from price_snapshots p where p.trip_id = t.id and p.trip_version = t.version)
    order by t.updated_at desc limit ${o.limit ?? 50}`;
  let taken = 0;
  let empty = 0;
  for (const r of rows) {
    if (Number(r.payload?.version ?? r.version) !== r.version) continue; // a re-lock in flight: next pass
    const parsed = Dossier.safeParse(r.payload?.dossier);
    try {
      if (parsed.success) {
        if (await writeSnapshot(db, parsed.data, { tripId: r.id, version: r.version })) taken += 1;
      } else {
        await db`insert into price_snapshots (trip_id, trip_version, currency, party) values (${r.id}, ${r.version}, 'USD', 1) on conflict do nothing`;
        empty += 1;
      }
    } catch (err) {
      // The trip was deleted while the sweep ran (foreign key violation): nothing to snapshot.
      if ((err as { code?: string }).code !== "23503") throw err;
    }
  }
  return { taken, empty };
}

/** The latest snapshot of a trip, or null. */
export async function latestSnapshot(db: Sql, tripId: string): Promise<Snapshot | null> {
  if (!isUuid(tripId)) return null;
  const [h] = await db<{ trip_version: number; currency: string; party: number; nights: number | null; total_minor: string; locked_at: Date | null; captured_at: Date }[]>`
    select trip_version, currency, party, nights, total_minor, locked_at, captured_at from price_snapshots where trip_id = ${tripId} order by trip_version desc limit 1`;
  if (!h) return null;
  const items = await db<{ item_ref: string; kind: PricedKind; label: string; amount_minor: string; currency: string; nights: number | null; freshness: string | null; details: Record<string, unknown> }[]>`
    select item_ref, kind, label, amount_minor, currency, nights, freshness, details from price_snapshot_items where trip_id = ${tripId} and trip_version = ${h.trip_version} order by item_ref`;
  return {
    tripId, version: h.trip_version, currency: h.currency, party: h.party, nights: numOrNull(h.nights), totalMinor: num(h.total_minor),
    lockedAt: h.locked_at ? iso(h.locked_at) : null, capturedAt: iso(h.captured_at),
    items: items.map((i) => ({ itemRef: i.item_ref, kind: i.kind, label: i.label, amountMinor: num(i.amount_minor), currency: i.currency, nights: numOrNull(i.nights), freshness: i.freshness, details: i.details ?? {} })),
  };
}

/* ------------------------------------------------------------------ */
/* Copy vs source                                                       */
/* ------------------------------------------------------------------ */

/** Flights are shown but never counted in the badge: fares swing too much to promise anything about them. */
export const COUNTED: ReadonlySet<PricedKind> = new Set<PricedKind>(["stay", "activity"]);

/**
 * The author's price for one item, scaled to a party of `party` people (and, for a stay, `nights` nights), in the
 * snapshot's currency. Per person, and per night for stays. Null when it cannot be scaled.
 */
export function authorPriceFor(item: Pick<SnapshotItem, "kind" | "amountMinor" | "nights">, snap: Pick<Snapshot, "party">, target: { party: number; nights: number | null }): number | null {
  if (snap.party <= 0 || target.party <= 0) return null;
  if (item.kind === "stay") {
    if (!item.nights || !target.nights) return null;
    return Math.round((item.amountMinor / snap.party / item.nights) * target.nights * target.party);
  }
  return Math.round((item.amountMinor / snap.party) * target.party);
}

const perPerson = (minor: number, party: number): number => Math.round(minor / Math.max(1, party));

/** Compares a copy's plan as it is now with the source trip's snapshot (pure; see `compareWithSource`). */
export function compareItems(copy: PlanItem[], copyParty: number, snap: Snapshot, rate: number, currency: string, sourceTripId: string): PriceComparison {
  const src = new Map(snap.items.map((i) => [i.itemRef, i] as const));
  const mine = new Map(copy.map((i) => [i.itemRef, i] as const));
  const refs = [...new Set([...copy.map((i) => i.itemRef), ...snap.items.map((i) => i.itemRef)])];
  const items: PriceCompareItem[] = [];
  let srcTotal = 0;
  let copyTotal = 0;
  let matched = 0;
  for (const ref of refs) {
    const s = src.get(ref);
    const c = mine.get(ref);
    const kind = (c?.kind ?? s?.kind) as PricedKind;
    const scaled = s ? authorPriceFor(s, snap, { party: copyParty, nights: c?.nights ?? s.nights }) : null;
    const srcPP = scaled == null ? null : perPerson(convertMinor(scaled, s!.currency, currency, rate), copyParty);
    const copyPP = c ? perPerson(c.amountMinor, copyParty) : null;
    const counted = COUNTED.has(kind);
    items.push({
      itemRef: ref, kind, label: c?.label ?? s?.label ?? ref, counted,
      source: srcPP == null ? null : { minor: srcPP, currency },
      copy: copyPP == null ? null : { minor: copyPP, currency },
      diff: srcPP == null || copyPP == null ? null : { minor: copyPP - srcPP, currency },
    });
    if (counted && srcPP != null && copyPP != null) { srcTotal += srcPP; copyTotal += copyPP; matched += 1; }
  }
  const fx = snap.currency === currency ? null : { from: snap.currency, to: currency, rate };
  if (matched === 0) {
    return { status: "unknown", badge: false, reason: "No stays or activities to compare with the original trip yet.", source: null, copy: null, items, fx };
  }
  const better = copyTotal <= srcTotal;
  return {
    status: better ? "same_or_better" : "higher", badge: better, reason: null,
    source: { tripId: sourceTripId, version: snap.version, capturedAt: snap.capturedAt, perPerson: { minor: srcTotal, currency } },
    copy: { perPerson: { minor: copyTotal, currency } },
    items, fx,
  };
}

const unknown = (reason: string): PriceComparison => ({ status: "unknown", badge: false, reason, source: null, copy: null, items: [], fx: null });

/** The trip a copy was made from, when it was. */
export async function sourceOf(db: Sql, tripId: string): Promise<{ sourceTripId: string | null; authorId: string; forkerId: string } | null> {
  if (!isUuid(tripId)) return null;
  const [f] = await db<{ source_trip_id: string | null; author_id: string; forker_id: string }[]>`select source_trip_id, author_id, forker_id from trip_forks where fork_trip_id = ${tripId}`;
  return f ? { sourceTripId: f.source_trip_id, authorId: f.author_id, forkerId: f.forker_id } : null;
}

/**
 * "Same price or better": the copy's current price per person (stays and activities) against what its source cost
 * when it was locked. Another currency is converted when `fx` knows the rate; otherwise the answer is unknown.
 */
export async function compareWithSource(db: Sql, a: { copyTripId: string; copy: PlanDossier; fx?: FxLookup | null }): Promise<PriceComparison> {
  const f = await sourceOf(db, a.copyTripId);
  if (!f) return unknown("This trip is not a copy of another trip.");
  if (!f.sourceTripId) return unknown("The original trip is no longer available.");
  const snap = await latestSnapshot(db, f.sourceTripId);
  if (!snap || snap.items.length === 0) return unknown("The original trip's prices have not been recorded yet.");
  const currency = normCurrency(a.copy.budget.currency);
  let rate = 1;
  if (snap.currency !== currency) {
    const r = a.fx ? await a.fx(snap.currency, currency).catch(() => null) : null;
    if (!r || !Number.isFinite(r) || r <= 0) return unknown(`The original trip was priced in ${snap.currency}, and no exchange rate to ${currency} is available.`);
    rate = r;
  }
  return compareItems(planItems(a.copy), partyOf(a.copy), snap, rate, currency, f.sourceTripId);
}
