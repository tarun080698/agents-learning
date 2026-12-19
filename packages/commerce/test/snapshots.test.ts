import "./setup";
import { afterAll, describe, expect, it } from "vitest";
import { compareWithSource, latestSnapshot, priceWatchSweep, snapshotSweep, writeSnapshot } from "../src/index";
import { cleanup, createDb, dossier, makeTrip, makeUser } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

const lockAgain = async (tripId: string, ownerId: string, d: ReturnType<typeof dossier>, version: number): Promise<void> => {
  await db`update trips set version = ${version}, updated_at = now() where id = ${tripId}`;
  await db`select append_event(${tripId}::uuid, 'trip.locked', ${db.json({ kind: "user", id: ownerId } as never)}, ${db.json({ version, lockedAt: d.lockedAt, dossier: { ...d, version } } as never)})`;
};

describe("price snapshots at lock", () => {
  it("takes one snapshot per locked version, from the dossier stored with the lock", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner);
    await snapshotSweep(db);
    const snap = await latestSnapshot(db, trip.id);
    // Flights $1,440 + Alfama $600 + Cascais $300 + tram $12 + Pena $60.
    expect(snap).toMatchObject({ tripId: trip.id, version: 1, currency: "USD", party: 2, nights: 5, totalMinor: 241_200 });
    expect(snap!.items.map((i) => i.itemRef).sort()).toEqual(["activity:act-pena", "activity:act-tram", "flights", "stay:alfama", "stay:cascais"]);
    expect(snap!.items.find((i) => i.itemRef === "stay:alfama")).toMatchObject({ kind: "stay", amountMinor: 60_000, nights: 3 });
    expect(await writeSnapshot(db, trip.dossier)).toBe(false);

    // Re-locked with a dearer hotel: version 2 gets its own snapshot; version 1 stays as it was.
    const v2 = dossier({ tripId: trip.id, stays: [{ baseId: "alfama", name: "Memmo Alfama", perNight: 220, nights: 3 }, { baseId: "cascais", name: "Farol Hotel", perNight: 150, nights: 2 }] });
    await lockAgain(trip.id, owner, v2, 2);
    await snapshotSweep(db);
    const latest = await latestSnapshot(db, trip.id);
    expect(latest?.version).toBe(2);
    expect(latest!.items.find((i) => i.itemRef === "stay:alfama")?.amountMinor).toBe(66_000);
    const [count] = await db<{ n: number }[]>`select count(*)::int as n from price_snapshots where trip_id = ${trip.id}`;
    expect(count?.n).toBe(2);
  });

  it("records an empty snapshot when the stored plan cannot be read, so the trip is not retried", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner, { locked: false });
    await db`select append_event(${trip.id}::uuid, 'trip.locked', ${db.json({ kind: "user", id: owner } as never)}, ${db.json({ version: 1, dossier: { broken: true } } as never)})`;
    await snapshotSweep(db);
    const snap = await latestSnapshot(db, trip.id);
    expect(snap).toMatchObject({ version: 1, items: [] });
  });
});

