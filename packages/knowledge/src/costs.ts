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
