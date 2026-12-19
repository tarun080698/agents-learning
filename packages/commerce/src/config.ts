import type { CommerceConfig, LinkPartner, ProviderMode } from "@trip/protocol";
import { CommerceError } from "./db";
import { CREATOR_SHARE_BPS, MATCH_CAP_USD_MINOR } from "./money";

export type Env = Record<string, string | undefined>;

/*
 * Every switch and partner id comes from the environment. Values are never logged or returned: only whether a name
 * is set. Mock is the default and needs no keys; live is refused unless COMMERCE_LIVE=1 (seller-of-travel review first).
 */

export type ProviderName = "liteapi" | "duffel" | "stripe";

const MODES: readonly ProviderMode[] = ["mock", "sandbox", "live"];
const readMode = (raw: string | undefined): ProviderMode | null => {
  const v = (raw ?? "").trim().toLowerCase();
  return (MODES as readonly string[]).includes(v) ? (v as ProviderMode) : null;
};

export const liveEnabled = (env: Env = process.env): boolean => env.COMMERCE_LIVE === "1";

/** The booking mode: BOOKING_MODE (default mock). Live is refused unless COMMERCE_LIVE=1. */
export function bookingMode(env: Env = process.env): ProviderMode {
  const mode = readMode(env.BOOKING_MODE) ?? "mock";
  if (mode === "live" && !liveEnabled(env)) throw new CommerceError("live_refused", "Live booking is switched off.", 503);
  return mode;
}

/** One provider's mode: BOOKING_MODE_<PROVIDER> (e.g. BOOKING_MODE_STRIPE=mock) overrides BOOKING_MODE. */
export function modeFor(provider: ProviderName, env: Env = process.env): ProviderMode {
  const mode = readMode(env[`BOOKING_MODE_${provider.toUpperCase()}`]) ?? bookingMode(env);
  if (mode === "live" && !liveEnabled(env)) throw new CommerceError("live_refused", "Live booking is switched off.", 503);
  return mode;
}

/** Flights in checkout come in Phase 4: the Duffel adapter exists, the checkout leaves flights out until FLIGHTS_IN_CHECKOUT=1. */
export const flightsInCheckout = (env: Env = process.env): boolean => env.FLIGHTS_IN_CHECKOUT === "1";

const has = (env: Env, name: string): boolean => (env[name] ?? "").trim().length > 0;

/**
 * The provider's secret for a mode, checked against the mode: a live key is refused unless live booking is enabled,
 * and a test key is refused in live mode. Throws a CommerceError (503) naming the variable, never its value.
 */
export function providerKey(provider: ProviderName, mode: ProviderMode, env: Env = process.env): string {
  if (mode === "mock") throw new CommerceError("mock_has_no_key", "Mock mode needs no key.", 500);
  const name = provider === "liteapi" ? "LITEAPI_KEY" : provider === "duffel" ? "DUFFEL_TOKEN" : "STRIPE_SECRET_KEY";
  const key = (env[name] ?? "").trim();
  if (!key) throw new CommerceError("missing_key", `${name} is not set: ${provider} cannot run in ${mode} mode.`, 503);
  const isLive = provider === "stripe" ? /^(sk|rk)_live_/.test(key) : provider === "duffel" ? key.startsWith("duffel_live_") : key.startsWith("prod_");
  const isTest = provider === "stripe" ? /^(sk|rk)_test_/.test(key) : provider === "duffel" ? key.startsWith("duffel_test_") : !isLive;
  if (isLive && (mode !== "live" || !liveEnabled(env))) throw new CommerceError("live_key_refused", `${name} is a live key: refused outside live mode.`, 503);
  if (mode === "live" && isTest) throw new CommerceError("test_key_in_live", `${name} is a test key: live mode needs a live key.`, 503);
  if (mode === "sandbox" && !isTest) throw new CommerceError("bad_key", `${name} does not look like a test key.`, 503);
  return key;
}

/* ------------------------------------------------------------------ */
/* Partner ids (Phase 1 links)                                          */
/* ------------------------------------------------------------------ */

