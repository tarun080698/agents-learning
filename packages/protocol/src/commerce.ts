import { z } from "zod";

/*
 * Commerce (Phases 1 and 2): partner links, the wallet, price snapshots and the "Same price or better" badge, one
 * checkout across providers, and Koolee door to gate. Additive to the protocol: nothing here changes an existing schema.
 * Money is always integer minor units (cents) plus an ISO 4217 currency.
 */

/** mock: our own simulation, no keys. sandbox: real provider APIs in test mode. live: real money (refused unless enabled). */
export const ProviderMode = z.enum(["mock", "sandbox", "live"]);
export type ProviderMode = z.infer<typeof ProviderMode>;

export const Money = z.object({ minor: z.number().int(), currency: z.string().regex(/^[A-Z]{3}$/) });
export type Money = z.infer<typeof Money>;

/* ------------------------------------------------------------------ */
/* Partner links (Phase 1)                                              */
/* ------------------------------------------------------------------ */

export const LinkPartner = z.enum(["getyourguide", "viator", "booking", "airalo", "insurance", "koolee"]);
export type LinkPartner = z.infer<typeof LinkPartner>;

export const LinkProduct = z.enum(["activity", "hotel", "esim", "insurance", "koolee"]);
export type LinkProduct = z.infer<typeof LinkProduct>;

/** One outbound link on a trip page. `href` is always our own `/go/<id>`, which records the click and redirects. */
export const OfferLink = z.object({
  id: z.string(),
  href: z.string(),
  partner: LinkPartner,
  product: LinkProduct,
  /** "activity:<activityId>", "stay:<baseId>", "esim", "insurance", "koolee". */
  itemRef: z.string(),
  /** "Tickets on GetYourGuide", "Hotel on Booking.com". */
  label: z.string(),
  /** The thing itself: the activity, the hotel, "eSIM for Vietnam". */
  title: z.string(),
  dayIndex: z.number().int().nullable(),
  slotId: z.string().nullable(),
  /** True when the link carries our partner id (we may earn); false for the plain partner page. */
  affiliate: z.boolean(),
  /** True when a booking through it credits the trip's author (someone else's post, or the trip this one was copied from). */
  credits: z.boolean(),
});
export type OfferLink = z.infer<typeof OfferLink>;

export const TripLinks = z.object({
  links: z.array(OfferLink),
  /** The FTC label to show next to the links whenever any of them can earn money. Null when none can. */
  disclosure: z.string().nullable(),
  /** Whose trip the credit goes to, when someone is credited. */
  creditsUserId: z.string().nullable(),
});
export type TripLinks = z.infer<typeof TripLinks>;

/* ------------------------------------------------------------------ */
/* Price snapshots and the "Same price or better" badge                 */
/* ------------------------------------------------------------------ */

export const PricedKind = z.enum(["flight", "stay", "activity"]);
export type PricedKind = z.infer<typeof PricedKind>;

/** One item compared per person. Stays are compared per person per night, then shown for the copy's own nights. */
export const PriceCompareItem = z.object({
  itemRef: z.string(),
  kind: PricedKind,
  label: z.string(),
  /** What it cost the author, per person (in the copy's currency). Null when the author's trip had no such item. */
  source: Money.nullable(),
  /** What it costs the copier today, per person. Null when the copy has no such item. */
  copy: Money.nullable(),
  /** copy - source; negative is cheaper. Null when either side is missing. */
  diff: Money.nullable(),
  /** Counted in the badge. Flights are shown but never counted: fares swing too much. */
  counted: z.boolean(),
});
export type PriceCompareItem = z.infer<typeof PriceCompareItem>;

export const PriceComparison = z.object({
  /** same_or_better: the badge shows. higher: it costs more today. unknown: nothing comparable (see `reason`). */
  status: z.enum(["same_or_better", "higher", "unknown"]),
  badge: z.boolean(),
  reason: z.string().nullable(),
  /** Per person, counted items only, in the copy's currency. */
  source: z.object({ tripId: z.string(), version: z.number().int(), capturedAt: z.string(), perPerson: Money }).nullable(),
  copy: z.object({ perPerson: Money }).nullable(),
  items: z.array(PriceCompareItem),
  /** The rate used when the author's trip was priced in another currency. */
  fx: z.object({ from: z.string(), to: z.string(), rate: z.number() }).nullable(),
});
export type PriceComparison = z.infer<typeof PriceComparison>;

