import type { Brief, ChecklistItem, DayPlan, DiningPick, Dossier, FlightData, RouteData, Slot, StayData } from "@trip/protocol";
import { AIRPORTS, distanceKm, nearestAirport } from "@trip/knowledge";
import type { Algos } from "../contracts";
import { mergeDining } from "./meals";
import { dataOfKind, resolveOption } from "./select";
import { addDays, isIsoDate, monthOf, parseLocal, toMin } from "./time";

type BookingLink = Dossier["bookingLinks"][number];

/* ------------------------------------------------------------------ */
/* Booking links                                                        */
/* ------------------------------------------------------------------ */

export function googleFlightsUrl(from: string, to: string, depart: string | null, ret: string | null): string {
  const q = `Flights from ${from} to ${to}${depart ? ` on ${depart}` : ""}${ret ? ` through ${ret}` : depart ? " one way" : ""}`;
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}`;
}

export function googleMapsSearchUrl(query: string, placeId: string | null = null): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}${placeId ? `&query_place_id=${encodeURIComponent(placeId)}` : ""}`;
}

export function googleSearchUrl(query: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

function flightLinks(slotId: string, f: FlightData, brief: Brief): BookingLink[] {
  const depart = parseLocal(f.outbound.departLocal)?.date ?? (isIsoDate(brief.dates.start) ? brief.dates.start : null);
  const ret = parseLocal(f.inbound.departLocal)?.date ?? (isIsoDate(brief.dates.end) ? brief.dates.end : null);
  const mode = f.outbound.mode ?? "flight";
  // A train, coach or ferry is booked with whoever runs it; a drive needs no ticket.
  if (mode === "drive") return [];
  if (mode !== "flight") {
    const who = f.outbound.operator ?? f.outbound.airline ?? mode;
    const a = f.outbound.fromStation ?? f.outbound.from;
    const b = f.outbound.toStation ?? f.outbound.to;
    return [{ slotId, label: `${who}: ${a} to ${b}`, url: googleSearchUrl(`${who} ${a} to ${b} tickets${depart ? ` ${depart}` : ""}`), deadline: null }];
  }
  const roundTrip = f.inbound.from === f.outbound.to && f.inbound.to === f.outbound.from;
  if (roundTrip) {
    return [{ slotId, label: `Flights ${f.outbound.from} to ${f.outbound.to}`, url: googleFlightsUrl(f.outbound.from, f.outbound.to, depart, ret), deadline: null }];
  }
  return [
    { slotId, label: `Flight ${f.outbound.from} to ${f.outbound.to}`, url: googleFlightsUrl(f.outbound.from, f.outbound.to, depart, null), deadline: null },
    { slotId, label: `Flight ${f.inbound.from} to ${f.inbound.to}`, url: googleFlightsUrl(f.inbound.from, f.inbound.to, ret, null), deadline: null },
  ];
}

/* ------------------------------------------------------------------ */
/* Packing                                                              */
/* ------------------------------------------------------------------ */

const PACKING_RULES: readonly { match: RegExp; items: readonly string[] }[] = [
  { match: /\b(beach|snorkel|snorkelling|surf|lagoon)\b/i, items: ["Swimwear", "Quick-dry towel", "Reef-safe sunscreen"] },
  { match: /\b(boat|cruise|basket boat|ferry|rafting|kayak)/i, items: ["Dry bag for phone and camera"] },
  { match: /\b(temple|pagoda|sanctuary|shrine|mosque|church|cathedral|monastery|wat|mausoleum|palace)/i, items: ["Clothes that cover shoulders and knees (churches, temples and other sacred sites)"] },
  { match: /\b(hike|hiking|trek|mountain|mountains|cave|waterfall|trail|peak|pass|national park)/i, items: ["Sturdy walking shoes with grip", "Refillable water bottle"] },
  { match: /\b(sunrise|dawn)/i, items: ["Light layer for early starts"] },
  { match: /\b(bike|bicycle|cycling|motorbike|scooter)/i, items: ["Closed-toe shoes for riding"] },
  { match: /\b(market|street food|night market)/i, items: ["Small notes in local cash"] },
  { match: /\b(cooking class|food tour)/i, items: ["Note of dietary needs in the local language"] },
  { match: /\b(show|opera|theatre|theater|fine dining|rooftop)/i, items: ["One smart-casual outfit"] },
];

/** Deterministic packing list from where and when the trip is, and what is on the plan. */
export function buildPacking(args: { brief: Brief; route: RouteData | null; flights: FlightData | null; days: DayPlan[]; dining: DiningPick[]; logistics: ChecklistItem[] }): string[] {
  const out: string[] = [];
  const add = (...items: string[]): void => { for (const i of items) if (!out.includes(i)) out.push(i); };

  // A trip inside the traveler's own country needs an ID for the flight, not a passport, an adapter or a no-fee card.
  const home = AIRPORTS[(args.brief.origin?.airport ?? "").toUpperCase()]?.country ?? null;
  const firstBase = args.route?.bases[0];
  const there = args.route ? AIRPORTS[args.route.entryAirport.toUpperCase()]?.country ?? (firstBase ? AIRPORTS[nearestAirport(firstBase, 300)?.iata ?? ""]?.country ?? null : null) : null;
  const domestic = home !== null && home === there;
  if (domestic) add("Government photo ID for the flight", "Booking confirmations (offline copies)", "Phone and charger", "Bank card and a little cash", "Any prescription medication", "Comfortable walking shoes");
  else add("Passport, plus a photo of the ID page", "Booking confirmations (offline copies)", "Phone, charger and a universal power adapter", "Bank card with no foreign fees, and some cash", "Any prescription medication", "Comfortable walking shoes");

  const month = monthOf(args.days[0]?.date) ?? monthOf(args.brief.dates.start);
  const lat = args.route?.bases[0]?.lat ?? null;
  if (lat !== null) {
    const north = lat >= 0;
    const tropical = Math.abs(lat) < 23.5;
    if (tropical) {
      add("Light, breathable clothing", "Sunscreen and a hat", "Insect repellent");
      const wet = month !== null && (north ? month >= 5 && month <= 10 : month >= 11 || month <= 4);
      if (wet) add("Packable rain jacket");
      else if (month !== null && Math.abs(lat) >= 10 && (north ? month === 12 || month <= 2 : month >= 6 && month <= 8)) add("Light layer for cooler evenings");
    } else if (month !== null) {
      const winter = north ? month === 12 || month <= 2 : month >= 6 && month <= 8;
      const summer = north ? month >= 6 && month <= 8 : month === 12 || month <= 2;
      if (winter) add("Warm coat, hat and gloves", "Thermal base layer");
      else if (summer) add("Light, breathable clothing", "Sunscreen and a hat");
      else add("Layers for changeable weather", "Packable rain jacket");
    } else add("Layers for changeable weather");
  } else add("Layers for changeable weather");

  const text = [
    ...args.days.flatMap((d) => d.items.filter((i) => i.type === "activity" || i.type === "anchor").map((i) => `${i.title} ${i.note ?? ""}`)),
    ...(args.route?.highlights ?? []),
    ...args.dining.map((p) => p.name),
  ].join(" \n ");
  // Swimwear in a cold month is leftover copy, whatever word in the plan set it off.
  const m = month;
  // Outside the tropics the sea is for swimming from late spring to early autumn only.
  const coldSeason = lat !== null && Math.abs(lat) >= 30 && m !== null && (lat >= 0 ? m >= 10 || m <= 4 : m >= 4 && m <= 10);
  for (const rule of PACKING_RULES) {
    if (coldSeason && rule.items.includes("Swimwear")) continue;
    if (rule.match.test(text)) add(...rule.items);
  }
  const deepWinter = lat !== null && Math.abs(lat) >= 35 && m !== null && (lat >= 0 ? m >= 11 || m <= 3 : m >= 5 && m <= 9);
  if (deepWinter && !out.some((x) => /warm coat/i.test(x))) add("Warm coat, hat and gloves");

  const longHaul = Math.max(args.flights?.outbound.durationHours ?? 0, args.flights?.inbound.durationHours ?? 0) >= 8;
  if (longHaul) add("Neck pillow and eye mask for the long-haul flight");
  if (args.brief.travelers.children > 0) add("Snacks, entertainment and a change of clothes for the kids");
  // A checklist line about the weather ("Pack for 32 to 48°F") is advice, not an item: the list already reflects the climate.
  for (const c of args.logistics) {
    const line = c.title.replace(/^packing\s*[·:-]\s*/i, "").replace(/^./, (ch) => ch.toUpperCase());
    if (c.category === "packing" && c.choice !== "skip" && !/\d|°|\b(warm|cold|hot|humid|rain|damp|wet|dry) (days|nights|and)\b/i.test(line)) add(line);
  }
  // One line about shoes is enough, and a dietary note only when there is a dietary need.
  const sturdy = out.some((x) => /sturdy walking shoes/i.test(x));
  return out.filter((x) => !(sturdy && x === "Comfortable walking shoes") && !(/dietary needs/i.test(x) && args.brief.hard.dietary.length === 0));
}

/* ------------------------------------------------------------------ */
/* iCalendar                                                            */
/* ------------------------------------------------------------------ */

const icsEscape = (s: string): string => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

function utf8Length(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

/** RFC 5545 line folding: at most 75 octets per line, continuation lines start with one space. */
function fold(line: string): string {
  const parts: string[] = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const b = utf8Length(ch);
    if (bytes + b > 75) {
      parts.push(cur);
      cur = ` ${ch}`;
      bytes = 1 + b;
    } else {
      cur += ch;
      bytes += b;
    }
  }
  parts.push(cur);
  return parts.join("\r\n");
}

const icsLocal = (date: string, hhmm: string): string => {
  const min = toMin(hhmm);
  return `${date.slice(0, 10).replace(/-/g, "")}T${String(Math.floor(min / 60) % 24).padStart(2, "0")}${String(min % 60).padStart(2, "0")}00`;
};

function icsStamp(lockedAt: string | null, firstDate: string | null): string {
  const d = lockedAt ? new Date(lockedAt) : null;
  if (d && Number.isFinite(d.getTime())) return `${d.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
  return `${(firstDate && isIsoDate(firstDate) ? firstDate : "1970-01-01").replace(/-/g, "")}T000000Z`;
}

/** One VEVENT per day item, in floating local time (no TZID, no Z) so it reads right wherever the trip is. */
export function buildIcs(args: { tripId: string; title: string; version: number; lockedAt: string | null; days: DayPlan[] }): string {
  const stamp = icsStamp(args.lockedAt, args.days[0]?.date ?? null);
  const lines: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Trip Engine//Dossier//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsEscape(args.title)}`];
  for (const day of args.days) {
    if (!isIsoDate(day.date)) continue;
    for (const it of day.items) {
      const start = icsLocal(day.date, it.start);
      const end = toMin(it.end) >= toMin(it.start) ? icsLocal(day.date, it.end) : start;
      lines.push("BEGIN:VEVENT", `UID:${icsEscape(`${args.tripId}-d${day.index}-${it.id}`)}@trip-engine`, `DTSTAMP:${stamp}`, `SEQUENCE:${Math.max(0, args.version)}`, `DTSTART:${start}`, `DTEND:${end}`, `SUMMARY:${icsEscape(it.title)}`);
      if (it.lat !== null && it.lng !== null) lines.push(`LOCATION:${icsEscape(`${it.title} (${it.lat.toFixed(5)}, ${it.lng.toFixed(5)})`)}`, `GEO:${it.lat.toFixed(6)};${it.lng.toFixed(6)}`);
      if (it.note) lines.push(`DESCRIPTION:${icsEscape(it.note)}`);
      lines.push("END:VEVENT");
    }
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

/* ------------------------------------------------------------------ */
/* Dossier                                                              */
/* ------------------------------------------------------------------ */

function externalRecord(slot: Slot): Record<string, unknown> | null {
  if (!slot.decision || slot.decision.optionId !== null || slot.status === "waived") return null;
  return { kind: "external", slotId: slot.slotId, label: slot.label, ...(slot.decision.external ?? {}) };
}

const NEEDS_BOOKING_NOTE = /\b(book|reserv|ticket|pre-?order)/i;

/** Everything the locked-trip page and the share page render, assembled from decided options only. */
export const buildDossier: Algos["buildDossier"] = ({ tripId, title, version, lockedAt, brief, slots, options, budget }) => {
  const pick = (slot: Slot) => resolveOption(slot, options, false);
  const bookingLinks: BookingLink[] = [];
  const routeSlot = slots.find((s) => s.kind === "route");
  const route: RouteData | null = routeSlot ? dataOfKind(pick(routeSlot), "route") : null;
  let flights: FlightData | Record<string, unknown> | null = null;
  let flightData: FlightData | null = null;
  const stayEntries: { slot: Slot; data: StayData | Record<string, unknown>; baseId: string | null }[] = [];
  let days: DayPlan[] = [];
  let daysSlotId = "days";
  let dining: DiningPick[] = [];
  let diningSlotId = "dining";
  let logistics: ChecklistItem[] = [];

  for (const slot of slots) {
    const r = pick(slot);
    const ext = r ? null : externalRecord(slot);
    switch (slot.kind) {
      case "flights": {
        const f = dataOfKind(r, "flights");
        if (f) { flights = f; flightData = f; bookingLinks.push(...flightLinks(slot.slotId, f, brief)); }
        else if (ext) flights = ext;
        break;
      }
      case "stay": {
        const s = dataOfKind(r, "stay");
        if (s) stayEntries.push({ slot, data: s, baseId: s.baseId });
        else if (ext) stayEntries.push({ slot, data: ext, baseId: slot.slotId.includes(":") ? slot.slotId.slice(slot.slotId.indexOf(":") + 1) : null });
        break;
      }
      case "days": {
        const d = dataOfKind(r, "days");
        if (d) { days = d.days; daysSlotId = slot.slotId; }
        break;
      }
      case "dining": {
        const d = dataOfKind(r, "dining");
        if (d) { dining = d.picks; diningSlotId = slot.slotId; }
        break;
      }
      case "logistics": {
        const l = dataOfKind(r, "logistics");
        if (l) logistics = l.items.filter((i) => i.choice !== "skip");
        break;
      }
      default:
        break;
    }
  }

  // Stays in travel order.
  const baseOrder = new Map<string, number>(route?.bases.map((b, i) => [b.id, i]) ?? []);
  const baseName = (id: string | null): string | null => (id === null ? null : route?.bases.find((b) => b.id === id)?.name ?? null);
  const orderedStays = stayEntries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (baseOrder.get(a.e.baseId ?? "") ?? 1e6) - (baseOrder.get(b.e.baseId ?? "") ?? 1e6) || a.i - b.i)
    .map((x) => x.e);

  const taxiSheet: Dossier["taxiSheet"] = [];
  const stayLinks: BookingLink[] = [];
  for (const e of orderedStays) {
    if (e.data.kind !== "stay") continue;
    const s = e.data as StayData;
    const town = baseName(s.baseId);
    const address = town && !s.area.toLowerCase().includes(town.toLowerCase()) ? `${s.area}, ${town}` : s.area;
    taxiSheet.push({ name: s.name, address, localAddress: null });
    stayLinks.push({ slotId: e.slot.slotId, label: `Book ${s.name}`, url: s.bookingUrl ?? googleMapsSearchUrl(`${s.name} ${address}`, s.placeId), deadline: null });
  }
  bookingLinks.push(...stayLinks);

  // A move between bases that is really a flight is something to book: a search for that day between the nearest airports.
  if (route && isIsoDate(brief.dates.start)) {
    let offset = 0;
    for (let i = 0; i + 1 < route.bases.length; i++) {
      const a = route.bases[i];
      const b = route.bases[i + 1];
      if (!a || !b) continue;
      offset += a.nights;
      if (distanceKm(a, b) <= 800) continue;
      const from = nearestAirport(a, 150)?.iata;
      const to = nearestAirport(b, 150)?.iata;
      if (from && to && from !== to) bookingLinks.push({ slotId: daysSlotId, label: `Flight ${from} to ${to} (${a.name} to ${b.name})`, url: googleFlightsUrl(from, to, addDays(brief.dates.start, offset), null), deadline: addDays(brief.dates.start, offset) });
    }
  }

  // Activities that need (or probably need) a ticket: flagged in the note, or carrying a price.
  const seen = new Set<string>();
  for (const day of days) {
    const town = baseName(day.baseId) ?? "";
    for (const it of day.items) {
      if (it.type !== "activity" && it.type !== "anchor") continue;
      // A link only where there is something to reserve: flagged as bookable, or a ticket that costs real money.
      if (!(NEEDS_BOOKING_NOTE.test(it.note ?? "") || (it.cost !== null && it.cost >= 15))) continue;
      const key = it.activityId ?? it.title;
      if (seen.has(key)) continue;
      seen.add(key);
      bookingLinks.push({ slotId: daysSlotId, label: `Book ${it.title}`, url: googleSearchUrl(`${it.title} ${town} tickets`.replace(/\s+/g, " ").trim()), deadline: isIsoDate(day.date) ? day.date : null });
    }
  }
  for (const p of dining) {
    if (!p.needsBooking) continue;
    const day = days.find((d) => d.index === p.dayIndex);
    const town = baseName(day?.baseId ?? null) ?? "";
    bookingLinks.push({ slotId: diningSlotId, label: `Reserve ${p.name}`, url: googleSearchUrl(`${p.name} ${town} reservation`.replace(/\s+/g, " ").trim()), deadline: day && isIsoDate(day.date) ? day.date : null });
  }

  // The itinerary a traveler reads has the chosen restaurants in it.
  days = mergeDining(days, dining);

  return {
    tripId, title, version, lockedAt, brief,
    route,
    flights,
    stays: orderedStays.map((e) => e.data),
    days,
    dining,
    logistics,
    budget,
    bookingLinks,
    packing: buildPacking({ brief, route, flights: flightData, days, dining, logistics }),
    taxiSheet,
    ics: buildIcs({ tripId, title, version, lockedAt, days }),
  };
};
