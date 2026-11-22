import { AIRPORTS, MODE_WORD, findStation, modeOf, noCar, travelWish, type TravelMode, type TravelWish } from "@trip/knowledge";
import type { FlightData, RouteData, Way, WayEnd } from "@trip/protocol";
import { haversineKm, travelMinutes } from "./algos/geo";
import { transferMinutes } from "./algos/solver";
import { flightCheckContext, modesFor, wishViolation, type FlightCheckContext } from "./flights";
import { isDecided, isExternal } from "./ops";
import { asFlights, chosenOption, likelyOption, staySlotId, wishTexts, workingRoute } from "./slots";
import type { TripState } from "./state";

/**
 * The way in and out of a trip, worked out once and read by everything: the arrival and departure on the day plan,
 * the route notes, the checklist, the getting-around advice, the booking label, the budget line and the review.
 * No part of the plan decides for itself whether this is a flight or which station it uses.
 */

interface Point { lat: number; lng: number }
const located = (p: Point | null | undefined): p is Point => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(p.lat === 0 && p.lng === 0);

/** What the traveler said about how they travel: the request, the brief's "avoid" list and any refine that spoke of it. */
export const tripWish = (s: TripState): TravelWish => travelWish(s.trip.brief, wishTexts(s));
export const tripFlightContext = (s: TripState, route: RouteData): FlightCheckContext => flightCheckContext(s.trip.brief, route, wishTexts(s));
/** The ways that may be researched and offered for this trip, most sensible first, the traveler's wish applied. */
export const tripModes = (s: TripState, route: RouteData): TravelMode[] => modesFor(tripFlightContext(s, route));

