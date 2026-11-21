import type { FlightData, Source } from "@trip/protocol";
import { addDays, isIsoDate } from "../shared/dates";
import { mockNow } from "../shared/mock";
import { source } from "../shared/text";
import type { MockFn } from "../shared/types";

type Candidate = { id: string; title: string; data: FlightData; sources: Source[] };

interface Template {
  key: string; via: string; airline: string; fare: number; summary: string; label: string;
  /** Outbound: days before trip start the flight leaves, local times, hours door to door. */
  out: { departOffset: number; depart: string; arrive: string; hours: number };
  back: { depart: string; arriveOffset: number; arrive: string; hours: number };
  baggage: string; site: [string, string];
}

/** Illustrative long-haul itineraries into Asia. Fares are per adult, round trip. */
const ASIA: Template[] = [
  { key: "icn", via: "ICN", airline: "Korean Air", fare: 1120, summary: "1 stop via ICN", label: "lands 10:40",
    out: { departOffset: -1, depart: "00:50", arrive: "10:40", hours: 21.8 }, back: { depart: "12:10", arriveOffset: 0, arrive: "20:50", hours: 20.7 },
    baggage: "Two checked bags of 23 kg included on the long-haul legs.", site: ["https://www.koreanair.com/", "Korean Air (routes and schedules)"] },
  { key: "tpe", via: "TPE", airline: "EVA Air", fare: 940, summary: "1 stop via TPE", label: "lands 22:15",
    out: { departOffset: -1, depart: "01:25", arrive: "22:15", hours: 32.8 }, back: { depart: "19:05", arriveOffset: 1, arrive: "06:30", hours: 23.4 },
    baggage: "Two checked bags of 23 kg included.", site: ["https://www.evaair.com/", "EVA Air (routes and schedules)"] },
  { key: "icn-stopover", via: "ICN", airline: "Korean Air", fare: 1180, summary: "Seoul stopover, 1 stop via ICN", label: "+1 day in Seoul",
    out: { departOffset: -2, depart: "00:50", arrive: "10:40", hours: 45.8 }, back: { depart: "12:10", arriveOffset: 0, arrive: "20:50", hours: 20.7 },
    baggage: "Two checked bags of 23 kg included; bags can be short-checked to Seoul.", site: ["https://www.koreanair.com/", "Korean Air (routes and schedules)"] },
  { key: "hkg", via: "HKG", airline: "Cathay Pacific", fare: 1290, summary: "1 stop via HKG", label: "lands 13:55",
    out: { departOffset: -1, depart: "01:45", arrive: "13:55", hours: 24.2 }, back: { depart: "15:10", arriveOffset: 0, arrive: "22:40", hours: 19.5 },
    baggage: "One checked bag of 23 kg included in the lowest fare.", site: ["https://www.cathaypacific.com/", "Cathay Pacific (routes and schedules)"] },
];

const GENERIC: Template[] = [
  { key: "one-stop", via: "LHR", airline: "British Airways", fare: 780, summary: "1 stop via LHR", label: "lands 11:20",
    out: { departOffset: -1, depart: "19:30", arrive: "11:20", hours: 12.5 }, back: { depart: "13:05", arriveOffset: 0, arrive: "19:45", hours: 13.2 },
    baggage: "One checked bag of 23 kg included.", site: ["https://www.britishairways.com/", "British Airways (routes and schedules)"] },
  { key: "value", via: "IST", airline: "Turkish Airlines", fare: 640, summary: "1 stop via IST", label: "lands 21:40",
    out: { departOffset: -1, depart: "23:55", arrive: "21:40", hours: 17.5 }, back: { depart: "07:15", arriveOffset: 0, arrive: "18:30", hours: 18.1 },
    baggage: "Two checked bags of 23 kg included.", site: ["https://www.turkishairlines.com/", "Turkish Airlines (routes and schedules)"] },
  { key: "two-stop", via: "DOH", airline: "Qatar Airways", fare: 705, summary: "1 stop via DOH", label: "lands 15:10",
    out: { departOffset: -1, depart: "21:10", arrive: "15:10", hours: 19.4 }, back: { depart: "09:40", arriveOffset: 0, arrive: "22:05", hours: 20.3 },
    baggage: "One checked bag of 25 kg included.", site: ["https://www.qatarairways.com/", "Qatar Airways (routes and schedules)"] },
];

