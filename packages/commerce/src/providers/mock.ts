import { createHash } from "node:crypto";
import type { Env } from "../config";
import { shortId } from "../db";
import { ProviderError, type BookableItem, type BookingProvider, type BookingStatus, type CancelResult, type Confirmation, type Hold, type PaymentIntentInfo, type PaymentProvider, type Quote } from "./types";

/*
 * Mock mode behaves like the real world, so the UI handles reality before money is involved: prices drift up to
 * ±8% a day (seeded by item and date), about 5% of items sell out, holds expire, bookings can fail, cards can be
 * declined, and confirmation codes start with "TEST-". No keys, no network.
 */

export interface MockBehavior {
  /** A fixed drift instead of the seeded one (0.05 = 5% up, -0.1 = 10% down). */
  drift?: number | null;
  /** Share of items that sell out on a given day (default 0.05). */
  sellOutRate?: number;
  /** Item refs ("stay:hoi-an") that are sold out, fail to hold or fail to book. "*" matches every item. */
  soldOut?: readonly string[];
  failHold?: readonly string[];
  failBook?: readonly string[];
  /** Item refs whose booking the hotel or airline will not cancel. */
  failCancel?: readonly string[];
  holdMinutes?: number;
  /** The day prices are drawn for (YYYY-MM-DD); default today. */
  today?: string;
}

/** Mock switches from the environment, for trying failures by hand: MOCK_BOOKING_FAIL, MOCK_CANCEL_FAIL, MOCK_BOOKING_SOLD_OUT, MOCK_SELLOUT_RATE, MOCK_PRICE_DRIFT. */
export function mockBehaviorFromEnv(env: Env = process.env): MockBehavior {
  const list = (v: string | undefined): string[] => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const rate = Number(env.MOCK_SELLOUT_RATE);
  const drift = Number(env.MOCK_PRICE_DRIFT);
  return {
    failBook: list(env.MOCK_BOOKING_FAIL),
    failCancel: list(env.MOCK_CANCEL_FAIL),
    soldOut: list(env.MOCK_BOOKING_SOLD_OUT),
    ...(env.MOCK_SELLOUT_RATE != null && Number.isFinite(rate) ? { sellOutRate: Math.min(1, Math.max(0, rate)) } : {}),
    ...(env.MOCK_PRICE_DRIFT != null && env.MOCK_PRICE_DRIFT !== "" && Number.isFinite(drift) ? { drift } : {}),
  };
}

/** 0..1, stable for a string. */
export function seeded(s: string): number {
  return createHash("sha256").update(s).digest().readUInt32BE(0) / 0x1_0000_0000;
}

const listed = (list: readonly string[] | undefined, ref: string): boolean => !!list && (list.includes("*") || list.includes(ref));
const today = (b: MockBehavior): string => b.today ?? new Date().toISOString().slice(0, 10);

/** The mock's price for an item today: the planned price moved by up to ±8%, seeded by the item and the day. */
export function mockPrice(item: Pick<BookableItem, "itemRef" | "label" | "plannedMinor">, b: MockBehavior = {}): number {
  const drift = b.drift ?? (seeded(`${item.itemRef}|${item.label}|${today(b)}|drift`) * 2 - 1) * 0.08;
  return Math.max(0, Math.round(item.plannedMinor * (1 + drift)));
}

export const testCode = (): string => `TEST-${shortId(6).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6).padEnd(6, "X")}`;
const later = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

export function mockBookingProvider(kind: "stay" | "flight", b: MockBehavior = {}): BookingProvider {
  const what = kind === "stay" ? "hotel" : "airline";
  return {
    name: kind === "stay" ? "liteapi" : "duffel",
    kind,
    mode: "mock",
    async quote(item): Promise<Quote> {
      const soldOut = listed(b.soldOut, item.itemRef) || seeded(`${item.itemRef}|${item.label}|${today(b)}|sold`) < (b.sellOutRate ?? 0.05);
      if (soldOut) throw new ProviderError("sold_out", kind === "stay" ? "This hotel is sold out for these dates." : "These flights are sold out.");
      return { itemRef: item.itemRef, quoteRef: `mock_offer_${shortId(8)}`, amountMinor: mockPrice(item, b), currency: item.currency, expiresAt: later(30), data: {} };
    },
    async hold(quote): Promise<Hold> {
      if (listed(b.failHold, quote.itemRef)) throw new ProviderError("unavailable", `The ${what} could not hold this price. Try again in a moment.`, true);
      return { holdRef: `mock_hold_${shortId(8)}`, amountMinor: quote.amountMinor, currency: quote.currency, expiresAt: later(b.holdMinutes ?? 15), data: {} };
    },
    async book({ item, quote, hold }): Promise<Confirmation> {
      if (listed(b.failBook, item.itemRef)) throw new ProviderError("failed", `The ${what} could not confirm this booking.`);
      if (hold?.expiresAt && Date.parse(hold.expiresAt) < Date.now()) throw new ProviderError("expired", "The hold on this price ran out.");
      return { bookingRef: `mock_booking_${shortId(8)}`, code: testCode(), amountMinor: hold?.amountMinor ?? quote.amountMinor, currency: hold?.currency ?? quote.currency };
    },
    async cancel(conf): Promise<CancelResult> {
      if (conf.itemRef && listed(b.failCancel, conf.itemRef)) throw new ProviderError("failed", `The ${what} would not cancel this booking.`);
      return { cancelled: true, refundMinor: conf.amountMinor, feeMinor: 0, currency: conf.currency };
    },
    async status(conf): Promise<BookingStatus> {
      return conf.bookingRef.startsWith("mock_booking_") ? "confirmed" : "unknown";
    },
  };
}

/** A card that declines in mock mode: any email with "+decline" (like Stripe's test cards, for the UI's error path). */
export const MOCK_DECLINE = /\+decline@/i;

export function mockPaymentProvider(): PaymentProvider {
  return {
    name: "mock",
    mode: "mock",
    async create(): Promise<PaymentIntentInfo> {
      return { ref: `mock_pi_${shortId(10)}`, status: "requires_confirmation", clientSecret: null };
    },
    async authorize({ holder }) {
      if (MOCK_DECLINE.test(holder.email)) return { authorized: false, status: "requires_payment_method", reason: "The card was declined (demo)." };
      return { authorized: true, status: "requires_capture", reason: null };
    },
    async capture({ amountMinor }) {
      return { capturedMinor: amountMinor };
    },
    async release() {},
    async refund({ amountMinor }) {
      return { refundedMinor: amountMinor };
    },
  };
}