/* ------------------------------------------------------------------ */
/* Checkout (Phase 2)                                                   */
/* ------------------------------------------------------------------ */

export const OrderStatus = z.enum(["quoted", "held", "paying", "confirmed", "partial", "failed", "cancelled", "expired"]);
export type OrderStatus = z.infer<typeof OrderStatus>;

/** handoff: finished on the partner's own page (Koolee), never charged by our checkout. */
export const OrderItemStatus = z.enum(["quoted", "unavailable", "held", "confirmed", "failed", "cancelled", "handoff"]);
export type OrderItemStatus = z.infer<typeof OrderItemStatus>;

export const OrderItemKind = z.enum(["stay", "flight", "activity", "koolee"]);
export type OrderItemKind = z.infer<typeof OrderItemKind>;

export const OrderItemView = z.object({
  id: z.string(),
  kind: OrderItemKind,
  itemRef: z.string(),
  label: z.string(),
  detail: z.string().nullable(),
  /** "liteapi", "duffel", "koolee". The mode is on the order. */
  provider: z.string(),
  status: OrderItemStatus,
  /** The price now (after a hold or a re-check). */
  price: Money,
  /** The price first quoted. */
  quoted: Money,
  priceChanged: z.boolean(),
  holdExpiresAt: z.string().nullable(),
  /** Mock and sandbox codes start with "TEST-". */
  confirmationCode: z.string().nullable(),
  /** Copied trips: the author's price for this item, for this party. */
  authorPrice: Money.nullable(),
  /** Wallet credit for the gap with the author's price (projected until the item is confirmed). */
  matchCredit: Money.nullable(),
  /** "checkout": paid in this order. "partner": paid on the partner's page (Koolee). */
  payOn: z.enum(["checkout", "partner"]),
  /** For "partner" items: our /go link to finish there. */
  partnerHref: z.string().nullable(),
  /** Written onto the trip as a booking. */
  attached: z.boolean(),
  error: z.string().nullable(),
  /** Price Lock: the part of a price rise we cover on this line (taken off the charge). */
  lockCredit: Money.nullable().optional(),
});
export type OrderItemView = z.infer<typeof OrderItemView>;

export const OrderView = z.object({
  id: z.string(),
  tripId: z.string().nullable(),
  status: OrderStatus,
  mode: ProviderMode,
  /** True unless the order ran in live mode: show the "Demo" / "Test mode" label. */
  demo: z.boolean(),
  currency: z.string(),
  items: z.array(OrderItemView),
  totals: z.object({
    /** Everything priced in the order, partner-paid items included. */
    items: Money,
    /** What the checkout charges (held items only, partner-paid items excluded). */
    charge: Money,
    captured: Money,
    /** Charged and given back, or authorized and released, for items that failed or were cancelled. */
    refunded: Money,
    matchCredit: Money,
    /** Paid on partner pages (Koolee), not here. */
    partner: Money,
    /** Price Lock: price rises covered on the lines, and the lock's fee counted toward this order. Both off the charge. */
    lockCredit: Money.optional(),
    feeCredit: Money.optional(),
  }),
  payment: z.object({
    provider: z.enum(["mock", "stripe"]),
    status: z.string(),
    /** Stripe: confirm it in the browser with Stripe.js and the publishable key. Null in mock mode. */
    clientSecret: z.string().nullable(),
  }).nullable(),
  /** The author credited for bookings on a copied trip. */
  creditsUserId: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** The Price Lock whose credits this order uses, when one does. */
  priceLockId: z.string().nullable().optional(),
});
export type OrderView = z.infer<typeof OrderView>;

export const CheckoutRequest = z.object({
  /** Item refs to book ("stay:<baseId>", "flights"); default: every unbooked stay (and flights when enabled). */
  items: z.array(z.string().max(120)).max(20).optional(),
  /** Add Koolee door to gate (finished on Koolee's page). */
  koolee: z.object({ bags: z.number().int().min(1).max(12) }).nullable().optional(),
  /** A retry with the same key returns the same order. */
  idempotencyKey: z.string().min(8).max(80).optional(),
});
export type CheckoutRequest = z.infer<typeof CheckoutRequest>;

