import type { Wrapped } from "@trip/social";
import { z } from "zod";

/*
 * Pure pieces of Trip Wrapped: which slides a year gets, the comparisons, and the words for screen readers.
 * Every slide comes from a real number; a slide whose number is zero is left out rather than shown empty.
 */

export type { Wrapped };

const Count = z.number().finite().nonnegative().catch(0);
const WrappedBody = z.object({
  year: z.number().int(),
  trips: Count, nights: Count, km: Count,
  countries: z.array(z.string()).catch([]),
  places: z.array(z.string()).catch([]),
  longest: z.object({ title: z.string(), nights: Count }).nullable().catch(null),
  furthest: z.object({ title: z.string(), km: Count }).nullable().catch(null),
  copies: Count, bookedCopies: Count, stars: Count,
  mostCopied: z.object({ title: z.string(), copies: Count, shareToken: z.string().nullable().catch(null) }).nullable().catch(null),
  firstTrip: z.string().nullable().catch(null),
});

/** The API's answer, checked: a missing or malformed field becomes zero or empty (never a made-up number); no year, no recap. */
export function parseWrapped(raw: unknown): Wrapped | null {
  const parsed = WrappedBody.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export type SlideKey = "intro" | "trips" | "distance" | "places" | "records" | "copies" | "mostCopied" | "outro";

export const EARTH_KM = 40_075;
/** New York to Los Angeles, as the crow flies. */
export const US_KM = 3_940;

/** Nothing to wrap: no trips taken, and nobody copied or starred anything either. */
export const isEmptyYear = (w: Wrapped): boolean => w.trips === 0 && w.copies === 0 && w.bookedCopies === 0 && w.stars === 0;

export function slidesFor(w: Wrapped): SlideKey[] {
  if (isEmptyYear(w)) return [];
  const keys: SlideKey[] = ["intro"];
  if (w.trips > 0) keys.push("trips");
  if (w.km > 0) keys.push("distance");
  if (w.countries.length > 0 || w.places.length > 0) keys.push("places");
  if (w.longest || w.furthest) keys.push("records");
  if (w.copies > 0 || w.bookedCopies > 0 || w.stars > 0) keys.push("copies");
  if (w.mostCopied && w.mostCopied.copies > 0) keys.push("mostCopied");
  keys.push("outro");
  return keys;
}

export const SLIDE_LABEL: Record<SlideKey, string> = {
  intro: "Your year", trips: "Trips and nights", distance: "Distance", places: "Countries and places",
  records: "Longest and furthest", copies: "Copies and stars", mostCopied: "Most copied", outro: "Your year, wrapped",
};

const oneDecimal = (n: number): string => (Math.round(n * 10) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 });

/** "That's 1.4 times around the Earth", or across the US, when the distance is big enough to say so honestly. */
export function kmComparison(km: number): string | null {
  const earth = km / EARTH_KM;
  if (earth >= 1.05) return `That's ${oneDecimal(earth)} times around the Earth.`;
  if (earth >= 0.95) return "That's once around the Earth.";
  if (earth >= 0.5) return `That's ${Math.round(earth * 100)}% of the way around the Earth.`;
  const us = km / US_KM;
  if (us >= 1.5) return `That's ${oneDecimal(us)} times across the US, coast to coast.`;
  if (us >= 0.95) return "That's about the width of the US, coast to coast.";
  return null;
}

export const daysInYear = (year: number): number => (new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1 ? 366 : 365);

export const num = (n: number): string => Math.round(n).toLocaleString("en-US");
export const count = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;

