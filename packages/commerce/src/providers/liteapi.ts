import type { ProviderMode } from "@trip/protocol";
import { toMinor, normCurrency } from "../money";
import type { StayDetails } from "../plan";
import { callJson } from "./http";
import { ProviderError, type BookingProvider, type BookingStatus, type CancelResult, type Confirmation, type Fetch, type Hold, type Party, type Quote } from "./types";

/*
 * Stays through LiteAPI (v3.0). Sandbox and live share the endpoints; the key decides (sandbox keys never charge).
 *   find the hotel  GET  api/data/hotels        (countryCode, latitude, longitude, radius >= 1000 m, hotelName)
 *   rates           POST api/hotels/rates       (hotelIds, checkin, checkout, currency, guestNationality, occupancies)
 *   hold            POST book/rates/prebook     (offerId, usePaymentSdk) -> prebookId, price, currency
 *   book            POST book/rates/book        (prebookId, holder, guests, payment.method, clientReference)
 *   cancel          PUT  book/bookings/{id}     -> status CANCELLED | CANCELLED_WITH_CHARGES, refund_amount
 * We collect the traveler's payment ourselves (Stripe), so LiteAPI is paid from our account ("ACC_CREDIT_CARD").
 */

const API = "https://api.liteapi.travel/v3.0";
const BOOK = "https://book.liteapi.travel/v3.0";

interface HotelRow { id: string; name?: string; latitude?: number; longitude?: number }
interface RateRow { rateId?: string; retailRate?: { total?: { amount: number; currency: string }[] } }
interface RoomType { offerId: string; offerRetailRate?: { amount: number; currency: string }; rates?: RateRow[] }
interface RatesResponse { data?: { hotelId: string; roomTypes?: RoomType[] }[] }

const tokens = (s: string): string[] => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((w) => w.length > 2 && !["hotel", "the", "and", "resort", "inn"].includes(w));
export function nameMatch(a: string, b: string): number {
  const ta = tokens(a);
  const tb = new Set(tokens(b));
  if (ta.length === 0 || tb.size === 0) return 0;
  return ta.filter((w) => tb.has(w)).length / ta.length;
}
const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
};

/** The planned hotel among LiteAPI's: the best name match near the planned spot, else the nearest one. */
export function pickHotel(rows: HotelRow[], stay: Pick<StayDetails, "name" | "lat" | "lng">): HotelRow | null {
  let best: { row: HotelRow; score: number } | null = null;
  for (const row of rows) {
    if (!row.id) continue;
    const name = nameMatch(stay.name, row.name ?? "");
    const dist = row.latitude != null && row.longitude != null ? km(stay, { lat: row.latitude, lng: row.longitude }) : 5;
    const score = name * 10 - dist;
    if (!best || score > best.score) best = { row, score };
  }
  return best?.row ?? null;
}

/** LiteAPI's occupancies: adults spread over the rooms. Child ages are not asked yet, so children are not sent. */
export function occupancies(party: Party): { adults: number; children: number[] }[] {
  const rooms = Math.max(1, party.rooms);
  return Array.from({ length: rooms }, (_, i) => ({ adults: Math.max(1, Math.floor(party.adults / rooms) + (i < party.adults % rooms ? 1 : 0)), children: [] }));
}

