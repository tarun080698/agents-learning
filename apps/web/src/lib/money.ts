/**
 * Money as the traveler reads it. Every amount in a trip is kept in one base currency (USD today). When the trip
 * carries a display rate, amounts are shown in the traveler's home currency first, with the base amount beside it
 * or on hover: "A$2,700 · ≈ $1,800". Pure functions: the React pieces are in components/ui/Money.tsx.
 */

/** `rate` is units of `currency` per 1 unit of the trip's base currency. */
export interface DisplayRate { currency: string; rate: number; asOf: string }

/**
 * The locale that sets grouping and symbol for a currency. en-US for nearly everything, on purpose: it writes the
 * dollars of other countries so they cannot be mistaken for US dollars (A$, CA$, NZ$, HK$, MX$, R$). South Asian
 * currencies are grouped in lakhs and crores (₹1,51,560), which is how they are written at home.
 */
const LOCALES: Record<string, string> = { INR: "en-IN", NPR: "en-IN", BDT: "en-IN", PKR: "en-IN" };

export function localeFor(currency: string): string {
  return LOCALES[currency.toUpperCase()] ?? "en-US";
}

export function formatMoney(amount: number, currency = "USD", opts: { cents?: boolean } = {}): string {
  const code = (currency || "USD").toUpperCase();
  const value = Number.isFinite(amount) ? amount : 0;
  try {
    return new Intl.NumberFormat(localeFor(code), {
      style: "currency", currency: code,
      maximumFractionDigits: opts.cents ? 2 : 0, minimumFractionDigits: opts.cents ? 2 : 0,
    }).format(opts.cents ? value : Math.round(value));
  } catch {
    // Not an ISO code Intl knows: say the number and the code rather than fail.
    return `${code} ${Math.round(value).toLocaleString("en-US")}`;
  }
}

/** The rate to use for showing `base` amounts, or null when there is nothing to convert (absent, same currency, bad rate). */
export function activeDisplay(base: string | null | undefined, display: DisplayRate | null | undefined): DisplayRate | null {
  if (!display || typeof display.currency !== "string" || !/^[A-Za-z]{3}$/.test(display.currency)) return null;
  if (display.currency.toUpperCase() === (base ?? "USD").toUpperCase()) return null;
  if (!Number.isFinite(display.rate) || display.rate <= 0) return null;
  return { ...display, currency: display.currency.toUpperCase() };
}

export interface DualMoney {
  /** What to show first: the home-currency amount when there is one, otherwise the base amount. */
  primary: string;
  /** "≈ $1,800" when `primary` is a conversion, otherwise null. */
  secondary: string | null;
  /** The currency `primary` is written in. */
  currency: string;
}

/**
 * `amount` is in `base`. With an active display rate for that base the conversion leads and the base amount
 * follows as an approximation mark; an amount in some other currency than the trip's base is left as it is.
 */
export function dualMoney(amount: number, base: string | null | undefined, display: DisplayRate | null | undefined, opts: { cents?: boolean; tripBase?: string } = {}): DualMoney {
  const from = (base || "USD").toUpperCase();
  const active = activeDisplay(opts.tripBase ?? from, display);
  if (!active || (opts.tripBase != null && opts.tripBase.toUpperCase() !== from)) return { primary: formatMoney(amount, from, opts), secondary: null, currency: from };
  return { primary: formatMoney(amount * active.rate, active.currency, opts), secondary: `≈ ${formatMoney(amount, from, opts)}`, currency: active.currency };
}

/** One line of text: "A$2,700 · ≈ $1,800", or just "$1,800". */
export function dualText(amount: number, base: string | null | undefined, display: DisplayRate | null | undefined): string {
  const d = dualMoney(amount, base, display);
  return d.secondary ? `${d.primary} · ${d.secondary}` : d.primary;
}

/** "1 USD = 1.50 AUD · rate of Nov 21" for the hover text and the details form. */
export function rateNote(base: string, display: DisplayRate): string {
  const digits = display.rate >= 100 ? 0 : display.rate >= 10 ? 1 : display.rate >= 0.1 ? 2 : 4;
  const when = new Date(display.asOf);
  const day = Number.isNaN(when.getTime()) ? null : when.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return `1 ${base.toUpperCase()} = ${display.rate.toLocaleString(localeFor(display.currency), { maximumFractionDigits: digits, minimumFractionDigits: Math.min(digits, 2) })} ${display.currency.toUpperCase()}${day ? ` · rate of ${day}` : ""}`;
}

/** What the "Show prices in" selector offers. The trip's own base currency is always first. */
export const DISPLAY_CURRENCIES: { code: string; name: string }[] = [
  { code: "USD", name: "US dollar" }, { code: "EUR", name: "Euro" }, { code: "GBP", name: "British pound" }, { code: "INR", name: "Indian rupee" },
  { code: "AUD", name: "Australian dollar" }, { code: "CAD", name: "Canadian dollar" }, { code: "NZD", name: "New Zealand dollar" }, { code: "SGD", name: "Singapore dollar" },
  { code: "JPY", name: "Japanese yen" }, { code: "CNY", name: "Chinese yuan" }, { code: "HKD", name: "Hong Kong dollar" }, { code: "KRW", name: "South Korean won" },
  { code: "AED", name: "UAE dirham" }, { code: "SAR", name: "Saudi riyal" }, { code: "CHF", name: "Swiss franc" }, { code: "SEK", name: "Swedish krona" },
  { code: "NOK", name: "Norwegian krone" }, { code: "DKK", name: "Danish krone" }, { code: "PLN", name: "Polish zloty" }, { code: "MXN", name: "Mexican peso" },
  { code: "BRL", name: "Brazilian real" }, { code: "ZAR", name: "South African rand" }, { code: "THB", name: "Thai baht" }, { code: "VND", name: "Vietnamese dong" },
  { code: "IDR", name: "Indonesian rupiah" }, { code: "MYR", name: "Malaysian ringgit" }, { code: "PHP", name: "Philippine peso" }, { code: "TRY", name: "Turkish lira" },
];

/** The selector's options for a trip: the list above, plus the trip's base and current display currency if they are not on it. */
export function currencyChoices(base: string, current: string | null | undefined): { code: string; name: string }[] {
  const out = [...DISPLAY_CURRENCIES];
  for (const code of [current, base]) {
    const c = code?.toUpperCase();
    if (c && /^[A-Z]{3}$/.test(c) && !out.some((x) => x.code === c)) out.unshift({ code: c, name: c });
  }
  return [...out.filter((x) => x.code === base.toUpperCase()), ...out.filter((x) => x.code !== base.toUpperCase())];
}
