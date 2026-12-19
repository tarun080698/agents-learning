import type { CommissionImportResult, PlusStatus } from "@trip/protocol";
import { describe, expect, it, vi } from "vitest";
import {
  amountText, csvDataRows, filterRows, importKey, longDate, parseAmount, plusPhase, requirementLabel, rowEffect, safeRedirect, shapeImport,
} from "../commerceAccount";

// commerce.ts reaches for the app's "@/" alias, which the unit test run does not resolve; the pure helpers here never call it.
vi.mock("@/lib/apiError", () => ({ readRefusal: () => ({ message: "", code: null, retryAfterSec: null, level: null }) }));

const usd = (minor: number) => ({ minor, currency: "USD" });
const limits = { available: usd(8250), minimum: usd(2500) };

describe("payout amount", () => {
  it("reads dollars and cents as whole cents", () => {
    expect(parseAmount("25", limits)).toEqual({ ok: true, minor: 2500, all: false });
    expect(parseAmount("25.5", limits)).toEqual({ ok: true, minor: 2550, all: false });
    expect(parseAmount(" $1,234.50 ", { available: usd(200_000), minimum: usd(2500) })).toEqual({ ok: true, minor: 123_450, all: false });
    expect(parseAmount("0.1", { available: usd(100_000), minimum: usd(0) })).toEqual({ ok: true, minor: 10, all: false });
  });

  it("says when the amount is the whole balance, so the request can leave it out", () => {
    expect(parseAmount("82.50", limits)).toEqual({ ok: true, minor: 8250, all: true });
    expect(parseAmount("82.5", limits)).toMatchObject({ ok: true, all: true });
  });

  it("refuses what the server would refuse, in plain words", () => {
    const msg = (t: string) => { const r = parseAmount(t, limits); return r.ok ? null : r.message; };
    expect(msg("")).toBe("Enter an amount.");
    expect(msg("abc")).toBe("Use numbers only, like 25.50.");
    expect(msg("-5")).toBe("Use numbers only, like 25.50.");
    expect(msg("1e3")).toBe("Use numbers only, like 25.50.");
    expect(msg("12.345")).toBe("Use dollars and cents, like 25.50.");
    expect(msg("0")).toBe("Enter an amount above zero.");
    expect(msg("0.00")).toBe("Enter an amount above zero.");
    expect(msg("10")).toBe("Payouts start at $25.");
    expect(msg("24.99")).toBe("Payouts start at $25.");
    expect(msg("82.51")).toBe("That is more than the $82.50 you can pay out.");
  });

  it("does not drift on amounts floating point gets wrong", () => {
    const r = parseAmount("1.15", { available: usd(1000), minimum: usd(0) });
    expect(r).toEqual({ ok: true, minor: 115, all: false });
    expect(parseAmount("0.29", { available: usd(1000), minimum: usd(0) })).toMatchObject({ minor: 29 });
  });

  it("writes cents back as the field text", () => {
    expect(amountText(4250)).toBe("42.50");
    expect(amountText(5)).toBe("0.05");
    expect(amountText(0)).toBe("0.00");
  });

  it("names a Stripe requirement as a phrase", () => {
    expect(requirementLabel("individual.verification.document")).toBe("Individual verification document");
    expect(requirementLabel("external_account")).toBe("External account");
    expect(requirementLabel("representative.dob[0]")).toBe("Representative dob");
  });
});

const plus = (over: { subscribed: boolean; sub?: NonNullable<PlusStatus["subscription"]> | null }): PlusStatus => ({
  entitlements: { plus: true, subscribed: over.subscribed, enforced: false, priceWatchLimit: null, groupMax: 12, offlineDossier: true },
  subscription: over.sub ?? null, price: usd(3900), interval: "year", mode: "mock", demo: true, features: [],
});
const sub = (status: NonNullable<PlusStatus["subscription"]>["status"], cancelAtPeriodEnd = false): NonNullable<PlusStatus["subscription"]> =>
  ({ status, provider: "mock", mode: "mock", currentPeriodEnd: "2027-12-18T10:00:00.000Z", cancelAtPeriodEnd });

describe("studio plus phase", () => {
  it("follows what the server says is in force", () => {
    expect(plusPhase(plus({ subscribed: false }))).toBe("free");
    expect(plusPhase(plus({ subscribed: true, sub: sub("active") }))).toBe("active");
    expect(plusPhase(plus({ subscribed: true, sub: sub("trialing") }))).toBe("active");
    expect(plusPhase(plus({ subscribed: true, sub: sub("active", true) }))).toBe("ending");
    expect(plusPhase(plus({ subscribed: true, sub: sub("past_due") }))).toBe("past_due");
    expect(plusPhase(plus({ subscribed: false, sub: sub("canceled", true) }))).toBe("ended");
    expect(plusPhase(plus({ subscribed: false, sub: sub("expired") }))).toBe("ended");
    expect(plusPhase(plus({ subscribed: false, sub: sub("incomplete") }))).toBe("incomplete");
  });

  it("reads the period end in UTC", () => {
    expect(longDate("2027-12-18T23:30:00.000Z")).toBe("December 18, 2027");
    expect(longDate(null)).toBe("");
    expect(longDate("nonsense")).toBe("");
  });

  it("only sends the browser to web addresses", () => {
    expect(safeRedirect("https://checkout.stripe.com/c/pay/cs_test_1", "http://localhost:4100")).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    expect(safeRedirect("/wallet?payouts=return", "http://localhost:4100")).toBe("http://localhost:4100/wallet?payouts=return");
    expect(safeRedirect("javascript:alert(1)", "http://localhost:4100")).toBeNull();
    expect(safeRedirect(null, "http://localhost:4100")).toBeNull();
  });
});

