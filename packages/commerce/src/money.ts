import type { Money } from "@trip/protocol";

/* Money is integer minor units plus an ISO 4217 currency. Amounts from the plan (floats in major units) are converted once. */

const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

/** Digits after the decimal point for a currency (2 unless it is one of the zero- or three-decimal ones). */
export const exponentOf = (currency: string): number => (ZERO_DECIMAL.has(currency.toUpperCase()) ? 0 : THREE_DECIMAL.has(currency.toUpperCase()) ? 3 : 2);

export const normCurrency = (c: string | null | undefined, fallback = "USD"): string => {
  const v = (c ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(v) ? v : fallback;
};

/** 12.345 USD -> 1235 (half away from zero). */
export function toMinor(amount: number, currency: string): number {
  if (!Number.isFinite(amount)) return 0;
  const f = 10 ** exponentOf(currency);
  return Math.sign(amount) * Math.round(Math.abs(amount) * f);
}

export const fromMinor = (minor: number, currency: string): number => minor / 10 ** exponentOf(currency);

export const money = (minor: number, currency: string): Money => ({ minor: Math.trunc(minor), currency: normCurrency(currency) });

/** "$12.35", "€8", "¥1,200" in en-US. Falls back to "12.35 XYZ" for a currency Intl does not know. */
export function formatMoney(minor: number, currency: string): string {
  const e = exponentOf(currency);
  const value = fromMinor(minor, currency);
  try {
    const whole = minor % 10 ** e === 0;
    return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: whole ? 0 : e, maximumFractionDigits: e }).format(value);
  } catch {
    return `${value.toFixed(e)} ${currency}`;
  }
}

/** Minor units of one currency in another, at `rate` (units of `to` per 1 unit of `from`). */
export function convertMinor(minor: number, from: string, to: string, rate: number): number {
  if (from === to) return minor;
  return toMinor(fromMinor(minor, from) * rate, to);
}

/* ------------------------------------------------------------------ */
/* The two money rules                                                  */
/* ------------------------------------------------------------------ */

/** Creator share: 11% of our commission on a booking from a copied trip (founders' decision, 18 Dec 2026). */
export const CREATOR_SHARE_BPS = 1100;

/** The author's share of a commission, rounded down so we never pay out more than the rate. */
export function creatorShare(commissionMinor: number, bps: number = CREATOR_SHARE_BPS): number {
  if (commissionMinor <= 0 || bps <= 0) return 0;
  return Math.floor((commissionMinor * bps) / 10_000);
}

/** The match-credit cap in USD minor units ($25); half our commission caps it too. */
export const MATCH_CAP_USD_MINOR = 2_500;

/**
 * Match credit: a copied trip booked an item for more than the author paid (scaled to this party). The traveler gets
 * the difference as wallet credit, capped at the lower of the cap and half our commission on that booking, so the
 * credit always comes out of our own commission and can never lose money.
 */
export function matchCredit(a: { paidMinor: number; authorMinor: number | null; commissionMinor: number; capMinor: number }): number {
  if (a.authorMinor == null || a.paidMinor <= a.authorMinor) return 0;
  const gap = a.paidMinor - a.authorMinor;
  return Math.max(0, Math.min(gap, a.capMinor, Math.floor(Math.max(0, a.commissionMinor) / 2)));
}

/** Our commission on a booking at `bps` basis points of its price. */
export const commissionOf = (amountMinor: number, bps: number): number => Math.max(0, Math.floor((amountMinor * bps) / 10_000));
