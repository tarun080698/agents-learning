"use client";

import {
  CommissionImportResult, PayoutsView, PayoutView, PlusCheckout, PlusStatus,
  type CommissionImportRequest, type CommissionImportRow, type Money, type PayoutAccountStatus, type ReportPartner,
} from "@trip/protocol";
import { z } from "zod";
import { call, money } from "./commerce";

/**
 * Typed calls and small pure helpers for the account-side commerce screens: Studio Plus (/plus), creator payouts
 * (/wallet) and the partner commission import (/admin/commissions). Same contract as `commerce.ts`: every call
 * resolves, and a refusal comes back as `{ ok: false, error, code }` with the server's own sentence.
 */

/* ------------------------------------------------------------------ calls */

export const fetchPlus = () => call(`/api/commerce/plus`, {}, PlusStatus, "Studio Plus did not load.");
export const startPlus = () => call(`/api/commerce/plus`, { method: "POST" }, PlusCheckout, "That did not start. Nothing was charged. Try again.");
export const cancelPlus = () => call(`/api/commerce/plus/cancel`, { method: "POST" }, PlusStatus, "That did not cancel. Try again.");
export const resumePlus = () => call(`/api/commerce/plus/resume`, { method: "POST" }, PlusStatus, "That did not go through. Plus is still set to end. Try again.");
export const plusPortal = () => call(`/api/commerce/plus/portal`, { method: "POST" }, z.object({ url: z.string().nullable() }), "The billing page did not open. Try again.");

const Onboard = z.object({ url: z.string() });
export const fetchPayouts = () => call(`/api/commerce/payouts`, {}, PayoutsView, "Payouts did not load.");
export const onboardPayouts = () => call(`/api/commerce/payouts`, { method: "POST", json: { action: "onboard" } }, Onboard, "That did not open. Try again.");
export const refreshPayouts = () => call(`/api/commerce/payouts`, { method: "POST", json: { action: "refresh" } }, PayoutsView, "That did not refresh. Try again.");
/** `amountMinor` left out pays out everything available. The key makes a double click return the same payout. */
export const requestPayout = (a: { amountMinor?: number; idempotencyKey: string }) =>
  call(`/api/commerce/payouts`, { method: "POST", json: { action: "payout", ...(a.amountMinor != null ? { amountMinor: a.amountMinor } : {}), idempotencyKey: a.idempotencyKey } }, PayoutView, "The payout did not go through. Your balance is unchanged. Try again.");

export const importCommissions = (req: CommissionImportRequest) =>
  call(`/api/commerce/admin/commissions/import`, { method: "POST", json: req }, CommissionImportResult, "That file could not be checked. Nothing was recorded.");

/* ------------------------------------------------------------------ dates */

/** "December 18, 2027", read in UTC so a period end never shifts with the viewer's zone. */
export function longDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(d);
}

/* ------------------------------------------------------------------ Studio Plus */

export type PlusPhase = "free" | "active" | "ending" | "past_due" | "ended" | "incomplete";

/**
 * Where a traveler stands. Features are gated by `entitlements` and nothing else; this only decides which words and
 * buttons the page shows. `subscribed` is the server's own answer to "is a subscription in force".
 */
export function plusPhase(s: PlusStatus): PlusPhase {
  const sub = s.subscription;
  if (s.entitlements.subscribed) {
    if (sub?.cancelAtPeriodEnd) return "ending";
    if (sub?.status === "past_due") return "past_due";
    return "active";
  }
  if (sub?.status === "canceled" || sub?.status === "expired") return "ended";
  if (sub?.status === "incomplete") return "incomplete";
  return "free";
}

export const perInterval = (i: PlusStatus["interval"]): string => (i === "year" ? "a year" : "a month");