export const Holder = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  email: z.email().max(200),
  phone: z.string().trim().max(30).optional(),
});
export type Holder = z.infer<typeof Holder>;

export const PayRequest = z.object({
  holder: Holder,
  /** Sandbox only: confirm the Stripe test payment on the server with a test card (no browser step). */
  testCard: z.boolean().optional(),
});
export type PayRequest = z.infer<typeof PayRequest>;

/* ------------------------------------------------------------------ */
/* Wallet                                                               */
/* ------------------------------------------------------------------ */

/** credit_demo: demo creator credit. creator: cash creator credit (a live commission's share, once payouts are on). */
export const WalletEntryKind = z.enum(["credit_demo", "creator", "match_credit", "adjustment", "payout"]);
export type WalletEntryKind = z.infer<typeof WalletEntryKind>;

export const WalletEntry = z.object({
  id: z.string(),
  kind: WalletEntryKind,
  amount: Money,
  /** Demo credit: not cash, cannot be paid out. Every Phase 1 creator credit is demo. */
  demo: z.boolean(),
  note: z.string(),
  tripId: z.string().nullable(),
  createdAt: z.string(),
});
export type WalletEntry = z.infer<typeof WalletEntry>;

export const WalletView = z.object({
  balances: z.array(z.object({ amount: Money, demo: z.boolean() })),
  entries: z.array(WalletEntry),
  next: z.string().nullable(),
  /** The line to show under the balance ("Demo credit, not cash ..."). */
  note: z.string(),
});
export type WalletView = z.infer<typeof WalletView>;

/** One row of a partner's commission report (admin import). */
export const CommissionReport = z.object({
  partner: z.string().min(2).max(40),
  externalId: z.string().min(1).max(120),
  /** The sub id the partner echoed back: our click id. */
  clickRef: z.string().max(40).nullable().optional(),
  status: z.enum(["pending", "confirmed", "reversed"]),
  commissionMinor: z.number().int().nonnegative(),
  bookingMinor: z.number().int().nonnegative().nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  occurredAt: z.string().optional(),
});
export type CommissionReport = z.infer<typeof CommissionReport>;

/* ------------------------------------------------------------------ */
/* Koolee door to gate                                                  */
/* ------------------------------------------------------------------ */

export const KooleeOffer = z.object({
  eligible: z.boolean(),
  /** Why not, in a sentence, when not eligible. */
  reason: z.string().nullable(),
  airport: z.string().nullable(),
  flightDate: z.string().nullable(),
  flightTime: z.string().nullable(),
  pickupDate: z.string().nullable(),
  /** The flight's departure as an instant (ISO), when known. */
  departsAt: z.string().nullable(),
  bags: z.number().int(),
  party: z.number().int(),
  price: z.object({ base: Money, perBag: Money, total: Money }).nullable(),
  /** Our /go link to Koolee's booking page, prefilled. Owner only. */
  href: z.string().nullable(),
});
export type KooleeOffer = z.infer<typeof KooleeOffer>;

/* ------------------------------------------------------------------ */
/* What the UI needs to label things                                    */
/* ------------------------------------------------------------------ */

export const CommerceConfig = z.object({
  mode: ProviderMode,
  /** Show the "Test mode" label on checkout and orders. */
  demo: z.boolean(),
  payments: z.enum(["mock", "stripe"]),
  flightsInCheckout: z.boolean(),
  /** Per partner: whether our partner id is set (links earn) or links go to the plain partner page. */
  partners: z.record(LinkPartner, z.object({ affiliate: z.boolean() })),
  creatorShareBps: z.number().int(),
  matchCreditCap: Money,
  koolee: z.object({ airports: z.array(z.string()), base: Money, perBag: Money }),
});
export type CommerceConfig = z.infer<typeof CommerceConfig>;

/* ------------------------------------------------------------------ */
/* Creator payouts (Phase 3, behind PAYOUTS=1)                          */
/* ------------------------------------------------------------------ */

