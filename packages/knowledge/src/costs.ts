/**
 * A coarse cost-of-travel tier per country (ISO 3166-1 alpha-2), used to set believable nightly-rate bands before
 * any price is researched. Three tiers are enough to stop a mid-range search in Chicago being capped at Hanoi prices.
 */
export type CostTier = "high" | "medium" | "low";

const HIGH = "US CA GB IE FR NL BE LU DE AT CH DK NO SE FI IS IT AU NZ SG HK JP KR IL AE QA BH KW MC BM BS KY MV SC".split(" ");
const LOW = "VN TH ID IN PH KH LA MM LK NP BD PK EG MA TN JO GE AM AZ KZ UZ KG BO PE CO EC GT NI HN SV PY AL MK RS BA XK BG RO UA MD TR KE TZ UG RW ET GH SN MG ZW ZM".split(" ");

export function costTier(countryIso: string | null | undefined): CostTier {
  const c = (countryIso ?? "").toUpperCase();
  if (HIGH.includes(c)) return "high";
  if (LOW.includes(c)) return "low";
  return "medium";
}

type Level = "low" | "mid" | "high";
const BANDS: Record<CostTier, Record<Level, { min: number; max: number }>> = {
  low: { low: { min: 15, max: 60 }, mid: { min: 40, max: 140 }, high: { min: 120, max: 450 } },
  medium: { low: { min: 35, max: 100 }, mid: { min: 80, max: 220 }, high: { min: 200, max: 650 } },
  high: { low: { min: 60, max: 160 }, mid: { min: 130, max: 330 }, high: { min: 300, max: 950 } },
};

/**
 * USD per night for one room, by destination country and budget level. A party that needs more than a double
 * (children, or three or more adults) gets a wider ceiling for a family room or a suite.
 */
export function nightlyBand(countryIso: string | null | undefined, level: Level, party: { adults: number; children: number } = { adults: 2, children: 0 }): { min: number; max: number } {
  const band = BANDS[costTier(countryIso)][level];
  const big = party.children > 0 || party.adults > 2;
  return big ? { min: Math.round(band.min * 1.2), max: Math.round(band.max * 1.5) } : band;
}

const EURO = "AT BE HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES MC SM VA AD ME XK".split(" ");
const CURRENCY: Record<string, string> = {
  US: "USD", CA: "CAD", MX: "MXN", BR: "BRL", AR: "ARS", CL: "CLP", CO: "COP", PE: "PEN",
  GB: "GBP", CH: "CHF", SE: "SEK", NO: "NOK", DK: "DKK", IS: "ISK", PL: "PLN", CZ: "CZK", HU: "HUF", RO: "RON", BG: "BGN", TR: "TRY",
  IN: "INR", PK: "PKR", BD: "BDT", LK: "LKR", NP: "NPR", CN: "CNY", HK: "HKD", TW: "TWD", JP: "JPY", KR: "KRW", SG: "SGD", MY: "MYR", TH: "THB", VN: "VND", ID: "IDR", PH: "PHP",
  AU: "AUD", NZ: "NZD", AE: "AED", SA: "SAR", QA: "QAR", IL: "ILS", EG: "EGP", ZA: "ZAR", KE: "KES", NG: "NGN", MA: "MAD",
};

/** The currency people from a country think in (ISO 4217), or null when the table does not know it. */
export function currencyOf(countryIso: string | null | undefined): string | null {
  const c = (countryIso ?? "").toUpperCase();
  if (EURO.includes(c)) return "EUR";
  return CURRENCY[c] ?? null;
}

/* ------------------------------------------------------------------ */
/* What a whole trip costs, roughly, before anything is researched      */
/* ------------------------------------------------------------------ */

/** A believable round-trip economy fare per person for the distance travelled, by budget level (USD). */
export function fareAllowance(km: number | null, level: Level): number {
  const base = km === null ? 1200 : km < 500 ? 120 : km < 1_500 ? 260 : km < 4_500 ? 520 : km < 9_000 ? 900 : km < 12_000 ? 1_250 : 1_600;
  return Math.round(base * (level === "low" ? 0.75 : level === "high" ? 2 : 1));
}