export function liteApiProvider(o: { key: string; mode: Exclude<ProviderMode, "mock">; fetch?: Fetch; guestNationality?: string }): BookingProvider {
  const f = o.fetch ?? fetch;
  const headers = { "X-API-Key": o.key, accept: "application/json", "content-type": "application/json" };
  const call = <T>(url: string, init: RequestInit = {}): Promise<T> => callJson<T>(f, "LiteAPI", url, { ...init, headers });

  return {
    name: "liteapi",
    kind: "stay",
    mode: o.mode,
    async quote(item, party): Promise<Quote> {
      const s = item.details;
      if (s.kind !== "stay") throw new ProviderError("bad_request", "LiteAPI books stays only.");
      if (!s.checkIn || !s.checkOut) throw new ProviderError("bad_request", "The stay has no dates yet.");
      if (!s.countryCode) throw new ProviderError("bad_request", "The stay's country is not known.");
      const q = new URLSearchParams({ countryCode: s.countryCode, latitude: String(s.lat), longitude: String(s.lng), radius: "1000", limit: "20" });
      let hotels = (await call<{ data?: HotelRow[] }>(`${API}/data/hotels?${q}&hotelName=${encodeURIComponent(s.name)}`)).data ?? [];
      if (hotels.length === 0) hotels = (await call<{ data?: HotelRow[] }>(`${API}/data/hotels?${q}`)).data ?? [];
      const hotel = pickHotel(hotels, s);
      if (!hotel) throw new ProviderError("sold_out", "No bookable hotel was found near this stay.");
      const currency = normCurrency(item.currency);
      const rates = await call<RatesResponse>(`${API}/hotels/rates`, {
        method: "POST",
        body: JSON.stringify({ hotelIds: [hotel.id], checkin: s.checkIn, checkout: s.checkOut, currency, guestNationality: o.guestNationality ?? "US", occupancies: occupancies(party) }),
      });
      let best: { offerId: string; amount: number; currency: string } | null = null;
      for (const h of rates.data ?? []) {
        for (const rt of h.roomTypes ?? []) {
          const total = rt.offerRetailRate ?? rt.rates?.[0]?.retailRate?.total?.[0];
          if (!rt.offerId || !total || !(total.amount > 0)) continue;
          if (!best || total.amount < best.amount) best = { offerId: rt.offerId, amount: total.amount, currency: normCurrency(total.currency, currency) };
        }
      }
      if (!best) throw new ProviderError("sold_out", "This hotel has no rooms for these dates.");
      return { itemRef: item.itemRef, quoteRef: best.offerId, amountMinor: toMinor(best.amount, best.currency), currency: best.currency, expiresAt: null, data: { hotelId: hotel.id, hotelName: hotel.name ?? null, rooms: party.rooms } };
    },
    async hold(quote): Promise<Hold> {
      const r = await call<{ data?: { prebookId?: string; price?: number; currency?: string } }>(`${BOOK}/rates/prebook`, { method: "POST", body: JSON.stringify({ offerId: quote.quoteRef, usePaymentSdk: false }) });
      const d = r.data;
      if (!d?.prebookId || !(typeof d.price === "number")) throw new ProviderError("unavailable", "LiteAPI could not hold this rate.", true);
      const currency = normCurrency(d.currency, quote.currency);
      return { holdRef: d.prebookId, amountMinor: toMinor(d.price, currency), currency, expiresAt: null, data: { rooms: quote.data.rooms ?? 1 } };
    },
    async book({ hold, holder, reference, quote }): Promise<Confirmation> {
      if (!hold?.holdRef) throw new ProviderError("expired", "The rate was not held; check the price again.");
      const rooms = Math.max(1, Number(hold.data.rooms ?? quote.data.rooms ?? 1));
      const person = { firstName: holder.firstName, lastName: holder.lastName, email: holder.email };
      const r = await call<{ data?: { bookingId?: string; status?: string; hotelConfirmationCode?: string | null; price?: number; currency?: string } }>(`${BOOK}/rates/book`, {
        method: "POST",
        body: JSON.stringify({
          prebookId: hold.holdRef,
          holder: { ...person, phone: holder.phone ?? "" },
          guests: Array.from({ length: rooms }, (_, i) => ({ occupancyNumber: i + 1, ...person })),
          payment: { method: "ACC_CREDIT_CARD" },
          clientReference: reference,
        }),
      });
      const d = r.data;
      if (!d?.bookingId || d.status !== "CONFIRMED") throw new ProviderError("failed", "The hotel did not confirm this booking.");
      const currency = normCurrency(d.currency, hold.currency);
      return { bookingRef: d.bookingId, code: d.hotelConfirmationCode || d.bookingId, amountMinor: typeof d.price === "number" ? toMinor(d.price, currency) : hold.amountMinor, currency };
    },
    async cancel(conf): Promise<CancelResult> {
      const r = await call<{ data?: { status?: string; refund_amount?: number; cancellation_fee?: number; currency?: string } }>(`${BOOK}/bookings/${encodeURIComponent(conf.bookingRef)}`, { method: "PUT" });
      const d = r.data ?? {};
      const currency = normCurrency(d.currency, conf.currency);
      const cancelled = d.status === "CANCELLED" || d.status === "CANCELLED_WITH_CHARGES";
      return { cancelled, refundMinor: typeof d.refund_amount === "number" ? toMinor(d.refund_amount, currency) : 0, feeMinor: typeof d.cancellation_fee === "number" ? toMinor(d.cancellation_fee, currency) : 0, currency };
    },
    async status(conf): Promise<BookingStatus> {
      try {
        const r = await call<{ data?: { status?: string } }>(`${BOOK}/bookings/${encodeURIComponent(conf.bookingRef)}`);
        const s = r.data?.status ?? "";
        return s === "CONFIRMED" ? "confirmed" : s.startsWith("CANCELLED") ? "cancelled" : s ? "pending" : "unknown";
      } catch {
        return "unknown";
      }
    },
  };
}

