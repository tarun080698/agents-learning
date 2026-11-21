/** A short list of major airports for the origin picker's suggestions. Any other 3-letter code can still be typed. */
export interface AirportHint { code: string; city: string; name: string }

const A = (code: string, city: string, name: string): AirportHint => ({ code, city, name });

export const AIRPORT_HINTS: AirportHint[] = [
  A("JFK", "New York", "John F. Kennedy"), A("EWR", "Newark", "Newark Liberty"), A("LGA", "New York", "LaGuardia"),
  A("BOS", "Boston", "Logan"), A("PHL", "Philadelphia", "Philadelphia"), A("IAD", "Washington", "Dulles"), A("DCA", "Washington", "Reagan National"),
  A("ATL", "Atlanta", "Hartsfield-Jackson"), A("MIA", "Miami", "Miami"), A("MCO", "Orlando", "Orlando"),
  A("ORD", "Chicago", "O'Hare"), A("MDW", "Chicago", "Midway"), A("DTW", "Detroit", "Detroit Metro"), A("MSP", "Minneapolis", "Minneapolis-St Paul"),
  A("DFW", "Dallas", "Dallas/Fort Worth"), A("IAH", "Houston", "George Bush"), A("AUS", "Austin", "Austin-Bergstrom"), A("DEN", "Denver", "Denver"),
  A("PHX", "Phoenix", "Sky Harbor"), A("LAS", "Las Vegas", "Harry Reid"), A("LAX", "Los Angeles", "Los Angeles"), A("SFO", "San Francisco", "San Francisco"),
  A("SJC", "San Jose", "San Jose"), A("OAK", "Oakland", "Oakland"), A("SEA", "Seattle", "Seattle-Tacoma"), A("PDX", "Portland", "Portland"), A("SAN", "San Diego", "San Diego"), A("HNL", "Honolulu", "Daniel K. Inouye"),
  A("YYZ", "Toronto", "Pearson"), A("YVR", "Vancouver", "Vancouver"), A("YUL", "Montreal", "Trudeau"),
  A("MEX", "Mexico City", "Benito Juarez"), A("CUN", "Cancun", "Cancun"), A("GRU", "Sao Paulo", "Guarulhos"), A("EZE", "Buenos Aires", "Ezeiza"), A("BOG", "Bogota", "El Dorado"), A("LIM", "Lima", "Jorge Chavez"), A("SCL", "Santiago", "Arturo Merino Benitez"),
  A("LHR", "London", "Heathrow"), A("LGW", "London", "Gatwick"), A("MAN", "Manchester", "Manchester"), A("EDI", "Edinburgh", "Edinburgh"), A("DUB", "Dublin", "Dublin"),
  A("CDG", "Paris", "Charles de Gaulle"), A("AMS", "Amsterdam", "Schiphol"), A("FRA", "Frankfurt", "Frankfurt"), A("MUC", "Munich", "Munich"), A("BER", "Berlin", "Brandenburg"), A("ZRH", "Zurich", "Zurich"),
  A("MAD", "Madrid", "Barajas"), A("BCN", "Barcelona", "El Prat"), A("LIS", "Lisbon", "Humberto Delgado"), A("FCO", "Rome", "Fiumicino"), A("MXP", "Milan", "Malpensa"),
  A("VIE", "Vienna", "Vienna"), A("CPH", "Copenhagen", "Copenhagen"), A("ARN", "Stockholm", "Arlanda"), A("OSL", "Oslo", "Gardermoen"), A("HEL", "Helsinki", "Helsinki"), A("ATH", "Athens", "Athens"), A("IST", "Istanbul", "Istanbul"), A("KEF", "Reykjavik", "Keflavik"),
  A("DXB", "Dubai", "Dubai"), A("AUH", "Abu Dhabi", "Zayed"), A("DOH", "Doha", "Hamad"), A("TLV", "Tel Aviv", "Ben Gurion"), A("CAI", "Cairo", "Cairo"),
  A("JNB", "Johannesburg", "O. R. Tambo"), A("CPT", "Cape Town", "Cape Town"), A("NBO", "Nairobi", "Jomo Kenyatta"), A("LOS", "Lagos", "Murtala Muhammed"), A("ADD", "Addis Ababa", "Bole"),
  A("DEL", "Delhi", "Indira Gandhi"), A("BOM", "Mumbai", "Chhatrapati Shivaji"), A("BLR", "Bengaluru", "Kempegowda"), A("MAA", "Chennai", "Chennai"), A("HYD", "Hyderabad", "Rajiv Gandhi"), A("CCU", "Kolkata", "Netaji Subhas Chandra Bose"),
  A("SIN", "Singapore", "Changi"), A("KUL", "Kuala Lumpur", "Kuala Lumpur"), A("BKK", "Bangkok", "Suvarnabhumi"), A("CGK", "Jakarta", "Soekarno-Hatta"), A("MNL", "Manila", "Ninoy Aquino"),
  A("SGN", "Ho Chi Minh City", "Tan Son Nhat"), A("HAN", "Hanoi", "Noi Bai"), A("DAD", "Da Nang", "Da Nang"),
  A("HKG", "Hong Kong", "Hong Kong"), A("TPE", "Taipei", "Taoyuan"), A("ICN", "Seoul", "Incheon"), A("NRT", "Tokyo", "Narita"), A("HND", "Tokyo", "Haneda"), A("KIX", "Osaka", "Kansai"),
  A("PEK", "Beijing", "Capital"), A("PVG", "Shanghai", "Pudong"), A("SYD", "Sydney", "Kingsford Smith"), A("MEL", "Melbourne", "Tullamarine"), A("AKL", "Auckland", "Auckland"),
];

