import type { ProviderMode } from "@trip/protocol";
import { modeFor, providerKey, type Env } from "../config";
import { duffelProvider, type FlightTraveler } from "./duffel";
import { liteApiProvider } from "./liteapi";
import { mockBehaviorFromEnv, mockBookingProvider, mockPaymentProvider, type MockBehavior } from "./mock";
import { stripePayments } from "./stripe";
import type { BookArgs, BookingProvider, Fetch, PaymentProvider } from "./types";

export * from "./types";
export { mockBehaviorFromEnv, mockBookingProvider, mockPaymentProvider, mockPrice, seeded, testCode, MOCK_DECLINE, type MockBehavior } from "./mock";
export { liteApiProvider, nameMatch, occupancies, pickHotel } from "./liteapi";
export { duffelProvider, type FlightTraveler } from "./duffel";
export { stripeApi, stripePayments, type StripeApi } from "./stripe";

export interface ProviderOptions {
  env?: Env;
  /** Tests pass a fake fetch; nothing else should. */
  fetch?: Fetch;
  /** Mock mode's behaviour (failures, drift); default from the environment. */
  mock?: MockBehavior;
  /** Flights (Phase 4): every traveler's details for the airline. */
  travelers?: (args: BookArgs) => FlightTraveler[] | null;
}

const env = (o: ProviderOptions): Env => o.env ?? process.env;

/** Stays: LiteAPI in sandbox or live, our simulation in mock. */
export function stayProvider(o: ProviderOptions = {}): BookingProvider {
  const mode = modeFor("liteapi", env(o));
  if (mode === "mock") return mockBookingProvider("stay", o.mock ?? mockBehaviorFromEnv(env(o)));
  return liteApiProvider({ key: providerKey("liteapi", mode, env(o)), mode, fetch: o.fetch });
}

/** Flights: Duffel in sandbox or live, our simulation in mock. Checkout uses it only when FLIGHTS_IN_CHECKOUT=1. */
export function flightProvider(o: ProviderOptions = {}): BookingProvider {
  const mode = modeFor("duffel", env(o));
  if (mode === "mock") return mockBookingProvider("flight", o.mock ?? mockBehaviorFromEnv(env(o)));
  return duffelProvider({ token: providerKey("duffel", mode, env(o)), mode, fetch: o.fetch, travelers: o.travelers });
}

/** Payments: Stripe in sandbox (sk_test_) or live (sk_live_, only with COMMERCE_LIVE=1), instant in mock. */
export function paymentProvider(o: ProviderOptions = {}): PaymentProvider {
  const mode = modeFor("stripe", env(o));
  if (mode === "mock") return mockPaymentProvider();
  return stripePayments({ key: providerKey("stripe", mode, env(o)), mode, fetch: o.fetch });
}

const RANK: Record<ProviderMode, number> = { mock: 0, sandbox: 1, live: 2 };
/** The least real of several modes: an order is live only if every provider in it is. */
export const leastReal = (modes: readonly ProviderMode[]): ProviderMode => modes.reduce<ProviderMode>((a, m) => (RANK[m] < RANK[a] ? m : a), "live");