/** "Lisbon, Porto and Kyoto" (and "and 4 more" past `max`). */
export function listOf(items: readonly string[], max = 6): string {
  if (items.length === 0) return "";
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  if (rest > 0) return `${shown.join(", ")} and ${rest} more`;
  return shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/**
 * The year /wrapped opens on. An asked year (`?year=`) always wins when it is a real one. Otherwise this year,
 * unless this year has no trips yet and an earlier one does: in January, last year is the story worth telling.
 */
export function defaultYear(asked: number | null, now: number, years: readonly number[]): number {
  if (asked != null && Number.isInteger(asked) && asked >= 2020 && asked <= now) return asked;
  if (years.includes(now)) return now;
  return years.filter((y) => y < now).sort((a, b) => b - a)[0] ?? now;
}

/** Years (newest first, none after `now`) in which the traveler took, or is taking, a trip. */
export function yearsWithTrips(trips: readonly { status: string; dates: { start: string | null } }[], now: number): number[] {
  const taken = new Set(["completed", "traveling", "booked"]);
  const years = new Set<number>();
  for (const t of trips) {
    const y = Number(t.dates.start?.slice(0, 4));
    if (taken.has(t.status) && Number.isInteger(y) && y >= 2020 && y <= now) years.add(y);
  }
  return [...years].sort((a, b) => b - a);
}

/** The slide in words: its canvas's alt text, and what is announced when it comes up. */
export function slideAlt(key: SlideKey, w: Wrapped): string {
  switch (key) {
    case "intro":
      return `Trip Wrapped ${w.year}: your year in trips.`;
    case "trips":
      return `${count(w.trips, "trip")} and ${count(w.nights, "night")} away in ${w.year}, out of ${daysInYear(w.year)}.${w.firstTrip ? ` It started with ${w.firstTrip}.` : ""}`;
    case "distance": {
      const c = kmComparison(w.km);
      return `You traveled ${num(w.km)} kilometers.${c ? ` ${c}` : ""}`;
    }
    case "places":
      return [
        w.countries.length > 0 ? `${count(w.countries.length, "country", "countries")}: ${listOf(w.countries, 12)}.` : null,
        w.places.length > 0 ? `${count(w.places.length, "place")}: ${listOf(w.places, 12)}.` : null,
      ].filter(Boolean).join(" ");
    case "records": {
      const same = w.longest && w.furthest && w.longest.title === w.furthest.title;
      if (same) return `Your longest and furthest trip: ${w.longest!.title}, ${count(w.longest!.nights, "night")} and ${num(w.furthest!.km)} kilometers.`;
      return [
        w.longest ? `Longest trip: ${w.longest.title}, ${count(w.longest.nights, "night")}.` : null,
        w.furthest ? `Furthest trip: ${w.furthest.title}, ${num(w.furthest.km)} kilometers.` : null,
      ].filter(Boolean).join(" ");
    }
    case "copies":
      return [
        w.copies > 0 ? `Travelers copied your trips ${count(w.copies, "time")}.` : null,
        w.bookedCopies > 0 ? `${count(w.bookedCopies, "copy", "copies")} went on to be booked.` : null,
        w.stars > 0 ? `You earned ${count(w.stars, "star")}.` : null,
      ].filter(Boolean).join(" ");
    case "mostCopied":
      return w.mostCopied ? `Your most copied trip: ${w.mostCopied.title}, copied ${count(w.mostCopied.copies, "time")}.` : "";
    case "outro":
      return `${w.year}, wrapped: ${[
        w.trips > 0 ? count(w.trips, "trip") : null,
        w.nights > 0 ? count(w.nights, "night") : null,
        w.km > 0 ? `${num(w.km)} km` : null,
        w.countries.length > 0 ? count(w.countries.length, "country", "countries") : null,
        w.copies > 0 ? count(w.copies, "copy", "copies") : null,
        w.stars > 0 ? count(w.stars, "star") : null,
      ].filter(Boolean).join(", ")}. See you in ${w.year + 1}.`;
  }
}

/** The numbers on the outro (summary) card: only the ones that are not zero, at most six. */
export function outroStats(w: Wrapped): { value: string; label: string }[] {
  const all: ({ value: string; label: string } | null)[] = [
    w.trips > 0 ? { value: num(w.trips), label: w.trips === 1 ? "Trip" : "Trips" } : null,
    w.nights > 0 ? { value: num(w.nights), label: w.nights === 1 ? "Night away" : "Nights away" } : null,
    w.km > 0 ? { value: num(w.km), label: "Km traveled" } : null,
    w.countries.length > 0 ? { value: num(w.countries.length), label: w.countries.length === 1 ? "Country" : "Countries" } : null,
    w.places.length > 0 ? { value: num(w.places.length), label: w.places.length === 1 ? "Place" : "Places" } : null,
    w.copies > 0 ? { value: num(w.copies), label: w.copies === 1 ? "Copy of your trips" : "Copies of your trips" } : null,
    w.stars > 0 ? { value: num(w.stars), label: w.stars === 1 ? "Star" : "Stars" } : null,
  ];
  return all.filter((x): x is { value: string; label: string } => x != null).slice(0, 6);
}