const BY_CODE = new Map(AIRPORT_HINTS.map((a) => [a.code, a]));
const norm = (s: string): string => s.trim().toLowerCase();

export function airportByCode(code: string | null | undefined): AirportHint | null {
  return code ? (BY_CODE.get(code.trim().toUpperCase()) ?? null) : null;
}

/** Airports worth offering before anything is typed: the same metro area first, then the nearest big hubs. */
export function airportSuggestions(current: { airport?: string | null; city?: string | null } | null, limit = 5): AirportHint[] {
  const here = airportByCode(current?.airport);
  const city = norm(here?.city ?? current?.city ?? "");
  const METRO: Record<string, string[]> = {
    "new york": ["JFK", "EWR", "LGA"], newark: ["EWR", "JFK", "LGA"], london: ["LHR", "LGW"], chicago: ["ORD", "MDW"], washington: ["IAD", "DCA"],
    tokyo: ["HND", "NRT"], "san francisco": ["SFO", "OAK", "SJC"], paris: ["CDG"], "los angeles": ["LAX"],
  };
  const out: AirportHint[] = [];
  const add = (code: string) => { const a = BY_CODE.get(code); if (a && !out.some((x) => x.code === a.code)) out.push(a); };
  for (const code of METRO[city] ?? []) add(code);
  if (here) add(here.code);
  for (const a of AIRPORT_HINTS) if (city && norm(a.city) === city) add(a.code);
  for (const code of ["JFK", "BOS", "ORD", "LAX", "SFO", "LHR", "DEL", "SIN"]) add(code);
  return out.slice(0, limit);
}

/** Typed text -> matching airports: an exact code first, then codes and cities that start with it, then anything containing it. */
export function searchAirports(text: string, limit = 5): AirportHint[] {
  const q = norm(text);
  if (!q) return [];
  const score = (a: AirportHint): number => {
    const code = a.code.toLowerCase(); const city = a.city.toLowerCase(); const name = a.name.toLowerCase();
    if (code === q) return 0;
    if (city === q) return 1;
    if (code.startsWith(q)) return 2;
    if (city.startsWith(q)) return 3;
    if (city.includes(q) || name.includes(q)) return 4;
    return 9;
  };
  return AIRPORT_HINTS.map((a) => ({ a, s: score(a) })).filter((x) => x.s < 9).sort((x, y) => x.s - y.s).slice(0, limit).map((x) => x.a);
}

/**
 * What the traveler typed as an origin, as an explicit brief patch. Both keys are always sent: a partial origin
 * would be merged into the old one and leave "New York" attached to BOS, or JFK attached to "Boston".
 */
export function originPatch(text: string): { airport: string | null; city: string | null; label: string } | null {
  const v = text.trim();
  if (!v) return null;
  if (/^[A-Za-z]{3}$/.test(v)) {
    const code = v.toUpperCase();
    const known = BY_CODE.get(code);
    // A three-letter word that is a known city ("Rio" is not here, but be safe) still reads as a code first.
    return { airport: code, city: known?.city ?? null, label: `From ${code}` };
  }
  const match = AIRPORT_HINTS.find((a) => norm(a.city) === norm(v));
  if (match) return { airport: match.code, city: match.city, label: `From ${match.code}` };
  return { airport: null, city: v, label: `From ${v}` };
}
