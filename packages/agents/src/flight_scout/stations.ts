import { STATIONS, distanceKm, findStation, modeOf, type Station, type TravelMode } from "@trip/knowledge";
import type { FlightData } from "@trip/protocol";

type Leg = FlightData["outbound"];
type Pt = { lat: number; lng: number };

/** True when both directions of an itinerary travel by a way that may be offered. With no list everything may. */
export function modesAllowed(modes: readonly TravelMode[] | null | undefined, outbound: Leg, inbound: Leg): boolean {
  if (!modes || modes.length === 0) return true;
  return modes.includes(modeOf(outbound)) && modes.includes(modeOf(inbound));
}

/** Throws out every itinerary that uses a way that may not be offered. "No flight" means no flight, whatever else is left. */
export function onlyAllowed<C extends { data: Pick<FlightData, "outbound" | "inbound"> }>(candidates: C[], modes: readonly TravelMode[] | null | undefined): C[] {
  return candidates.filter((c) => modesAllowed(modes, c.data.outbound, c.data.inbound));
}

/** Where a named station, terminal or pier is, when it is one the table knows near that end of the journey. */
export function stationPoint(name: string | null | undefined, near: Pt | null): Pt | null {
  const st = findStation(name, near);
  return st ? { lat: st.lat, lng: st.lng } : null;
}

/**
 * A ground leg with the position of the stations it names, so the ride to the stay is timed from the real place
 * (Thivim is 19 km from Candolim, Madgaon 45). A station the table does not know is left null for a lookup.
 */
export function withPoints(leg: Leg, nearFrom: Pt | null, nearTo: Pt | null): Leg {
  const mode = modeOf(leg);
  if (mode === "flight" || mode === "drive") return leg;
  return { ...leg, fromPoint: leg.fromPoint ?? stationPoint(leg.fromStation, nearFrom), toPoint: leg.toPoint ?? stationPoint(leg.toStation, nearTo) };
}

/** Station names of a set of itineraries that still have no position, each with the end of the journey it is near. */
export function unlocated(candidates: { data: Pick<FlightData, "outbound" | "inbound"> }[], home: Pt | null, there: Pt | null, back: Pt | null): { name: string; near: Pt }[] {
  const out = new Map<string, { name: string; near: Pt }>();
  const add = (name: string | null | undefined, point: Pt | null | undefined, near: Pt | null) => {
    if (name && !point && near && !out.has(name)) out.set(name, { name, near });
  };
  for (const c of candidates) {
    for (const [leg, a, b] of [[c.data.outbound, home, there], [c.data.inbound, back, home]] as const) {
      if (modeOf(leg) === "flight" || modeOf(leg) === "drive") continue;
      add(leg.fromStation, leg.fromPoint, a);
      add(leg.toStation, leg.toPoint, b);
    }
  }
  return [...out.values()];
}

/** Fills positions found by a lookup into the legs that name those stations. */
export function applyPoints<C extends { data: FlightData }>(candidates: C[], found: Map<string, Pt>): C[] {
  const fill = (leg: Leg): Leg => ({ ...leg, fromPoint: leg.fromPoint ?? (leg.fromStation ? found.get(leg.fromStation) ?? null : null), toPoint: leg.toPoint ?? (leg.toStation ? found.get(leg.toStation) ?? null : null) });
  return candidates.map((c) => (modeOf(c.data.outbound) === "flight" && modeOf(c.data.inbound) === "flight" ? c : { ...c, data: { ...c.data, outbound: modeOf(c.data.outbound) === "flight" || modeOf(c.data.outbound) === "drive" ? c.data.outbound : fill(c.data.outbound), inbound: modeOf(c.data.inbound) === "flight" || modeOf(c.data.inbound) === "drive" ? c.data.inbound : fill(c.data.inbound) } }));
}

/**
 * The terminal a train or coach would use at a place: the main one in the table within reach (the table lists a
 * city's principal station first), else the nearest. Null when none is known there.
 */
export function mainStation(point: Pt | null, mode: TravelMode): Station | null {
  if (!point || (mode !== "train" && mode !== "coach")) return null;
  const isBus = (s: Station) => /\b(bus|coach)\b/i.test(s.name) || s.name === "Port Authority Bus Terminal";
  const within = (km: number, bus: boolean) => STATIONS.filter((s) => isBus(s) === bus && distanceKm(point, s) <= km);
  const rail = within(30, false)[0] ?? within(60, false).sort((a, b) => distanceKm(point, a) - distanceKm(point, b))[0] ?? null;
  if (mode === "train") return rail;
  return within(30, true)[0] ?? rail;
}

/** "Boarding point varies by operator": not a place a traveler can go to, and nothing can be timed from it. */
export const vagueStation = (name: string | null | undefined): boolean => /\b(varies|various|vary|to be (confirmed|announced)|tbc|tba|any stop|multiple (points|stops))\b/i.test(name ?? "");
