import { normalize } from "./text";

/** Tiny offline gazetteer so mock mode can produce valid, located output for destinations without a pack. */
export interface GazetteerPlace { id: string; name: string; lat: number; lng: number }
export interface GazetteerEntry { name: string; country: string; match: string[]; airport: string; bases: GazetteerPlace[] }

const g = (name: string, country: string, match: string[], airport: string, bases: [string, number, number][]): GazetteerEntry => ({
  name, country, match: [name, ...match].map(normalize), airport,
  bases: bases.map(([n, lat, lng]) => ({ id: normalize(n).replace(/ /g, "-"), name: n, lat, lng })),
});

export const GAZETTEER: GazetteerEntry[] = [
  g("Japan", "Japan", ["tokyo", "kyoto", "osaka"], "HND", [["Tokyo", 35.6762, 139.6503], ["Kyoto", 35.0116, 135.7681]]),
  g("Thailand", "Thailand", ["bangkok", "chiang mai", "phuket"], "BKK", [["Bangkok", 13.7563, 100.5018], ["Chiang Mai", 18.7883, 98.9853]]),
  g("Italy", "Italy", ["rome", "florence", "venice", "tuscany"], "FCO", [["Rome", 41.9028, 12.4964], ["Florence", 43.7696, 11.2558]]),
  g("France", "France", ["paris", "lyon", "provence"], "CDG", [["Paris", 48.8566, 2.3522], ["Lyon", 45.764, 4.8357]]),
  g("Portugal", "Portugal", ["lisbon", "porto", "algarve"], "LIS", [["Lisbon", 38.7223, -9.1393], ["Porto", 41.1579, -8.6291]]),
  g("Spain", "Spain", ["barcelona", "madrid", "seville", "andalusia"], "BCN", [["Barcelona", 41.3874, 2.1686], ["Madrid", 40.4168, -3.7038]]),
  g("Greece", "Greece", ["athens", "santorini", "crete"], "ATH", [["Athens", 37.9838, 23.7275], ["Santorini", 36.3932, 25.4615]]),
  g("Mexico", "Mexico", ["mexico city", "cdmx", "oaxaca", "yucatan"], "MEX", [["Mexico City", 19.4326, -99.1332], ["Oaxaca", 17.0732, -96.7266]]),
  g("Peru", "Peru", ["lima", "cusco", "machu picchu"], "LIM", [["Lima", -12.0464, -77.0428], ["Cusco", -13.5319, -71.9675]]),
  g("Morocco", "Morocco", ["marrakech", "marrakesh", "fes", "fez"], "RAK", [["Marrakech", 31.6295, -7.9811], ["Fes", 34.0181, -5.0078]]),
  g("Bali", "Indonesia", ["indonesia", "ubud", "seminyak"], "DPS", [["Ubud", -8.5069, 115.2625], ["Seminyak", -8.6913, 115.1683]]),
  g("Iceland", "Iceland", ["reykjavik"], "KEF", [["Reykjavik", 64.1466, -21.9426], ["Vik", 63.4186, -19.006]]),
  g("Turkey", "Turkey", ["turkiye", "istanbul", "cappadocia"], "IST", [["Istanbul", 41.0082, 28.9784], ["Cappadocia", 38.6431, 34.8289]]),
  g("South Korea", "South Korea", ["korea", "seoul", "busan"], "ICN", [["Seoul", 37.5665, 126.978], ["Busan", 35.1796, 129.0756]]),
  g("India", "India", ["delhi", "jaipur", "rajasthan", "agra"], "DEL", [["Delhi", 28.6139, 77.209], ["Jaipur", 26.9124, 75.7873]]),
  g("Sri Lanka", "Sri Lanka", ["colombo", "kandy", "galle"], "CMB", [["Kandy", 7.2906, 80.6337], ["Galle", 6.0535, 80.221]]),
  g("Costa Rica", "Costa Rica", ["san jose", "la fortuna", "arenal"], "SJO", [["La Fortuna", 10.4678, -84.6427], ["Manuel Antonio", 9.3923, -84.137]]),
  g("Egypt", "Egypt", ["cairo", "luxor"], "CAI", [["Cairo", 30.0444, 31.2357], ["Luxor", 25.6872, 32.6396]]),
  g("London", "United Kingdom", ["england", "uk", "united kingdom", "britain"], "LHR", [["London", 51.5072, -0.1276], ["Bath", 51.3811, -2.359]]),
  g("New York", "United States", ["nyc", "new york city"], "JFK", [["New York", 40.7128, -74.006]]),
  g("Singapore", "Singapore", [], "SIN", [["Singapore", 1.3521, 103.8198]]),
  g("Dubai", "United Arab Emirates", ["uae"], "DXB", [["Dubai", 25.2048, 55.2708]]),
  g("Cambodia", "Cambodia", ["siem reap", "angkor", "phnom penh"], "SAI", [["Siem Reap", 13.3633, 103.8564], ["Phnom Penh", 11.5564, 104.9282]]),
  g("Australia", "Australia", ["sydney", "melbourne"], "SYD", [["Sydney", -33.8688, 151.2093], ["Melbourne", -37.8136, 144.9631]]),
];

export function findGazetteer(query: string): GazetteerEntry | null {
  const q = ` ${normalize(query)} `;
  return GAZETTEER.find((e) => e.match.some((m) => q.includes(` ${m} `))) ?? null;
}

/** City -> home airport, for "from New York" style prompts. */
const CITY_AIRPORTS: Record<string, string> = {
  "new york": "JFK", nyc: "JFK", "new york city": "JFK", newark: "EWR", boston: "BOS", chicago: "ORD", "san francisco": "SFO", "los angeles": "LAX",
  seattle: "SEA", washington: "IAD", dc: "IAD", atlanta: "ATL", dallas: "DFW", houston: "IAH", miami: "MIA", denver: "DEN", austin: "AUS",
  toronto: "YYZ", vancouver: "YVR", montreal: "YUL", london: "LHR", paris: "CDG", berlin: "BER", amsterdam: "AMS", frankfurt: "FRA", madrid: "MAD",
  dublin: "DUB", zurich: "ZRH", dubai: "DXB", delhi: "DEL", "new delhi": "DEL", mumbai: "BOM", bangalore: "BLR", bengaluru: "BLR", hyderabad: "HYD",
  singapore: "SIN", "hong kong": "HKG", tokyo: "HND", seoul: "ICN", sydney: "SYD", melbourne: "MEL", auckland: "AKL",
};
export function airportForCity(city: string): string | null {
  return CITY_AIRPORTS[normalize(city)] ?? null;
}
export function cityForAirport(iata: string): string | null {
  const hit = Object.entries(CITY_AIRPORTS).find(([, code]) => code === iata.toUpperCase());
  if (!hit) return null;
  return hit[0].replace(/\b\w/g, (c) => c.toUpperCase());
}