const ASIA_AIRPORTS = new Set(["HAN", "DAD", "SGN", "CXR", "PQC", "HUI", "VCA", "BKK", "CNX", "HND", "NRT", "KIX", "ICN", "SIN", "DPS", "SAI", "PNH", "HKG", "TPE", "MNL", "KUL"]);

export const mock: MockFn<"flight_scout"> = (input) => {
  const { brief, route } = input;
  const origin = (brief.origin?.airport ?? "JFK").toUpperCase();
  const entry = route.entryAirport.toUpperCase();
  const exit = route.exitAirport.toUpperCase();
  const start = isIsoDate(brief.dates.start) ? brief.dates.start : null;
  const end = isIsoDate(brief.dates.end) ? brief.dates.end : start && brief.nights ? addDays(start, brief.nights) : null;
  const paying = Math.max(1, brief.travelers.adults) + brief.travelers.children * 0.75;
  const checkedAt = mockNow();
  const templates = (ASIA_AIRPORTS.has(entry) ? ASIA : GENERIC).filter((t) => t.via !== origin && t.via !== entry);

  let candidates: Candidate[] = templates.map((t) => {
    const stopover = t.key.includes("stopover");
    const data: FlightData = {
      kind: "flights", summary: t.summary,
      outbound: {
        from: origin, to: entry, stops: 1, via: [t.via], airline: t.airline, durationHours: t.out.hours,
        departLocal: start ? `${addDays(start, t.out.departOffset)}T${t.out.depart}` : null, arriveLocal: start ? `${start}T${t.out.arrive}` : null,
      },
      inbound: {
        from: exit, to: origin, stops: 1, via: [t.via], airline: t.airline, durationHours: t.back.hours,
        departLocal: end ? `${end}T${t.back.depart}` : null, arriveLocal: end ? `${addDays(end, t.back.arriveOffset)}T${t.back.arrive}` : null,
      },
      price: { amount: Math.round(t.fare * paying), currency: "USD", basis: "total", freshness: "estimate", checkedAt },
      baggageNote: t.baggage,
    };
    return {
      id: `flight-${origin}-${entry}-${t.key}`.toLowerCase(),
      title: stopover ? `Seoul stopover · ${t.label}` : `${t.summary} · ${t.label}`,
      data,
      sources: [source(t.site[0], t.site[1], checkedAt), source("https://www.google.com/travel/flights", "Google Flights (typical fares for the route)", checkedAt)],
    };
  });

  const wants = input.constraints.join(" ").toLowerCase();
  if (/\b(no stopover|no layover night|fastest|shortest|quick)/.test(wants)) candidates = candidates.filter((c) => !c.id.includes("stopover"));
  const byPrice = (a: Candidate, b: Candidate) => a.data.price.amount - b.data.price.amount;
  const byTime = (a: Candidate, b: Candidate) => (a.data.outbound.durationHours ?? 99) - (b.data.outbound.durationHours ?? 99);
  const byArrival = (a: Candidate, b: Candidate) => (a.data.outbound.arriveLocal ?? "").slice(11).localeCompare((b.data.outbound.arriveLocal ?? "").slice(11));
  if (/\b(cheap|cheaper|cheapest|budget|value|less)\b/.test(wants)) candidates.sort(byPrice);
  else if (/\b(fast|faster|fastest|short|shorter|shortest|quick)\b/.test(wants)) candidates.sort(byTime);
  else if (/\b(morning|early|before noon|daytime)\b/.test(wants)) candidates.sort(byArrival);
  const maxPrice = wants.match(/(?:under|below|max|<=?)\s*\$?\s*(\d[\d,]*)/);
  if (maxPrice) {
    const cap = Number(maxPrice[1]!.replace(/,/g, ""));
    const within = candidates.filter((c) => c.data.price.amount <= cap);
    if (within.length > 0) candidates = within;
  }

  return {
    output: { candidates },
    notes: [`searching ${origin} to ${entry}${start ? ` around ${start}` : ""}`, `comparing one-stop routes via ${templates.map((t) => t.via).filter((v, i, a) => a.indexOf(v) === i).join(", ")}`, "checking arrival times and baggage rules"],
  };
};