const row = (line: number, over: Partial<CommissionImportResult["rows"][number]>): CommissionImportResult["rows"][number] => ({
  line, externalId: `B${line}`, status: "confirmed", commission: { minor: 840, currency: "EUR" }, booking: { minor: 8400, currency: "EUR" },
  clickRef: null, occurredAt: "2026-11-02", action: "new", existing: null, error: null, ...over,
});

const result: CommissionImportResult = {
  partner: "getyourguide", applied: false,
  columns: { externalId: "Booking ID", status: "Status", commission: "Commission", booking: "Price", currency: "Currency", clickRef: null, occurredAt: "Booking date", travelDate: null, advertiserId: null },
  rows: [
    row(2, {}),
    row(3, { status: "pending", commission: { minor: 510, currency: "EUR" } }),
    row(4, { status: "reversed", commission: { minor: 600, currency: "USD" } }),
    row(5, { action: "update", status: "confirmed", existing: "pending" }),
    row(6, { action: "update", status: "reversed", existing: "confirmed" }),
    row(7, { action: "unchanged", existing: "confirmed" }),
    row(8, { action: "skip", status: null, commission: null, booking: null, error: "Unknown status \"Mystery\"." }),
  ],
  summary: { rows: 7, new: 3, update: 2, unchanged: 1, skip: 1 },
};

describe("commission import dry run", () => {
  it("says what each row does", () => {
    expect(rowEffect({ action: "new", status: "confirmed", existing: null })).toMatchObject({ credits: true, reverses: false });
    expect(rowEffect({ action: "new", status: "pending", existing: null })).toMatchObject({ credits: false, tone: "info" });
    expect(rowEffect({ action: "new", status: "reversed", existing: null })).toMatchObject({ credits: false, reverses: false });
    expect(rowEffect({ action: "update", status: "confirmed", existing: "pending" })).toMatchObject({ credits: true });
    expect(rowEffect({ action: "update", status: "reversed", existing: "confirmed" })).toMatchObject({ reverses: true, tone: "bad" });
    expect(rowEffect({ action: "update", status: "reversed", existing: "pending" })).toMatchObject({ reverses: false, credits: false });
    expect(rowEffect({ action: "skip", status: null, existing: null }).text).toBe("Skipped");
    expect(rowEffect({ action: "unchanged", status: "confirmed", existing: "confirmed" }).text).toBe("No change");
  });

  it("counts credits and reversals, and totals only the rows that would be written, per currency", () => {
    const s = shapeImport(result);
    expect(s.changes).toBe(5);
    expect(s.tallies).toMatchObject({ rows: 7, new: 3, update: 2, unchanged: 1, skip: 1, credits: 2, reverses: 1 });
    // rows 2,3,5,6 are EUR (840 + 510 + 840 + 840); row 4 is USD; unchanged and skipped rows are left out.
    expect(s.totals).toEqual([{ currency: "EUR", minor: 3030 }, { currency: "USD", minor: 600 }]);
  });

  it("lists every column with the header it came from, and flags the ones money depends on", () => {
    const s = shapeImport(result);
    expect(s.columns.find((c) => c.field === "clickRef")).toEqual({ field: "clickRef", label: "Click reference", header: null });
    expect(s.columns.find((c) => c.field === "externalId")?.header).toBe("Booking ID");
    expect(s.missing).toEqual([]);
    expect(shapeImport({ ...result, columns: { ...result.columns, commission: null } }).missing).toEqual(["Commission"]);
  });

  it("filters rows by what happens to them", () => {
    const s = shapeImport(result);
    expect(filterRows(s.rows, "all")).toHaveLength(7);
    expect(filterRows(s.rows, "new").map((r) => r.line)).toEqual([2, 3, 4]);
    expect(filterRows(s.rows, "update").map((r) => r.line)).toEqual([5, 6]);
    expect(filterRows(s.rows, "skip").map((r) => r.line)).toEqual([8]);
  });

  it("holds nothing to apply when every row is already recorded or skipped", () => {
    const s = shapeImport({ ...result, rows: [row(7, { action: "unchanged" }), row(8, { action: "skip", error: "x" })], summary: { rows: 2, new: 0, update: 0, unchanged: 1, skip: 1 } });
    expect(s.changes).toBe(0);
    expect(s.totals).toEqual([]);
  });

  it("counts data rows after the header and ignores blank lines", () => {
    expect(csvDataRows("")).toBe(0);
    expect(csvDataRows("a,b")).toBe(0);
    expect(csvDataRows("a,b\n1,2\n\n3,4\r\n")).toBe(2);
  });

  it("ties a dry run to the partner and file it was done for", () => {
    expect(importKey("viator", "a")).toBe(importKey("viator", "a"));
    expect(importKey("viator", "a")).not.toBe(importKey("awin", "a"));
    expect(importKey("viator", "a")).not.toBe(importKey("viator", "a\n"));
  });
});