/** A room for two per night, and what one traveler spends in a day on food, getting around and things to do. */
const ROOM: Record<CostTier, Record<Level, number>> = {
  low: { low: 25, mid: 60, high: 170 },
  medium: { low: 70, mid: 130, high: 300 },
  high: { low: 110, mid: 220, high: 450 },
};
const DAILY: Record<CostTier, Record<Level, number>> = {
  low: { low: 25, mid: 45, high: 100 },
  medium: { low: 45, mid: 80, high: 170 },
  high: { low: 70, mid: 140, high: 280 },
};

export interface TripWhere { km?: number | null; country?: string | null; children?: number }

/**
 * What a trip of this length, party and level costs in all: a fare allowance for the distance plus a nightly spend
 * for the destination's cost level, per traveler (children at 60%), rounded to $100 under $2,000 and to $500 above.
 * Without the country it falls back to a long-haul, mid-cost assumption.
 */
export function tripCostEstimate(nights: number, adults: number, level: Level, where: TripWhere = {}): number {
  const people = Math.max(adults, 1) + Math.max(0, where.children ?? 0) * 0.6;
  let raw: number;
  if (where.country) {
    const tier = costTier(where.country);
    const kids = Math.max(0, where.children ?? 0);
    // One room per two adults; children share it, at a family-room premium.
    const rooms = Math.max(1, Math.ceil(Math.max(adults, 1) / 2)) * (kids > 0 ? 1.4 : 1);
    raw = fareAllowance(where.km ?? null, level) * people + nights * (ROOM[tier][level] * rooms + DAILY[tier][level] * people);
  } else {
    const perNight = level === "low" ? 110 : level === "high" ? 450 : 200;
    raw = (fareAllowance(null, level) + nights * perNight) * people;
  }
  const step = raw < 2_000 ? 100 : 500;
  return Math.max(300, Math.round(raw / step) * step);
}

const nice = (n: number): number => {
  const step = n < 1_000 ? 50 : n < 3_000 ? 100 : n < 10_000 ? 500 : 1_000;
  return Math.max(step, Math.round(n / step) * step);
};

/**
 * The three whole-trip amounts the budget question offers for this trip (USD, all travelers): under `lean`,
 * `lean` to `mid`, `mid` to `top`. They sit between what the trip costs at each budget level, so every chip
 * means something for this distance, length, party and destination.
 */
export function budgetSteps(nights: number, adults: number, where: TripWhere = {}): { lean: number; mid: number; top: number } {
  const low = tripCostEstimate(nights, adults, "low", where);
  const mid = tripCostEstimate(nights, adults, "mid", where);
  const high = tripCostEstimate(nights, adults, "high", where);
  const lean = nice((low + mid) / 2);
  const middle = Math.max(nice((mid + high) / 2), lean + nice(lean * 0.2));
  const top = Math.max(nice(high * 1.25), middle + nice(middle * 0.2));
  return { lean, mid: middle, top };
}

/** The budget level a whole-trip cap amounts to for this trip. */
export function levelForCap(cap: number, nights: number, adults: number, where: TripWhere = {}): Level {
  const steps = budgetSteps(nights, adults, where);
  return cap <= steps.lean ? "low" : cap <= steps.mid ? "mid" : "high";
}

/**
 * The nightly band when the traveler gave a whole-trip amount: what is left of it for rooms once the fare and the
 * daily spend are set aside, kept inside what the destination's own bands allow (never below the lean floor, never
 * above one and a half times the level's ceiling).
 */
export function nightlyBandForCap(cap: number, nights: number, level: Level, party: { adults: number; children: number }, where: TripWhere = {}): { min: number; max: number } {
  const band = nightlyBand(where.country ?? null, level, party);
  const n = Math.max(1, nights);
  const tier = costTier(where.country ?? null);
  const people = Math.max(party.adults, 1) + Math.max(0, party.children) * 0.6;
  const rooms = Math.max(1, Math.ceil(Math.max(party.adults, 1) / 2));
  const left = cap - fareAllowance(where.km ?? null, level) * people - DAILY[tier][level] * people * n;
  const each = left / (n * rooms);
  if (!Number.isFinite(each)) return band;
  const floor = nightlyBand(where.country ?? null, "low", party).min;
  const max = Math.round(Math.max(floor * 1.5, band.min * 1.15, Math.min(each, band.max * 1.5)));
  return { min: Math.round(Math.min(band.min, max * 0.5)), max };
}