export const PayoutAccountStatus = z.enum(["pending", "active", "restricted", "disabled"]);
export type PayoutAccountStatus = z.infer<typeof PayoutAccountStatus>;

export const PayoutView = z.object({
  id: z.string(),
  amount: Money,
  /** processing: sent; paid: on its way to the bank; failed: never left (back in the balance); returned: sent back later (back in the balance). */
  status: z.enum(["processing", "paid", "failed", "returned"]),
  failure: z.string().nullable(),
  createdAt: z.string(),
  paidAt: z.string().nullable(),
});
export type PayoutView = z.infer<typeof PayoutView>;

export const PayoutsView = z.object({
  /** PAYOUTS=1. When false nothing else here applies. */
  enabled: z.boolean(),
  mode: ProviderMode,
  provider: z.enum(["mock", "stripe"]),
  account: z.object({
    status: PayoutAccountStatus,
    payoutsEnabled: z.boolean(),
    detailsSubmitted: z.boolean(),
    /** What Stripe still needs, as Stripe names it ("individual.verification.document"). */
    requirements: z.array(z.string()),
  }).nullable(),
  /** Confirmed cash creator credit that can be paid out (demo credit never can). */
  available: Money,
  minimum: Money,
  canRequest: z.boolean(),
  /** Why a payout cannot be requested now, in a sentence. */
  reason: z.string().nullable(),
  payouts: z.array(PayoutView),
});
export type PayoutsView = z.infer<typeof PayoutsView>;

export const PayoutsRequest = z.discriminatedUnion("action", [
  /** Start (or continue) Stripe's onboarding. Returns { url }. */
  z.object({ action: z.literal("onboard") }),
  /** Re-read the account's status from the provider. Returns PayoutsView. */
  z.object({ action: z.literal("refresh") }),
  /** Pay out the available balance (or `amountMinor` of it). Returns PayoutView. */
  z.object({ action: z.literal("payout"), amountMinor: z.number().int().positive().optional(), idempotencyKey: z.string().min(8).max(80).optional() }),
]);
export type PayoutsRequest = z.infer<typeof PayoutsRequest>;

/* ------------------------------------------------------------------ */
/* Koolee webhooks: the door-to-gate timeline (Phase 3)                 */
/* ------------------------------------------------------------------ */

export const KooleeEventType = z.enum(["pickup_scheduled", "picked_up", "at_airport", "checked_in", "cancelled", "refunded"]);
export type KooleeEventType = z.infer<typeof KooleeEventType>;

export const KooleeEventView = z.object({
  id: z.string(),
  type: KooleeEventType,
  /** The sentence to show ("Koolee has your bags."). */
  text: z.string(),
  at: z.string(),
  bookingRef: z.string().nullable(),
});
export type KooleeEventView = z.infer<typeof KooleeEventView>;

/** GET /api/commerce/trips/[id]/koolee: the offer, plus what Koolee has reported for this trip. */
export const KooleeTrip = KooleeOffer.extend({
  /** The latest event as one status line for the trip page; null before Koolee reports anything. */
  status: KooleeEventView.nullable(),
  /** Every event, newest first. */
  timeline: z.array(KooleeEventView),
});
export type KooleeTrip = z.infer<typeof KooleeTrip>;

/* ------------------------------------------------------------------ */
/* Price Lock (Phase 4, behind PRICE_LOCK=1)                            */
/* ------------------------------------------------------------------ */

/** The terms, word for word, to show before the traveler pays (amounts in US dollars; other currencies are converted). */
export const PRICE_LOCK_TERMS = [
  "Price Lock holds today's checkout prices for this trip's stays for 72 hours.",
  "The fee is 1% of their total: at least $5, at most $25.",
  "If you book them through Trip Studio checkout within the 72 hours, the fee counts toward your booking, and if a price has gone up we pay the difference, up to $150 or 15% of the total, whichever is lower.",
  "If you don't book within the 72 hours, the fee is not refunded. It is not refunded either if you later cancel a booking made with it.",
  "Price Lock does not reserve rooms: a hotel can still sell out, and then there is no price to cover.",
  "Only what you book through Trip Studio checkout is covered.",
].join(" ");
export const PRICE_LOCK_TERMS_VERSION = "2026-12-18";