export interface PartnerIds {
  gygPartnerId: string | null;
  viatorPid: string | null;
  /** Airalo's tracking link on Impact (https://...); anything else is ignored. */
  airaloRef: string | null;
  awinId: string | null;
  awinBookingMid: string | null;
  /** The insurance partner's affiliate URL as given by its program (https://...). */
  insuranceUrl: string | null;
}

const val = (env: Env, name: string): string | null => (has(env, name) ? (env[name] as string).trim() : null);
const httpsOnly = (v: string | null): string | null => (v && /^https:\/\/[^\s]+$/.test(v) ? v : null);

export function partnerIds(env: Env = process.env): PartnerIds {
  return {
    gygPartnerId: val(env, "GYG_PARTNER_ID"),
    viatorPid: val(env, "VIATOR_PID"),
    airaloRef: httpsOnly(val(env, "AIRALO_REF")),
    awinId: val(env, "AWIN_ID"),
    awinBookingMid: val(env, "AWIN_BOOKING_MID"),
    insuranceUrl: httpsOnly(val(env, "INSURANCE_AFF_URL")),
  };
}

/** Whether each partner's links carry our id (and so can earn). */
export function partnerStatus(env: Env = process.env): Record<LinkPartner, { affiliate: boolean }> {
  const p = partnerIds(env);
  return {
    getyourguide: { affiliate: p.gygPartnerId != null },
    viator: { affiliate: p.viatorPid != null },
    booking: { affiliate: p.awinId != null && p.awinBookingMid != null },
    airalo: { affiliate: p.airaloRef != null },
    insurance: { affiliate: p.insuranceUrl != null },
    koolee: { affiliate: true },
  };
}

/* ------------------------------------------------------------------ */
/* Commission rates (basis points of the booking price)                 */
/* ------------------------------------------------------------------ */

/**
 * What we expect to earn per product, for projections and our own checkout. Affiliate commissions that really arrive
 * come from partner reports and override these. Rates as researched on 17 Dec 2026.
 */
export const COMMISSION_BPS = {
  /** Our own checkout through LiteAPI: the margin we set on the net rate (5-8%). */
  stay: 600,
  /** Duffel: no commission; per-order fees cover costs at best. */
  flight: 0,
  activity: 700,
  hotel: 400,
  esim: 1000,
  insurance: 1000,
  /** Koolee: no commission is projected; a referral fee is set here once there is one. */
  koolee: 0,
} as const;

/* ------------------------------------------------------------------ */
/* Koolee door to gate                                                  */
/* ------------------------------------------------------------------ */

/**
 * Everything about the Koolee link in one place. The query parameter names are placeholders until Koolee confirms
 * its booking page's real ones; change them here only.
 */
export const KOOLEE = {
  defaultUrl: "https://getkoolee.com",
  airports: ["JFK", "LGA", "EWR"] as readonly string[],
  /** All three airports are in this zone; departure times are read in it. */
  timeZone: "America/New_York",
  currency: "USD",
  baseMinor: 2_900,
  perBagMinor: 1_500,
  /** "10% off for three or more bags": applied to the whole price until Koolee says otherwise. */
  discountFromBags: 3,
  discountPct: 10,
  reminderHours: 72,
  /** Flights leaving before this local time get a pickup the evening before (to confirm with Koolee ops). */
  earlyFlightBefore: "10:00",
  params: {
    airport: "airport",
    flightDate: "flight_date",
    flightTime: "flight_time",
    flightNumber: "flight",
    pickupDate: "pickup_date",
    bags: "bags",
    party: "party",
    ref: "ref",
    /** Our click id, so a Koolee booking can be matched to the click (referral fee reports). */
    click: "ts_click",
    utmSource: "utm_source",
    utmMedium: "utm_medium",
    utmCampaign: "utm_campaign",
  },
  utm: { source: "tripstudio", medium: "referral", campaign: "door_to_gate" },
  defaultRef: "tripstudio",
  /**
   * Koolee's webhook (our proposal until Koolee confirms): POST JSON { id, type, created_at, data: { reference, ... } }
   * with the signature over `${timestamp}.${raw body}` (HMAC-SHA256, hex, KOOLEE_WEBHOOK_SECRET) and the Unix time it
   * was signed. `reference` is the ts_click value from the booking link. Change the names here only.
   */
  webhook: {
    signatureHeader: "x-koolee-signature",
    timestampHeader: "x-koolee-timestamp",
    toleranceSeconds: 300,
  },
} as const;

