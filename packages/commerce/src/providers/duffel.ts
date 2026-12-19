import type { ProviderMode } from "@trip/protocol";
import { fromMinor, normCurrency, toMinor } from "../money";
import { callJson } from "./http";
import { ProviderError, type BookArgs, type BookingProvider, type BookingStatus, type CancelResult, type Confirmation, type Fetch, type Hold, type Party, type Quote } from "./types";

/*
 * Flights through Duffel (API v2, test mode with a duffel_test_ token). Built now, switched off in checkout until
 * Phase 4 (FLIGHTS_IN_CHECKOUT=1): flights earn nothing and need every traveler's name and date of birth.
 *   offers   POST /air/offer_requests?return_offers=true  { data: { slices, passengers, cabin_class } }
 *   re-price GET  /air/offers/{id}
 *   book     POST /air/orders  { data: { type: "instant", selected_offers, passengers, payments: [{ type: "balance" }] } }
 *   cancel   POST /air/order_cancellations { data: { order_id } }, then POST /air/order_cancellations/{id}/actions/confirm
 */

const BASE = "https://api.duffel.com";

export interface FlightTraveler { givenName: string; familyName: string; bornOn: string; gender: "m" | "f"; title: "mr" | "ms" | "mrs" | "miss" | "dr"; email: string; phone: string }

interface Offer { id: string; total_amount: string; total_currency: string; expires_at?: string; owner?: { name?: string }; passengers?: { id: string }[]; payment_requirements?: { requires_instant_payment?: boolean } }

export function duffelProvider(o: { token: string; mode: Exclude<ProviderMode, "mock">; fetch?: Fetch; travelers?: (args: BookArgs) => FlightTraveler[] | null }): BookingProvider {
  const f = o.fetch ?? fetch;
  const headers = { Authorization: `Bearer ${o.token}`, "Duffel-Version": "v2", accept: "application/json", "content-type": "application/json" };
  const call = <T>(url: string, init: RequestInit = {}): Promise<T> => callJson<T>(f, "Duffel", url, { ...init, headers });

  return {
    name: "duffel",
    kind: "flight",
    mode: o.mode,
    async quote(item, party: Party): Promise<Quote> {
      const d = item.details;
      if (d.kind !== "flight") throw new ProviderError("bad_request", "Duffel books flights only.");
      if (d.mode !== "flight") throw new ProviderError("bad_request", "Only flights can be booked here.");
      const out = d.departLocal?.slice(0, 10);
      const back = d.returnLocal?.slice(0, 10);
      if (!out) throw new ProviderError("bad_request", "The flights have no date yet.");
      const slices = [{ origin: d.from, destination: d.to, departure_date: out }, ...(back ? [{ origin: d.returnFrom, destination: d.returnTo, departure_date: back }] : [])];
      // Child ages are not asked yet: children travel as 10-year-olds in the search.
      const passengers = [...Array.from({ length: Math.max(1, party.adults) }, () => ({ type: "adult" })), ...Array.from({ length: party.children }, () => ({ age: 10 }))];
      const r = await call<{ data?: { offers?: Offer[] } }>(`${BASE}/air/offer_requests?return_offers=true`, { method: "POST", body: JSON.stringify({ data: { slices, passengers, cabin_class: "economy" } }) });
      const offers = (r.data?.offers ?? []).filter((x) => Number(x.total_amount) > 0);
      const airline = d.airline?.toLowerCase() ?? null;
      const same = airline ? offers.filter((x) => x.owner?.name?.toLowerCase().includes(airline)) : [];
      const pick = [...(same.length > 0 ? same : offers)].sort((a, b) => Number(a.total_amount) - Number(b.total_amount))[0];
      if (!pick) throw new ProviderError("sold_out", "No flights were found for these dates.");
      const currency = normCurrency(pick.total_currency);
      return { itemRef: item.itemRef, quoteRef: pick.id, amountMinor: toMinor(Number(pick.total_amount), currency), currency, expiresAt: pick.expires_at ?? null, data: { passengerIds: (pick.passengers ?? []).map((p) => p.id), airline: pick.owner?.name ?? null } };
    },
    async hold(quote): Promise<Hold> {
      const r = await call<{ data?: Offer }>(`${BASE}/air/offers/${encodeURIComponent(quote.quoteRef)}`);
      const offer = r.data;
      if (!offer) throw new ProviderError("expired", "This fare is no longer available.");
      const currency = normCurrency(offer.total_currency, quote.currency);
      return { holdRef: null, amountMinor: toMinor(Number(offer.total_amount), currency), currency, expiresAt: offer.expires_at ?? quote.expiresAt, data: { passengerIds: (offer.passengers ?? []).map((p) => p.id) } };
    },
    async book(args): Promise<Confirmation> {
      const travelers = o.travelers?.(args) ?? null;
      const ids = (args.hold?.data.passengerIds ?? args.quote.data.passengerIds ?? []) as string[];
      if (!travelers || travelers.length !== ids.length) throw new ProviderError("bad_request", "Flights need every traveler's name and date of birth.");
      const amountMinor = args.hold?.amountMinor ?? args.quote.amountMinor;
      const currency = args.hold?.currency ?? args.quote.currency;
      const r = await call<{ data?: { id?: string; booking_reference?: string; total_amount?: string; total_currency?: string } }>(`${BASE}/air/orders`, {
        method: "POST",
        body: JSON.stringify({ data: {
          type: "instant",
          selected_offers: [args.quote.quoteRef],
          passengers: ids.map((id, i) => ({ id, given_name: travelers[i]!.givenName, family_name: travelers[i]!.familyName, born_on: travelers[i]!.bornOn, gender: travelers[i]!.gender, title: travelers[i]!.title, email: travelers[i]!.email, phone_number: travelers[i]!.phone })),
          payments: [{ type: "balance", amount: fromMinor(amountMinor, currency).toFixed(2), currency }],
          metadata: { reference: args.reference },
        } }),
      });
      const d = r.data;
      if (!d?.id || !d.booking_reference) throw new ProviderError("failed", "The airline did not confirm this booking.");
      const cur = normCurrency(d.total_currency, currency);
      return { bookingRef: d.id, code: d.booking_reference, amountMinor: d.total_amount ? toMinor(Number(d.total_amount), cur) : amountMinor, currency: cur };
    },
    async cancel(conf): Promise<CancelResult> {
      const c = await call<{ data?: { id?: string; refund_amount?: string | null; refund_currency?: string | null } }>(`${BASE}/air/order_cancellations`, { method: "POST", body: JSON.stringify({ data: { order_id: conf.bookingRef } }) });
      if (!c.data?.id) return { cancelled: false, refundMinor: 0, feeMinor: 0, currency: conf.currency };
      await call(`${BASE}/air/order_cancellations/${encodeURIComponent(c.data.id)}/actions/confirm`, { method: "POST" });
      const currency = normCurrency(c.data.refund_currency, conf.currency);
      const refund = c.data.refund_amount ? toMinor(Number(c.data.refund_amount), currency) : 0;
      return { cancelled: true, refundMinor: refund, feeMinor: Math.max(0, conf.amountMinor - refund), currency };
    },
    async status(conf): Promise<BookingStatus> {
      try {
        const r = await call<{ data?: { cancelled_at?: string | null; booking_reference?: string } }>(`${BASE}/air/orders/${encodeURIComponent(conf.bookingRef)}`);
        return r.data?.cancelled_at ? "cancelled" : r.data?.booking_reference ? "confirmed" : "unknown";
      } catch {
        return "unknown";
      }
    },
  };
}