export const PriceLockItem = z.object({ itemRef: z.string(), kind: z.enum(["stay", "flight"]), label: z.string(), price: Money });
export type PriceLockItem = z.infer<typeof PriceLockItem>;

export const PriceLockQuote = z.object({
  available: z.boolean(),
  /** Why not, in a sentence, when not available. */
  reason: z.string().nullable(),
  currency: z.string(),
  /** The locked items' total, the fee, and the most we cover. */
  total: Money.nullable(),
  fee: Money.nullable(),
  cover: Money.nullable(),
  hours: z.number().int(),
  items: z.array(PriceLockItem),
  terms: z.string(),
  termsVersion: z.string(),
});
export type PriceLockQuote = z.infer<typeof PriceLockQuote>;

export const PriceLockView = z.object({
  id: z.string(),
  tripId: z.string().nullable(),
  /** pending: waiting for the fee to be paid; active: in force until expiresAt; used: a checkout used it; expired: the window passed (fee kept); cancelled: never paid. */
  status: z.enum(["pending", "active", "used", "expired", "cancelled"]),
  mode: ProviderMode,
  demo: z.boolean(),
  total: Money,
  fee: Money,
  cover: Money,
  /** What we have covered so far (price rises at checkout). */
  covered: Money,
  items: z.array(PriceLockItem),
  expiresAt: z.string().nullable(),
  paidAt: z.string().nullable(),
  usedAt: z.string().nullable(),
  orderId: z.string().nullable(),
  payment: z.object({ provider: z.enum(["mock", "stripe"]), status: z.string(), clientSecret: z.string().nullable() }).nullable(),
  termsVersion: z.string(),
});
export type PriceLockView = z.infer<typeof PriceLockView>;

export const PriceLockState = z.object({
  /** PRICE_LOCK=1. */
  enabled: z.boolean(),
  quote: PriceLockQuote,
  /** The trip's latest lock (pending, active, used or expired), if any. */
  lock: PriceLockView.nullable(),
});
export type PriceLockState = z.infer<typeof PriceLockState>;

export const PriceLockBuy = z.object({
  /** Mock declines an email containing "+decline@", like checkout. */
  holder: Holder.optional(),
  idempotencyKey: z.string().min(8).max(80).optional(),
});
export type PriceLockBuy = z.infer<typeof PriceLockBuy>;

export const PriceLockConfirm = z.object({
  holder: Holder.optional(),
  /** Sandbox only: confirm the Stripe test payment on the server with a test card. */
  testCard: z.boolean().optional(),
});
export type PriceLockConfirm = z.infer<typeof PriceLockConfirm>;

/* ------------------------------------------------------------------ */
/* Studio Plus (Phase 4)                                                */
/* ------------------------------------------------------------------ */

export const Entitlements = z.object({
  /** Plus features apply (a subscription, or enforcement switched off). */
  plus: z.boolean(),
  /** Has a Studio Plus subscription in force. */
  subscribed: z.boolean(),
  /** PLUS_ENFORCE=1. Off: everyone gets Plus entitlements. */
  enforced: z.boolean(),
  /** Upcoming trips watched for price drops; null is unlimited. */
  priceWatchLimit: z.number().int().nullable(),
  /** Travelers on a group trip, organizer included. */
  groupMax: z.number().int(),
  offlineDossier: z.boolean(),
});
export type Entitlements = z.infer<typeof Entitlements>;

export const PlusStatus = z.object({
  entitlements: Entitlements,
  subscription: z.object({
    status: z.enum(["pending", "active", "trialing", "past_due", "canceled", "expired", "incomplete"]),
    provider: z.enum(["mock", "stripe"]),
    mode: ProviderMode,
    currentPeriodEnd: z.string().nullable(),
    /** Cancelled: Plus stays until currentPeriodEnd, then ends. No refund for the rest of the period. */
    cancelAtPeriodEnd: z.boolean(),
  }).nullable(),
  price: Money,
  interval: z.enum(["month", "year"]),
  mode: ProviderMode,
  demo: z.boolean(),
  /** What Plus adds, one line each, for the upgrade screen. */
  features: z.array(z.string()),
});
export type PlusStatus = z.infer<typeof PlusStatus>;