/** Minutes a station-to-stay ride is given when the station could not be located: said to be unconfirmed wherever it shows. */
export const UNLOCATED_TRANSFER_MIN = 30;
const words = (t: string): string => ` ${t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

/**
 * Where a named station, coach stop or pier is: the coordinates the scout returned, else the table of major
 * terminals, else a place of the same name among what was researched for the trip. Null when none of those know it.
 */
export function locateTerminal(name: string | null | undefined, given: Point | null | undefined, near: Point | null, pool: { name: string; lat: number; lng: number }[] = []): Point | null {
  if (located(given) && (!near || haversineKm(given, near) <= 200)) return { lat: given.lat, lng: given.lng };
  const known = findStation(name, near);
  if (known) return { lat: known.lat, lng: known.lng };
  const q = words(name ?? "");
  if (q.trim().length >= 5) {
    const twin = pool.find((p) => located(p) && words(p.name).trim().length >= 5 && (q.includes(words(p.name)) || words(p.name).includes(q)));
    if (twin) return { lat: twin.lat, lng: twin.lng };
  }
  return null;
}

/** Door-to-door minutes between a located terminal and a stay: the road time plus finding a car and the door. */
export const terminalTransferMin = (terminal: Point, stay: Point): number => Math.max(10, Math.ceil((travelMinutes(terminal, stay) + 10) / 5) * 5);

function end(s: TripState, route: RouteData, flights: FlightData | null, which: "in" | "out"): WayEnd {
  const base = which === "in" ? route.bases[0] : route.bases[route.bases.length - 1];
  const leg = flights ? (which === "in" ? flights.outbound : flights.inbound) : null;
  const stayOpt = base ? likelyOption(s, staySlotId(base.id)) : null;
  const stay: Point | null = stayOpt && stayOpt.data.kind === "stay" && located(stayOpt.data) ? stayOpt.data : base && located(base) ? base : null;
  const mode: TravelMode = leg ? modeOf(leg) : "flight";
  const timeLocal = leg ? (which === "in" ? leg.arriveLocal : leg.departLocal) ?? null : null;
  if (mode === "flight") {
    const code = ((leg ? (which === "in" ? leg.to : leg.from) : which === "in" ? route.entryAirport : route.exitAirport) ?? "").trim().toUpperCase();
    const ap = AIRPORTS[code] ?? null;
    const measured = base ? s.meta.transfers[`${which}:${code}:${base.id}`] ?? null : null;
    return { mode, code: code || null, name: code, lat: ap?.lat ?? null, lng: ap?.lng ?? null, timeLocal, transferMin: stay ? transferMinutes(measured, code, stay) : null, transferConfirmed: !!ap || typeof measured === "number" };
  }
  if (mode === "drive") return { mode, code: null, name: base?.name ?? "", lat: stay?.lat ?? null, lng: stay?.lng ?? null, timeLocal, transferMin: 0, transferConfirmed: true };
  const named = ((which === "in" ? leg?.toStation : leg?.fromStation) ?? "").trim();
  const name = named || `${base?.name ?? ""} ${mode === "train" ? "station" : mode === "coach" ? "coach station" : "ferry terminal"}`.trim();
  const pool = [...(s.meta.activities?.items ?? [])];
  const at = locateTerminal(named, which === "in" ? leg?.toPoint : leg?.fromPoint, base && located(base) ? base : null, pool);
  return { mode, code: null, name, lat: at?.lat ?? null, lng: at?.lng ?? null, timeLocal, transferMin: at && stay ? terminalTransferMin(at, stay) : UNLOCATED_TRANSFER_MIN, transferConfirmed: !!at && !!stay };
}

/** The way in and out as it stands: the chosen one, else the likely one, else none (waived, booked elsewhere, not researched yet). */
export function wayOf(s: TripState): Way | null {
  const R = workingRoute(s);
  if (!R) return null;
  const slot = s.slot("flights");
  const wish = tripWish(s);
  const chosen = chosenOption(s, "flights");
  const open = slot && slot.status !== "waived" && slot.status !== "failed" && !isExternal(slot);
  const opt = chosen ?? (open ? likelyOption(s, "flights") : null);
  const flights = asFlights(opt);
  const source: Way["source"] = flights ? (chosen && isDecided(slot) ? "chosen" : "likely") : "none";
  const a = end(s, R.data, flights, "in");
  const b = end(s, R.data, flights, "out");
  // With nothing chosen, the plan may not assume a flight for someone who will not fly: the expected ground way stands in.
  if (!flights) {
    const expected = tripModes(s, R.data)[0] ?? "flight";
    if (expected !== "flight") {
      for (const [e, base] of [[a, R.data.bases[0]], [b, R.data.bases[R.data.bases.length - 1]]] as const) {
        e.mode = expected; e.code = null; e.name = base?.name ?? ""; e.lat = null; e.lng = null; e.transferMin = null; e.transferConfirmed = false;
      }
    }
  }
  const people = Math.max(1, s.trip.brief.travelers.adults + s.trip.brief.travelers.children);
  const fare = flights ? Math.round((flights.price.basis === "per_person" ? flights.price.amount * people : flights.price.amount) * 100) / 100 : null;
  const who = flights ? (flights.outbound.operator ?? flights.outbound.airline ?? "").trim() : "";
  const word = a.mode === "flight" ? "Flights" : `${MODE_WORD[a.mode][0]?.toUpperCase()}${MODE_WORD[a.mode].slice(1)}`;
  return { decided: source === "chosen", source, noFly: wish.noFly, wanted: wish.wanted, in: a, out: b, label: who ? `${word} · ${who}` : word, fare };
}

/** True when the way that was chosen breaks what the traveler said about how they travel. */
export function wayBreaksWish(s: TripState): string | null {
  const R = workingRoute(s);
  const picked = asFlights(chosenOption(s, "flights"));
  return R && picked ? wishViolation(picked, tripFlightContext(s, R.data)) : null;
}

/** The facts a checklist is held to: the modes used, the terminals named, and (on a trip with no flight) the airports that must not appear. */
export function wayFacts(s: TripState, way: Way): { modes: TravelMode[]; terminals: string[]; airports: string[] } {
  const R = workingRoute(s);
  const codes = R ? [R.data.entryAirport, R.data.exitAirport] : [];
  const names = codes.flatMap((c) => { const ap = AIRPORTS[c.trim().toUpperCase()]; return ap ? [c.trim().toUpperCase()] : []; });
  return { modes: [...new Set([way.in.mode, way.out.mode])], terminals: [way.in.name, way.out.name].filter(Boolean), airports: way.in.mode === "flight" || way.out.mode === "flight" ? [] : names };
}

export { noCar };
