import type { Holder, ProviderMode } from "@trip/protocol";
import type { FlightDetails, StayDetails } from "../plan";

/*
 * One interface per integration, three modes behind it (mock, sandbox, live). The checkout never knows which mode
 * it talks to; the order records it. Amounts are minor units.
 */

export interface Party { adults: number; children: number; rooms: number }

/** Something the checkout can book: a stay or the flights of a locked plan. */
export interface BookableItem {
  itemRef: string;
  kind: "stay" | "flight";
  label: string;
  /** What the plan priced it at (the party's total), the mock's starting point. */
  plannedMinor: number;
  currency: string;
  details: StayDetails | FlightDetails;
}

export interface Quote {
  itemRef: string;
  /** The provider's offer or rate id. */
  quoteRef: string;
  amountMinor: number;
  currency: string;
  expiresAt: string | null;
  /** Provider-specific facts the later steps need (hotel id, passenger ids). */
  data: Record<string, unknown>;
}

export interface Hold {
  holdRef: string | null;
  amountMinor: number;
  currency: string;
  expiresAt: string | null;
  data: Record<string, unknown>;
}

export interface PaymentRef { provider: "mock" | "stripe"; ref: string }

export interface Confirmation { bookingRef: string; code: string; amountMinor: number; currency: string }

export interface CancelResult { cancelled: boolean; refundMinor: number; feeMinor: number; currency: string }

export type BookingStatus = "confirmed" | "cancelled" | "pending" | "unknown";

export interface BookArgs { item: BookableItem; quote: Quote; hold: Hold | null; holder: Holder; payment: PaymentRef; /** Our idempotency reference (the order item id). */ reference: string }

export interface BookingProvider {
  readonly name: "liteapi" | "duffel";
  readonly kind: "flight" | "stay" | "activity" | "addon";
  readonly mode: ProviderMode;
  quote(item: BookableItem, party: Party): Promise<Quote>;
  /** Flights and some stays only. Without it the rate is re-checked when booking. */
  hold?(quote: Quote, item: BookableItem): Promise<Hold>;
  book(args: BookArgs): Promise<Confirmation>;
  cancel(conf: { bookingRef: string; currency: string; amountMinor: number; /** Our item ref, for the mock's failure switches. */ itemRef?: string }): Promise<CancelResult>;
  status(conf: { bookingRef: string }): Promise<BookingStatus>;
}

export interface PaymentIntentInfo { ref: string; status: string; clientSecret: string | null }

export interface PaymentProvider {
  readonly name: "mock" | "stripe";
  readonly mode: ProviderMode;
  /** Creates the payment for the held total (authorize now, capture what is confirmed). */
  create(a: { orderId: string; amountMinor: number; currency: string }): Promise<PaymentIntentInfo>;
  /** Is it authorized and ready to capture? `testCard` (sandbox only) confirms it with a test card first. */
  authorize(a: { ref: string; holder: Holder; testCard?: boolean }): Promise<{ authorized: boolean; status: string; reason: string | null }>;
  /** Captures part or all of the authorization; the rest is released. */
  capture(a: { ref: string; amountMinor: number; orderId: string }): Promise<{ capturedMinor: number }>;
  /** Releases an authorization that will not be captured. */
  release(a: { ref: string }): Promise<void>;
  /** Gives money back after capture. */
  refund(a: { ref: string; amountMinor: number; key: string }): Promise<{ refundedMinor: number }>;
}

export type ProviderErrorCode = "sold_out" | "price_changed" | "expired" | "declined" | "failed" | "unavailable" | "bad_request";

/** A provider said no. `message` is safe to show; nothing secret is ever in it. */
export class ProviderError extends Error {
  constructor(readonly code: ProviderErrorCode, message: string, readonly retryable = false) {
    super(message);
    this.name = "ProviderError";
  }
}

export type Fetch = typeof fetch;