describe("same price or better", () => {
  async function source(currency = "USD") {
    const author = await makeUser(db);
    const copier = await makeUser(db);
    const src = await makeTrip(db, author, { dossier: dossier({ currency }) });
    await writeSnapshot(db, src.dossier);
    return { author, copier, src };
  }

  it("shows the badge when the copy costs the same or less per person, flights aside", async () => {
    const { copier, src } = await source();
    const copy = await makeTrip(db, copier, { forkedFrom: src.id, dossier: dossier({ flightTotal: 2_400 }) });
    const cmp = await compareWithSource(db, { copyTripId: copy.id, copy: copy.dossier });
    expect(cmp).toMatchObject({ status: "same_or_better", badge: true, reason: null, fx: null });
    expect(cmp.source).toMatchObject({ tripId: src.id, version: 1, perPerson: { minor: 48_600, currency: "USD" } });
    expect(cmp.copy?.perPerson.minor).toBe(48_600);
  });

  it("drops the badge when a stay now costs more", async () => {
    const { copier, src } = await source();
    const d = dossier({ stays: [{ baseId: "alfama", name: "Memmo Alfama", perNight: 230, nights: 3 }, { baseId: "cascais", name: "Farol Hotel", perNight: 150, nights: 2 }] });
    const copy = await makeTrip(db, copier, { forkedFrom: src.id, dossier: d });
    const cmp = await compareWithSource(db, { copyTripId: copy.id, copy: copy.dossier });
    expect(cmp).toMatchObject({ status: "higher", badge: false });
    expect(cmp.items.find((i) => i.itemRef === "stay:alfama")?.diff?.minor).toBe(4_500);
  });

  it("converts another currency when a rate is known, and says unknown when it is not", async () => {
    const { copier, src } = await source("USD");
    const copy = await makeTrip(db, copier, { forkedFrom: src.id, dossier: dossier({ currency: "EUR" }) });
    const noRate = await compareWithSource(db, { copyTripId: copy.id, copy: copy.dossier });
    expect(noRate).toMatchObject({ status: "unknown", badge: false, reason: expect.stringMatching(/exchange rate/) });
    // Same numbers in euros: dearer when a dollar buys 0.9 euros, cheaper when it buys 1.2.
    const dearer = await compareWithSource(db, { copyTripId: copy.id, copy: copy.dossier, fx: async () => 0.9 });
    expect(dearer).toMatchObject({ status: "higher", fx: { from: "USD", to: "EUR", rate: 0.9 } });
    const cheaper = await compareWithSource(db, { copyTripId: copy.id, copy: copy.dossier, fx: async () => 1.2 });
    expect(cheaper).toMatchObject({ status: "same_or_better", badge: true });
  });

  it("is unknown for a trip that is not a copy, or whose source has no prices yet", async () => {
    const { copier, src } = await source();
    expect((await compareWithSource(db, { copyTripId: src.id, copy: src.dossier })).reason).toMatch(/not a copy/);
    const unsnapped = await makeTrip(db, await makeUser(db), { locked: false });
    const copy = await makeTrip(db, copier, { forkedFrom: unsnapped.id });
    expect((await compareWithSource(db, { copyTripId: copy.id, copy: copy.dossier })).reason).toMatch(/not been recorded/);
  });
});

describe("price watch", () => {
  // Trips far enough ahead that the running worker's own sweep (real clock) leaves them alone.
  const now = new Date("2032-02-01T00:00:00Z");

  it("re-quotes unbooked stays and sends one alert per meaningful drop", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner, { dossier: dossier({ start: "2032-03-10" }) });
    await writeSnapshot(db, trip.dossier);
    const deps = { db, env: {}, mock: { drift: -0.1, sellOutRate: 0 } };

    await priceWatchSweep(deps, { now, limit: 100 });
    const notices = async () => db<{ data: { text: string; href: string } }[]>`select data from notifications where user_id = ${owner} and kind = 'price_drop'`;
    const first = await notices();
    expect(first, "a price_drop notification (the kind comes with 20261218130000_groups.sql)").toHaveLength(1);
    expect(first[0]!.data.href).toBe(`/trips/${trip.id}?checkout=1`);
    expect(first[0]!.data.text).toMatch(/^Price drop: .+ is now \$\d+, down from \$\d+ \(and 1 more\)\.$/);
    const rows = await db<{ item_ref: string; baseline_minor: string; last_minor: string; notified_minor: string }[]>`
      select item_ref, baseline_minor, last_minor, notified_minor from price_watch where trip_id = ${trip.id} order by item_ref`;
    expect(rows.map((r) => [r.item_ref, Number(r.baseline_minor), Number(r.last_minor), Number(r.notified_minor)])).toEqual([
      ["stay:alfama", 60_000, 54_000, 54_000],
      ["stay:cascais", 30_000, 27_000, 27_000],
    ]);

    // Seven hours later at the same price: nothing new.
    await priceWatchSweep(deps, { now: new Date(now.getTime() + 7 * 3_600_000), limit: 100 });
    expect(await notices()).toHaveLength(1);
  });

  it("leaves stays that are already booked alone", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner, { dossier: dossier({ start: "2032-03-12" }) });
    await writeSnapshot(db, trip.dossier);
    await db`update trips set next_action = ${db.json({ bookings: [{ slotId: "stay:alfama", status: "attached" }] } as never)} where id = ${trip.id}`;
    await priceWatchSweep({ db, env: {}, mock: { drift: -0.1, sellOutRate: 0 } }, { now, limit: 100 });
    const rows = await db<{ item_ref: string; last_minor: string; notified_minor: string | null }[]>`select item_ref, last_minor, notified_minor from price_watch where trip_id = ${trip.id} order by item_ref`;
    expect(rows.map((r) => [r.item_ref, Number(r.last_minor), r.notified_minor == null ? null : Number(r.notified_minor)])).toEqual([
      ["stay:alfama", 60_000, null],
      ["stay:cascais", 27_000, 27_000],
    ]);
  });
});