export const kooleeUrl = (env: Env = process.env): string => httpsOnly(val(env, "KOOLEE_BOOKING_URL")) ?? KOOLEE.defaultUrl;
export const kooleeRef = (env: Env = process.env): string => val(env, "KOOLEE_REF") ?? KOOLEE.defaultRef;

/* ------------------------------------------------------------------ */
/* Phase 3 and 4 switches and terms                                     */
/* ------------------------------------------------------------------ */

/** Creator payouts (Stripe Connect). Off by default; also turns live commissions' creator share into cash credit. */
export const payoutsEnabled = (env: Env = process.env): boolean => env.PAYOUTS === "1";
/** Price Lock. Off by default. */
export const priceLockEnabled = (env: Env = process.env): boolean => env.PRICE_LOCK === "1";
/** Studio Plus limits. Off by default: everyone gets Plus entitlements and nothing is limited. */
export const plusEnforced = (env: Env = process.env): boolean => env.PLUS_ENFORCE === "1";

export const PAYOUT = {
  /** The smallest payout: Stripe fees make smaller ones not worth it. */
  minMinor: 2_500,
  currency: "USD",
  country: "US",
} as const;

export const PRICE_LOCK = {
  hours: 72,
  /** The fee: 1% of the locked total, at least $5 and at most $25 (US dollars; converted for other currencies). */
  feeBps: 100,
  feeMinUsdMinor: 500,
  feeMaxUsdMinor: 2_500,
  /** What we cover: up to 15% of the total, and never more than $150. */
  coverBps: 1_500,
  coverMaxUsdMinor: 15_000,
  /** One reminder this many hours before the window closes. */
  endingReminderHours: 12,
  /** A lock whose fee was never paid is cancelled after this. */
  pendingMinutes: 60,
} as const;

export const PLUS = {
  priceMinor: 3_900,
  currency: "USD",
  interval: "year" as "month" | "year",
  name: "Studio Plus",
  /** Free: one upcoming trip watched for price drops, groups up to 4, no offline dossier. */
  free: { priceWatchLimit: 1 as number | null, groupMax: 4, offlineDossier: false },
  /** Plus: every upcoming trip watched, groups up to 12 (GROUP_MAX in @trip/social), offline dossier. */
  plus: { priceWatchLimit: null as number | null, groupMax: 12, offlineDossier: true },
  features: [
    "Price watch on every upcoming trip, not just one",
    "Group trips with up to 12 travelers",
    "Your dossier offline, for when there is no signal",
  ],
} as const;

/** Webhook signing secrets: a comma-separated list, so the platform and Connect endpoints can each have their own. */
export const webhookSecrets = (env: Env, name: "STRIPE_WEBHOOK_SECRET" | "KOOLEE_WEBHOOK_SECRET"): string[] =>
  (env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/* ------------------------------------------------------------------ */
/* What the UI is told                                                  */
/* ------------------------------------------------------------------ */

export function commerceConfig(env: Env = process.env): CommerceConfig {
  const mode = bookingMode(env);
  const payments = modeFor("stripe", env) === "mock" ? "mock" : "stripe";
  return {
    mode,
    demo: mode !== "live",
    payments,
    flightsInCheckout: flightsInCheckout(env),
    partners: partnerStatus(env),
    creatorShareBps: CREATOR_SHARE_BPS,
    matchCreditCap: { minor: MATCH_CAP_USD_MINOR, currency: "USD" },
    koolee: { airports: [...KOOLEE.airports], base: { minor: KOOLEE.baseMinor, currency: KOOLEE.currency }, perBag: { minor: KOOLEE.perBagMinor, currency: KOOLEE.currency } },
  };
}
