import type { Brief, FlightData, MapFeature, TripView } from "@trip/protocol";
import { airportByCode } from "./airports";
import { hours } from "./format";

/**
 * Getting there is not always a flight. A leg without a `mode` is a flight (every trip planned before modes
 * existed); everything here reads the optional fields defensively so those trips render exactly as before.
 */
export type Leg = FlightData["outbound"];
export type TravelMode = NonNullable<Leg["mode"]>;

export const modeOf = (leg: Pick<Leg, "mode"> | null | undefined): TravelMode => leg?.mode ?? "flight";
/** The way the journey out is made: what the option is called and drawn as. */
export const journeyMode = (d: FlightData): TravelMode => modeOf(d.outbound);
export const isGroundLeg = (leg: Pick<Leg, "mode"> | null | undefined): boolean => modeOf(leg) !== "flight";

export const MODE_LABEL: Record<TravelMode, string> = { flight: "Flight", train: "Train", coach: "Coach", drive: "Drive", ferry: "Ferry" };
/** What the thing to book is called, the way the Booking list says it. */
export const MODE_BOOKING: Record<TravelMode, string> = { flight: "Flights", train: "Train tickets", coach: "Coach tickets", ferry: "Ferry tickets", drive: "The drive" };
/** "by train", for sentences. */
export const MODE_BY: Record<TravelMode, string> = { flight: "by air", train: "by train", coach: "by coach", drive: "by car", ferry: "by ferry" };

/** The city a place code stands for ("BOS" -> "Boston"); the code itself when it is not one we know. */
export function cityOf(code: string | null | undefined): string {
  const c = (code ?? "").trim();
  return airportByCode(c)?.city ?? c;
}

/** Where a leg leaves from and arrives, as a traveler would say it: the station when one is named, the city otherwise, the airport code for a flight. */
export function legEnds(leg: Leg): { from: string; to: string } {
  if (!isGroundLeg(leg)) return { from: leg.from, to: leg.to };
  const drive = modeOf(leg) === "drive";
  return {
    from: (!drive && leg.fromStation?.trim()) || cityOf(leg.from),
    to: (!drive && leg.toStation?.trim()) || cityOf(leg.to),
  };
}

/** Who runs it: the airline for a flight, the operator for a train, coach or ferry; nobody for a drive. */
export function operatorOf(leg: Leg): string | null {
  const mode = modeOf(leg);
  if (mode === "drive") return null;
  const who = mode === "flight" ? leg.airline : leg.operator ?? leg.airline;
  return who && who.trim() ? who.trim() : null;
}

/** "4h 30m door to door", or null when the option does not say. */
export function doorToDoor(d: Pick<FlightData, "doorToDoorHours">): string | null {
  const h = d.doorToDoorHours;
  return h != null && Number.isFinite(h) && h > 0 ? `${hours(h)} door to door` : null;
}

export const partySize = (brief: Pick<Brief, "travelers">): number => Math.max(1, brief.travelers.adults + brief.travelers.children);

/** How a drive is priced: once, for everyone in the car. */
export function carUnit(people: number): string {
  return people <= 1 ? "for the car" : `one car for ${people}`;
}

/** What the price of an option is for, in the words beside the amount. */
export function priceUnit(d: FlightData, people: number): string {
  if (journeyMode(d) === "drive") return carUnit(people);
  if (d.price.basis === "per_person") return "per person";
  return people > 1 && journeyMode(d) !== "flight" ? `total for ${people}` : "total";
}

/* ------------------------------------------------------------------ the view: which way this trip is travelling */

/** The option that says how this trip gets there: the decided one, else the pick on the newest card for the slot. */
export function journeyOption(view: Pick<TripView, "slots" | "options" | "feed">): FlightData | null {
  const slot = view.slots.find((s) => s.slotId === "flights");
  const decided = slot?.decision?.optionId ? view.options[slot.decision.optionId] : null;
  if (decided?.data.kind === "flights") return decided.data;
  for (let i = view.feed.length - 1; i >= 0; i--) {
    const p = view.feed[i]?.payload;
    if (p?.type !== "options" || p.slotId !== "flights") continue;
    const o = view.options[p.chosenId ?? p.pickId];
    if (o?.data.kind === "flights") return o.data;
  }
  return null;
}

/** True once the slot is "Getting there" (a train, a coach, the car or a ferry is in play), whatever is picked. */
export function groundInPlay(view: Pick<TripView, "slots" | "options" | "feed">): boolean {
  const slot = view.slots.find((s) => s.slotId === "flights");
  if (slot && /getting there/i.test(slot.label)) return true;
  const o = journeyOption(view);
  return !!o && (isGroundLeg(o.outbound) || isGroundLeg(o.inbound));
}

export interface MapJourney { mode: Exclude<TravelMode, "flight">; /** Where the journey arrives, for the pin that marks it. */ arrives: string }

/** How the map should draw the way in: null for a flight (the arc), otherwise the mode and where it arrives. */
export function mapJourney(view: Pick<TripView, "slots" | "options" | "feed">): MapJourney | null {
  const o = journeyOption(view);
  if (!o) return null;
  const mode = journeyMode(o);
  return mode === "flight" ? null : { mode, arrives: legEnds(o.outbound).to };
}

const R_KM = 6371;
function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (x: number): number => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Roughly how far the drive is, from the journey line on the map: the straight-line distance times the same road
 * factor the engine plans drives with (1.3), rounded so it reads as the estimate it is. Null when the map has no line.
 */
export function roadKm(features: MapFeature[]): number | null {
  const path = features.find((f) => f.kind === "path" && f.role === "flight");
  if (!path || path.kind !== "path" || path.points.length < 2) return null;
  const a = path.points[0];
  const b = path.points[path.points.length - 1];
  if (!a || !b) return null;
  const km = haversineKm(a, b) * 1.3;
  if (!(km > 5)) return null;
  return km >= 100 ? Math.round(km / 10) * 10 : Math.round(km / 5) * 5;
}
