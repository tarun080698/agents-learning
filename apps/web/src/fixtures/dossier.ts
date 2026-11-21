import { Dossier } from "@trip/protocol";
import { FIXTURE_BUDGET, FIXTURE_CHECKLIST, FIXTURE_DAYS, FIXTURE_DINING, FIXTURE_RATES, buildFixture, fixtureAfterPlan } from "./vietnam";

/** A locked-trip dossier for /dev/dossier and /dev/share, assembled from the Studio fixture. */
/** `currency` shows the fixture in a home currency (sample rates: see FIXTURE_RATES). */
export function buildDossierFixture(currency: string | null = null): Dossier {
  const view = buildFixture("done");
  const data = (id: string) => view.options[id]?.data ?? null;
  const code = currency?.toUpperCase() ?? "";
  const rate = FIXTURE_RATES[code];
  const display = rate ? { currency: code, rate, asOf: "2026-11-21T09:00:00.000Z" } : null;
  return Dossier.parse({
    tripId: "fixture", title: "Central Vietnam", version: 1, lockedAt: "2026-11-20T14:05:52.000Z",
    brief: display ? { ...view.trip.brief, budget: { ...view.trip.brief.budget, displayCurrency: display.currency } } : view.trip.brief,
    route: data("route-central"), flights: data("fl-icn"), stays: [data("st-riverside"), data("dn-beachfront")],
    days: FIXTURE_DAYS, dining: FIXTURE_DINING,
    logistics: FIXTURE_CHECKLIST.map((i) => ({ ...i, choice: i.id === "evisa" ? "remind" : i.id === "esim" ? "add" : i.id === "insurance" ? "skip" : null })),
    budget: display ? { ...FIXTURE_BUDGET, display } : FIXTURE_BUDGET,
    bookingLinks: [
      { slotId: "flights", label: "Korean Air · JFK ⇄ DAD via ICN", url: "https://www.koreanair.com", deadline: "2026-12-15" },
      { slotId: "stay:hoi-an", label: "Lantern Riverside Boutique · 3 nights", url: "https://example.com/stay/riverside", deadline: null },
      { slotId: "stay:da-nang", label: "My Khe Beachfront Hotel · 1 night", url: "https://example.com/stay/my-khe", deadline: null },
      { slotId: "logistics", label: "Vietnam e-visa application", url: "https://evisa.gov.vn", deadline: "2027-02-15" },
      { slotId: "dining", label: "Morning Glory Original · dinner, Feb 23", url: "https://example.com/book/morning-glory", deadline: "2027-02-20" },
    ],
    packing: ["Light rain jacket", "Linen shirts and shorts", "Sandals you can walk in", "Sun hat and reef-safe sunscreen", "Swimwear", "Universal adapter (types A, C)", "Printed e-visa", "A scarf for temples and pagodas"],
    taxiSheet: [
      { name: "Lantern Riverside Boutique", address: "58 Nguyen Phuc Chu, An Hoi, Hoi An", localAddress: "58 Nguyễn Phúc Chu, An Hội, Hội An, Quảng Nam" },
      { name: "My Khe Beachfront Hotel", address: "232 Vo Nguyen Giap, My Khe, Da Nang", localAddress: "232 Võ Nguyên Giáp, Mỹ Khê, Sơn Trà, Đà Nẵng" },
      { name: "Da Nang International Airport", address: "Hai Chau District, Da Nang", localAddress: "Sân bay quốc tế Đà Nẵng, Hải Châu, Đà Nẵng" },
      { name: "My Son Sanctuary", address: "Duy Phu, Duy Xuyen, Quang Nam", localAddress: "Thánh địa Mỹ Sơn, Duy Phú, Duy Xuyên, Quảng Nam" },
    ],
    ics: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//trip-studio//fixture//EN\r\nEND:VCALENDAR\r\n",
    status: "ready", ...fixtureAfterPlan(),
  });
}

/**
 * The same dossier as the public share page gets it: only attached bookings, and nothing that identifies the
 * booking or the traveler (no code, name, price, address, terms or file).
 */
export function buildSharedDossierFixture(currency: string | null = null, base: Dossier | null = null): Dossier {
  const d = base ?? buildDossierFixture(currency);
  const bookings = (d.bookings ?? []).filter((b) => b.status === "attached").map((b) => ({
    ...b, mismatches: [], fileId: null, fileName: null,
    booking: { ...b.booking, confirmationCode: null, travelerNames: [], pricePaid: null, currency: null, address: null, cancellation: null },
  }));
  return { ...d, bookings, bookables: undefined, updates: undefined, monitor: undefined, debrief: undefined };
}
