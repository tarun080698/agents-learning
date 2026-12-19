import "./setup";
import { afterAll, describe, expect, it } from "vitest";
import { kooleeOffer, kooleeReminderSweep, recordClick } from "../src/index";
import { cleanup, createDb, dossier, makeTrip, makeUser } from "./helpers";

const db = createDb();
afterAll(async () => {
  await cleanup(db);
  await db.end();
});

// Flights in 2031, so neither the running worker (real clock) nor other test files see these trips in their window.
const START = "2031-03-20";
const now = new Date("2031-03-18T12:00:00Z");

async function reminders(userId: string): Promise<{ trip_id: string; data: { text: string; href: string; airport: string } }[]> {
  return db`select trip_id, data from notifications where user_id = ${userId} and kind = 'koolee'`;
}

describe("Koolee offer", () => {
  it("gives the owner a priced, private link prefilled with the flight", async () => {
    const owner = await makeUser(db);
    const other = await makeUser(db);
    const trip = await makeTrip(db, owner, { dossier: dossier({ origin: "JFK", start: START }) });
    const offer = await kooleeOffer(db, { trip: { id: trip.id, ownerId: owner }, dossier: trip.dossier, viewerId: owner, bags: 3, env: { KOOLEE_REF: "TS2031" }, now });
    expect(offer).toMatchObject({
      eligible: true, reason: null, airport: "JFK", flightDate: START, flightTime: "19:30", pickupDate: START, bags: 3, party: 2,
      price: { base: { minor: 2_900 }, perBag: { minor: 1_500 }, total: { minor: 6_660, currency: "USD" } }, href: expect.stringMatching(/^\/go\/[\w-]+$/),
    });

    const linkId = offer.href!.slice("/go/".length);
    expect(await recordClick(db, { linkId, viewerId: other })).toBeNull();
    expect(await recordClick(db, { linkId, viewerId: null })).toBeNull();
    const click = await recordClick(db, { linkId, viewerId: owner });
    const url = new URL(click!.url);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ airport: "JFK", flight_date: START, flight_time: "19:30", bags: "3", party: "2", ref: "TS2031", utm_source: "tripstudio", ts_click: click!.clickId });

    const notMine = await kooleeOffer(db, { trip: { id: trip.id, ownerId: owner }, dossier: trip.dossier, viewerId: other, now });
    expect(notMine).toMatchObject({ eligible: false, href: null, price: null });
  });

  it("is not offered from other airports", async () => {
    const owner = await makeUser(db);
    const trip = await makeTrip(db, owner, { dossier: dossier({ origin: "BOS", start: START }) });
    const offer = await kooleeOffer(db, { trip: { id: trip.id, ownerId: owner }, dossier: trip.dossier, viewerId: owner, now });
    expect(offer).toMatchObject({ eligible: false, href: null, reason: expect.stringMatching(/JFK/) });
  });
});

describe("Koolee 72-hour reminder", () => {
  it("reminds each New York departure once, inside the 72 hours only", async () => {
    const owner = await makeUser(db);
    const jfk = await makeTrip(db, owner, { dossier: dossier({ origin: "EWR", start: START }) });
    const later = await makeTrip(db, owner, { dossier: dossier({ origin: "LGA", start: "2031-03-24" }) });
    const boston = await makeTrip(db, owner, { dossier: dossier({ origin: "BOS", start: START }) });
    const traveling = await makeTrip(db, owner, { dossier: dossier({ origin: "JFK", start: START }), status: "traveling" });

    await kooleeReminderSweep(db, { now, limit: 500 });
    const first = await reminders(owner);
    expect(first.map((r) => r.trip_id)).toEqual([jfk.id]);
    expect(first[0]!.data).toMatchObject({ airport: "EWR", href: `/trips/${jfk.id}?koolee=1`, text: expect.stringMatching(/^Flying from EWR on Thursday\? Koolee can collect your bags/) });

    // An hour later: no second reminder.
    await kooleeReminderSweep(db, { now: new Date(now.getTime() + 3_600_000), limit: 500 });
    expect(await reminders(owner)).toHaveLength(1);

    // Three days on, the later trip is inside its 72 hours.
    await kooleeReminderSweep(db, { now: new Date("2031-03-22T12:00:00Z"), limit: 500 });
    expect((await reminders(owner)).map((r) => r.trip_id).sort()).toEqual([jfk.id, later.id].sort());
    expect((await reminders(owner)).some((r) => r.trip_id === boston.id || r.trip_id === traveling.id)).toBe(false);
  });
});
