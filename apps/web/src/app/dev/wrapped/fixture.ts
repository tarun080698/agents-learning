import type { Wrapped } from "@trip/social";

/** A full year: five trips, three countries, copies and stars. Every number is consistent with the others. */
export const RICH_WRAPPED: Wrapped = {
  year: 2026,
  trips: 5,
  nights: 37,
  km: 49_240,
  countries: ["Portugal", "Japan", "Mexico", "Iceland"],
  places: ["Lisbon", "Porto", "Kyoto", "Tokyo", "Oaxaca City", "Mexico City", "Reykjavík", "Vík", "Hudson"],
  longest: { title: "Lisbon, Porto and the Douro", nights: 12 },
  furthest: { title: "Kyoto in maple season", km: 21_740 },
  copies: 27,
  bookedCopies: 6,
  stars: 48,
  mostCopied: { title: "Lisbon, Porto and the Douro", copies: 19, shareToken: "pt-lisbon-porto" },
  firstTrip: "A long weekend in Hudson",
};

/** A first year: one short trip, nobody has copied it yet. The social slides must not appear. */
export const SMALL_WRAPPED: Wrapped = {
  year: 2025,
  trips: 1,
  nights: 3,
  km: 3_210,
  countries: ["Canada"],
  places: ["Montréal"],
  longest: { title: "Montréal for the jazz festival", nights: 3 },
  furthest: { title: "Montréal for the jazz festival", km: 3_210 },
  copies: 0,
  bookedCopies: 0,
  stars: 0,
  mostCopied: null,
  firstTrip: "Montréal for the jazz festival",
};

/** Everything at once, to find what overflows: many countries and places, laps past five, more copies than the grid holds, long titles. */
export const BIG_WRAPPED: Wrapped = {
  year: 2026,
  trips: 14,
  nights: 118,
  km: 262_400,
  countries: ["Portugal", "Spain", "Morocco", "Japan", "South Korea", "Vietnam", "Argentina", "Chile", "New Zealand"],
  places: [
    "Lisbon", "Porto", "Seville", "Granada", "Marrakech", "Fes", "Tokyo", "Kyoto", "Osaka", "Seoul", "Busan", "Hanoi", "Hoi An",
    "Buenos Aires", "Mendoza", "Santiago", "Valparaíso", "Queenstown", "Wānaka", "Christchurch", "Kaikōura", "Hội An Ancient Town", "Puerto Natales",
  ],
  longest: { title: "Three weeks down the length of Chile, from the Atacama to Torres del Paine", nights: 21 },
  furthest: { title: "New Zealand's South Island in a camper van", km: 31_900 },
  copies: 143,
  bookedCopies: 31,
  stars: 0,
  mostCopied: { title: "Three weeks down the length of Chile, from the Atacama to Torres del Paine", copies: 64, shareToken: "cl-atacama-paine" },
  firstTrip: "New Year's in Lisbon with the whole family, grandparents included",
};

/** A road trip: one long drive, so the distance compares to crossing the US rather than circling the Earth. */
export const ROAD_WRAPPED: Wrapped = {
  year: 2026,
  trips: 1,
  nights: 16,
  km: 9_150,
  countries: ["United States"],
  places: ["Chicago", "St. Louis", "Tulsa", "Amarillo", "Santa Fe", "Flagstaff", "Los Angeles"],
  longest: { title: "Route 66, start to finish", nights: 16 },
  furthest: { title: "Route 66, start to finish", km: 9_150 },
  copies: 0,
  bookedCopies: 0,
  stars: 3,
  mostCopied: null,
  firstTrip: "Route 66, start to finish",
};

export const EMPTY_WRAPPED: Wrapped = {
  year: 2026, trips: 0, nights: 0, km: 0, countries: [], places: [], longest: null, furthest: null,
  copies: 0, bookedCopies: 0, stars: 0, mostCopied: null, firstTrip: null,
};

export const WRAPPED_FIXTURES = { rich: RICH_WRAPPED, small: SMALL_WRAPPED, big: BIG_WRAPPED, road: ROAD_WRAPPED, empty: EMPTY_WRAPPED } as const;
export type WrappedFixture = keyof typeof WRAPPED_FIXTURES;