export const PlusCheckout = z.object({
  /** active: done (mock). pending: open `url` (Stripe Checkout) to pay; the webhook activates it. */
  status: z.enum(["active", "pending"]),
  url: z.string().nullable(),
  plus: PlusStatus,
});
export type PlusCheckout = z.infer<typeof PlusCheckout>;

/* ------------------------------------------------------------------ */
/* Group cost split (Phase 4): a ledger, no money moves between users   */
/* ------------------------------------------------------------------ */

export const SettlementStatus = z.enum(["organizer", "owed", "marked_paid", "confirmed", "waived", "void"]);
export type SettlementStatus = z.infer<typeof SettlementStatus>;

export const GroupShare = z.object({
  userId: z.string(),
  name: z.string().nullable(),
  handle: z.string().nullable(),
  role: z.enum(["organizer", "member"]),
  weight: z.number(),
  amount: Money,
  /** organizer: the organizer's own share. owed -> marked_paid (the member says they paid) -> confirmed (the organizer agrees). waived: the organizer let it go. void: the booking was cancelled. */
  status: SettlementStatus,
  markedAt: z.string().nullable(),
  confirmedAt: z.string().nullable(),
});
export type GroupShare = z.infer<typeof GroupShare>;

export const GroupSplit = z.object({
  orderId: z.string(),
  tripId: z.string().nullable(),
  orderStatus: OrderStatus,
  /** What the organizer paid at checkout. */
  total: Money,
  shares: z.array(GroupShare),
  you: z.object({ userId: z.string(), role: z.enum(["organizer", "member"]) }),
  /** Still owed to the organizer (owed + marked but not confirmed). */
  outstanding: Money,
  note: z.string(),
  createdAt: z.string(),
});
export type GroupSplit = z.infer<typeof GroupSplit>;

export const SettleRequest = z.object({
  /** Member: "paid" or "unpaid" for their own share. Organizer: "confirm", "waive" or "reopen" for a member's share. */
  action: z.enum(["paid", "unpaid", "confirm", "waive", "reopen"]),
  /** The member whose share it is (organizer actions). Defaults to the caller. */
  userId: z.string().optional(),
});
export type SettleRequest = z.infer<typeof SettleRequest>;

/* ------------------------------------------------------------------ */
/* Partner commission report import (admin)                             */
/* ------------------------------------------------------------------ */

export const ReportPartner = z.enum(["getyourguide", "viator", "awin"]);
export type ReportPartner = z.infer<typeof ReportPartner>;

export const CommissionImportRequest = z.object({
  partner: ReportPartner,
  /** The partner's CSV export, as text (comma, semicolon or tab separated; first row is the header). */
  csv: z.string().min(1).max(2_000_000),
  /** false (default): a dry run that changes nothing. true: record every valid row. */
  apply: z.boolean().optional(),
});
export type CommissionImportRequest = z.infer<typeof CommissionImportRequest>;

export const CommissionImportRow = z.object({
  line: z.number().int(),
  externalId: z.string().nullable(),
  status: z.enum(["pending", "confirmed", "reversed"]).nullable(),
  commission: Money.nullable(),
  booking: Money.nullable(),
  clickRef: z.string().nullable(),
  occurredAt: z.string().nullable(),
  /** What applying does: new row, moves an existing one, changes nothing, or skips the line (see error). */
  action: z.enum(["new", "update", "unchanged", "skip"]),
  existing: z.enum(["pending", "confirmed", "reversed"]).nullable(),
  error: z.string().nullable(),
});
export type CommissionImportRow = z.infer<typeof CommissionImportRow>;

export const CommissionImportResult = z.object({
  partner: ReportPartner,
  applied: z.boolean(),
  columns: z.record(z.string(), z.string().nullable()),
  rows: z.array(CommissionImportRow),
  summary: z.object({ rows: z.number().int(), new: z.number().int(), update: z.number().int(), unchanged: z.number().int(), skip: z.number().int() }),
});
export type CommissionImportResult = z.infer<typeof CommissionImportResult>;
