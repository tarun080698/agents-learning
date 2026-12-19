import "./setup";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { balances, importCommissionReport, parseAmount, parseCsv, parseReportDate, recordClick, tripLinks } from "../src/index";
import { cleanup, createDb, makePost, makeTrip, makeUser } from "./helpers";

const db = createDb();
/** Imported rows tied to no test user or trip: removed by id. */
const imported: string[] = [];
afterAll(async () => {
  if (imported.length > 0) await db`delete from commissions where partner in ('getyourguide', 'booking') and external_id in ${db(imported)} and credit_user_id is null`;
  await cleanup(db);
  await db.end();
});

describe("reading partner CSVs", () => {
  it("handles quotes, doubled quotes, CRLF, a byte-order mark and semicolons", () => {
    expect(parseCsv('\uFEFFa,b,c\r\n1,"two, 2","say ""hi"""\r\n\r\n3,4,5')).toEqual([["a", "b", "c"], ["1", "two, 2", 'say "hi"'], ["3", "4", "5"]]);
    expect(parseCsv("a;b\n1,5;2")).toEqual([["a", "b"], ["1,5", "2"]]);
    expect(parseCsv("a\tb\nx\ty")).toEqual([["a", "b"], ["x", "y"]]);
  });

  it("reads amounts and dates the way exports write them", () => {
    expect(parseAmount("€1,234.56")).toBe(1234.56);
    expect(parseAmount("1.234,56")).toBe(1234.56);
    expect(parseAmount("12,50")).toBe(12.5);
    expect(parseAmount("1,250")).toBe(1250);
    expect(parseAmount("12.30 EUR")).toBe(12.3);
    expect(parseAmount("-4.50")).toBe(-4.5);
    expect(parseAmount("-")).toBeNull();
    expect(parseReportDate("2027-04-03", "dmy")?.toISOString().slice(0, 10)).toBe("2027-04-03");
    expect(parseReportDate("03/04/2027", "dmy")?.toISOString().slice(0, 10)).toBe("2027-04-03");
    expect(parseReportDate("03/04/2027", "mdy")?.toISOString().slice(0, 10)).toBe("2027-03-04");
    expect(parseReportDate("31/31/2027", "dmy")).toBeNull();
  });
});

describe("importing a commission report", () => {
  it("previews, applies once, and moves rows forward on a later import; a click ref credits the author", async () => {
    const author = await makeUser(db);
    const viewer = await makeUser(db);
    const trip = await makeTrip(db, author);
    const postId = await makePost(db, trip.id, author);
    const links = await tripLinks(db, { trip: { id: trip.id, ownerId: author }, dossier: trip.dossier, viewerId: viewer, postId, env: { GYG_PARTNER_ID: "GYG1" } });
    const tour = links.links.find((l) => l.partner === "getyourguide")!;
    const click = await recordClick(db, { linkId: tour.id, viewerId: viewer });
    const [a, b, c] = [`T-${randomUUID()}`, `T-${randomUUID()}`, `T-${randomUUID()}`];
    imported.push(a, b, c);
    const past = "01/02/2026";
    const future = "01/02/2031";
    const csv = [
      "Booking ID,Status,Activity date,Price,Commission,Currency,Campaign,Booking date",
      `${a},Confirmed,${future},"€1,000.00",80.00,EUR,${click!.clickId},10/01/2026`,
      `${b},Confirmed,${past},200.00,16.00,EUR,,10/01/2026`,
      `${c},Teleported,${past},200.00,16.00,EUR,,10/01/2026`,
      `,Confirmed,${past},200.00,16.00,EUR,,10/01/2026`,
    ].join("\n");

    const preview = await importCommissionReport(db, { partner: "getyourguide", csv });
    expect(preview).toMatchObject({ applied: false, summary: { rows: 4, new: 2, update: 0, unchanged: 0, skip: 2 } });
    expect(preview.columns).toMatchObject({ externalId: "Booking ID", commission: "Commission", clickRef: "Campaign", travelDate: "Activity date", advertiserId: null });
    expect(preview.rows[0]).toMatchObject({ line: 2, externalId: a, status: "pending", commission: { minor: 8_000, currency: "EUR" }, booking: { minor: 100_000 }, clickRef: click!.clickId, action: "new" });
    // Travel date passed: earned.
    expect(preview.rows[1]).toMatchObject({ externalId: b, status: "confirmed", action: "new" });
    expect(preview.rows[2]).toMatchObject({ action: "skip", error: 'Unknown status "Teleported".' });
    expect(preview.rows[3]).toMatchObject({ action: "skip", error: "No booking or transaction id." });
    expect((await db`select 1 from commissions where partner = 'getyourguide' and external_id in ${db([a, b])}`).length).toBe(0);

    const applied = await importCommissionReport(db, { partner: "getyourguide", csv, apply: true, env: {} });
    expect(applied.summary).toMatchObject({ new: 2, skip: 2 });
    const rows = await db<{ external_id: string; status: string; credit_user_id: string | null; trip_id: string | null; mode: string }[]>`
      select external_id, status, credit_user_id, trip_id, mode from commissions where partner = 'getyourguide' and external_id in ${db([a, b])} order by external_id = ${a} desc`;
    expect(rows.map((r) => [r.external_id, r.status, r.credit_user_id, r.trip_id, r.mode])).toEqual([[a, "pending", author, trip.id, "live"], [b, "confirmed", null, null, "live"]]);

    // The same file again changes nothing.
    expect((await importCommissionReport(db, { partner: "getyourguide", csv, apply: true, env: {} })).summary).toMatchObject({ new: 0, update: 0, unchanged: 2 });

    // Later: the tour happened. The author's 11% share arrives (demo credit while payouts are off).
    const later = csv.replace(`${a},Confirmed,${future}`, `${a},Completed,${future}`);
    const moved = await importCommissionReport(db, { partner: "getyourguide", csv: later, apply: true, env: {} });
    expect(moved.summary).toMatchObject({ update: 1, unchanged: 1 });
    expect(moved.rows[0]).toMatchObject({ existing: "pending", status: "confirmed", action: "update" });
    expect(await balances(db, author)).toEqual([{ currency: "EUR", demo: true, minor: 880 }]);
  });

  it("maps Awin's columns, skips other advertisers, and refuses a file that is not the partner's", async () => {
    const id = `AW-${randomUUID()}`;
    const other = `AW-${randomUUID()}`;
    imported.push(id, other);
    const csv = [
      "Transaction ID;Advertiser ID;Commission Status;Sale Amount;Commission Amount;Currency;Click Ref;Transaction Date",
      `${id};6776;pending;450,00;18,00;GBP;;03/04/2027`,
      `${other};9999;approved;100,00;5,00;GBP;;03/04/2027`,
    ].join("\n");
    const preview = await importCommissionReport(db, { partner: "awin", csv, env: { AWIN_BOOKING_MID: "6776" } });
    expect(preview.rows[0]).toMatchObject({ externalId: id, status: "pending", commission: { minor: 1_800, currency: "GBP" }, booking: { minor: 45_000 }, occurredAt: "2027-04-03T12:00:00.000Z", action: "new" });
    expect(preview.rows[1]).toMatchObject({ action: "skip", error: "Advertiser 9999 is not the one our links use." });
    await expect(importCommissionReport(db, { partner: "viator", csv: "Name,Email\nx,y" })).rejects.toMatchObject({ code: "unknown_columns" });
  });
});