/** Only ever send the browser to a web address: Stripe's page, or one of our own paths. */
export function safeRedirect(url: string | null | undefined, origin: string): string | null {
  if (!url) return null;
  try {
    const u = new URL(url, origin);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ payouts */

export const PAYOUT_CURRENCY = "USD";

export type AmountCheck = { ok: true; minor: number; all: boolean } | { ok: false; message: string };

/**
 * Reads what was typed into the payout field ("25", "25.5", "$1,234.50") as whole cents, with no floating point, and
 * checks it against the balance and the minimum. `all` says the amount is the whole balance, so the request can leave
 * the amount out and pay out exactly what is there when the server counts it.
 */
export function parseAmount(text: string, limits: { available: Money; minimum: Money }): AmountCheck {
  const raw = text.trim().replace(/^\$/, "").replace(/,/g, "").trim();
  if (raw === "") return { ok: false, message: "Enter an amount." };
  if (!/^\d+(\.\d*)?$/.test(raw)) return { ok: false, message: "Use numbers only, like 25.50." };
  const [whole = "0", frac = ""] = raw.split(".");
  if (frac.length > 2) return { ok: false, message: "Use dollars and cents, like 25.50." };
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(minor) || minor <= 0) return { ok: false, message: "Enter an amount above zero." };
  if (minor < limits.minimum.minor) return { ok: false, message: `Payouts start at ${money(limits.minimum)}.` };
  if (minor > limits.available.minor) return { ok: false, message: `That is more than the ${money(limits.available, { exact: true })} you can pay out.` };
  return { ok: true, minor, all: minor === limits.available.minor };
}

/** Cents as the text for the amount field: 4250 -> "42.50". */
export function amountText(minor: number): string {
  const m = Math.max(0, Math.trunc(minor));
  return `${Math.floor(m / 100)}.${String(m % 100).padStart(2, "0")}`;
}

/** Stripe's requirement names ("individual.verification.document") as a phrase. */
export function requirementLabel(name: string): string {
  const words = name.replace(/\[\d+\]/g, "").split(/[._]+/).filter(Boolean).join(" ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

export type Tone = "neutral" | "ok" | "warn" | "bad" | "info";

export const ACCOUNT_STATUS: Record<PayoutAccountStatus, { label: string; tone: Tone }> = {
  active: { label: "Ready", tone: "ok" },
  pending: { label: "Not finished", tone: "warn" },
  restricted: { label: "Needs details", tone: "warn" },
  disabled: { label: "Not available", tone: "bad" },
};

export const PAYOUT_STATUS: Record<PayoutView["status"], { label: string; tone: Tone; note: string }> = {
  processing: { label: "On its way", tone: "info", note: "Sent. It can take a few days to reach your bank." },
  paid: { label: "Paid", tone: "ok", note: "Sent to your payout account." },
  failed: { label: "Failed", tone: "bad", note: "It never left. The amount is back in your balance." },
  returned: { label: "Returned", tone: "warn", note: "Your bank sent it back. The amount is back in your balance." },
};

/* ------------------------------------------------------------------ commission import */

export const MAX_CSV_CHARS = 2_000_000;

export const PARTNERS: { id: ReportPartner; name: string; hint: string }[] = [
  { id: "getyourguide", name: "GetYourGuide", hint: "Activities. Commission export from the partner portal." },
  { id: "viator", name: "Viator", hint: "Activities. Booking commission report." },
  { id: "awin", name: "Awin", hint: "Booking.com stays. Transactions export." },
];
export const partnerName = (p: ReportPartner): string => PARTNERS.find((x) => x.id === p)?.name ?? p;

/** How many data rows the text holds: every non-empty line after the header. */
export function csvDataRows(csv: string): number {
  const lines = csv.split(/\r\n|\r|\n/).filter((l) => l.trim() !== "");
  return Math.max(0, lines.length - 1);
}

export const FIELD_LABEL: Record<string, string> = {
  externalId: "Booking ID", status: "Status", commission: "Commission", booking: "Booking value", currency: "Currency",
  clickRef: "Click reference", occurredAt: "Booked on", travelDate: "Travel date", advertiserId: "Advertiser",
};

export type RowEffect = { text: string; tone: Tone; credits: boolean; reverses: boolean };

/** What applying a row does, in words. The author is credited only when the click reference matches one of their trips. */
export function rowEffect(r: Pick<CommissionImportRow, "action" | "status" | "existing">): RowEffect {
  if (r.action === "skip") return { text: "Skipped", tone: "bad", credits: false, reverses: false };
  if (r.action === "unchanged") return { text: "No change", tone: "neutral", credits: false, reverses: false };
  if (r.action === "new") {
    if (r.status === "confirmed") return { text: "New. Credits the author", tone: "ok", credits: true, reverses: false };
    if (r.status === "reversed") return { text: "New, already cancelled. No credit", tone: "neutral", credits: false, reverses: false };
    return { text: "New. Credits once it is confirmed", tone: "info", credits: false, reverses: false };
  }
  if (r.status === "confirmed" && r.existing !== "confirmed") return { text: "Confirms it. Credits the author", tone: "ok", credits: true, reverses: false };
  if (r.status === "reversed" && r.existing === "confirmed") return { text: "Reverses it. Takes the credit back", tone: "bad", credits: false, reverses: true };
  if (r.status === "reversed") return { text: "Cancels it. Nothing was credited", tone: "warn", credits: false, reverses: false };
  return { text: "Updates the amounts", tone: "info", credits: false, reverses: false };
}

export interface ShapedRow extends CommissionImportRow { effect: RowEffect }
export type ImportFilter = "all" | "new" | "update" | "unchanged" | "skip";

export interface ShapedImport {
  partner: ReportPartner;
  applied: boolean;
  rows: ShapedRow[];
  /** Rows that applying would write: new plus update. */
  changes: number;
  tallies: { rows: number; new: number; update: number; unchanged: number; skip: number; credits: number; reverses: number };
  /** Commission on the rows that would be written, one total per currency. */
  totals: Money[];
  /** Each field and the header it was read from (null: not found in the file). */
  columns: { field: string; label: string; header: string | null }[];
  /** Fields the file does not have that matter for money. */
  missing: string[];
}

const REQUIRED_FIELDS = ["externalId", "status", "commission"] as const;

/** Turns the server's dry-run (or applied) result into what the table and the summary show. */
export function shapeImport(r: CommissionImportResult): ShapedImport {
  const rows: ShapedRow[] = r.rows.map((row) => ({ ...row, effect: rowEffect(row) }));
  const write = rows.filter((x) => x.action === "new" || x.action === "update");
  const byCurrency = new Map<string, number>();
  for (const x of write) if (x.commission) byCurrency.set(x.commission.currency, (byCurrency.get(x.commission.currency) ?? 0) + x.commission.minor);
  const columns = Object.entries(r.columns).map(([field, header]) => ({ field, label: FIELD_LABEL[field] ?? field, header }));
  return {
    partner: r.partner,
    applied: r.applied,
    rows,
    changes: write.length,
    tallies: { ...r.summary, credits: rows.filter((x) => x.effect.credits).length, reverses: rows.filter((x) => x.effect.reverses).length },
    totals: [...byCurrency.entries()].map(([currency, minor]) => ({ currency, minor })),
    columns,
    missing: REQUIRED_FIELDS.filter((f) => r.columns[f] == null).map((f) => FIELD_LABEL[f] ?? f),
  };
}

export function filterRows(rows: ShapedRow[], f: ImportFilter): ShapedRow[] {
  return f === "all" ? rows : rows.filter((r) => r.action === f);
}

/** The inputs a dry run was done for: Apply stays off until the file and partner are the same ones. */
export const importKey = (partner: ReportPartner, csv: string): string => `${partner}:${csv.length}:${csv}`;
