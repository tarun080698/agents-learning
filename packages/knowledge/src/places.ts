import { AIRPORTS, distanceKm, metroAirports, nearestAirport, sameMetro, type Point } from "./airports";

/**
 * Deterministic place-name handling shared by intake (real and mock) and the engine: clean a destination to a
 * place name, resolve an origin to a consistent city + airport, and locate a city on the map.
 */

/** Lowercase, strip diacritics and punctuation, collapse whitespace. */
export function normalizePlace(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Names travelers use for an airport itself. */
const AIRPORT_NICKNAMES: Record<string, string> = {
  kennedy: "JFK", "john f kennedy": "JFK", "la guardia": "LGA", laguardia: "LGA", "newark liberty": "EWR",
  logan: "BOS", "boston logan": "BOS", "o hare": "ORD", ohare: "ORD", "chicago o hare": "ORD", midway: "MDW", "chicago midway": "MDW",
  dulles: "IAD", "reagan national": "DCA", "reagan": "DCA", "hartsfield": "ATL", "sea tac": "SEA", seatac: "SEA", "love field": "DAL", "hobby": "HOU",
  "sky harbor": "PHX", "pearson": "YYZ", "toronto pearson": "YYZ",
  heathrow: "LHR", "london heathrow": "LHR", gatwick: "LGW", "london gatwick": "LGW", stansted: "STN", luton: "LTN", "london city": "LCY",
  "charles de gaulle": "CDG", roissy: "CDG", orly: "ORY", schiphol: "AMS", fiumicino: "FCO", malpensa: "MXP", linate: "LIN", barajas: "MAD", "el prat": "BCN",
  "sabiha gokcen": "SAW", changi: "SIN", suvarnabhumi: "BKK", "don mueang": "DMK", "noi bai": "HAN", "tan son nhat": "SGN",
  narita: "NRT", haneda: "HND", kansai: "KIX", itami: "ITM", incheon: "ICN", gimpo: "GMP", pudong: "PVG", hongqiao: "SHA", daxing: "PKX",
  "kingsford smith": "SYD", tullamarine: "MEL", "o r tambo": "JNB", "or tambo": "JNB", "indira gandhi": "DEL", "chhatrapati shivaji": "BOM", "kempegowda": "BLR",
  ezeiza: "EZE", guarulhos: "GRU", galeao: "GIG", "benito juarez": "MEX", "el dorado": "BOG", "ben gurion": "TLV",
};

/** Other names for a city in the airports table (value = the table's city name). */
const CITY_ALIASES: Record<string, string> = {
  nyc: "New York", "new york city": "New York", manhattan: "New York", brooklyn: "New York", "big apple": "New York",
  dc: "Washington", "washington dc": "Washington", "washington d c": "Washington", la: "Los Angeles", sf: "San Francisco", "san fran": "San Francisco",
  vegas: "Las Vegas", philly: "Philadelphia", nola: "New Orleans", "st louis": "St. Louis", "saint louis": "St. Louis", "fort worth": "Dallas",
  "minneapolis st paul": "Minneapolis", "twin cities": "Minneapolis", "raleigh durham": "Raleigh", "oahu": "Honolulu", waikiki: "Honolulu",
  "mexico df": "Mexico City", cdmx: "Mexico City", "cabo": "Los Cabos", "cabo san lucas": "Los Cabos", "san jose del cabo": "Los Cabos",
  rio: "Rio de Janeiro", "sao paulo": "Sao Paulo", "buenos aires": "Buenos Aires", cuzco: "Cusco", "bogota": "Bogota",
  "st petersburg": "St. Petersburg", "saint petersburg": "St. Petersburg", kiev: "Kyiv", "koln": "Cologne", "munchen": "Munich", "wien": "Vienna", "praha": "Prague",
  "roma": "Rome", "milano": "Milan", "firenze": "Florence", "venezia": "Venice", "napoli": "Naples", "lisboa": "Lisbon", "sevilla": "Seville",
  "mallorca": "Palma de Mallorca", "majorca": "Palma de Mallorca", "palma": "Palma de Mallorca", "marrakesh": "Marrakech", "fez": "Fes",
  "new delhi": "Delhi", bombay: "Mumbai", bangalore: "Bengaluru", madras: "Chennai", calcutta: "Kolkata", cochin: "Kochi", trivandrum: "Thiruvananthapuram",
  "benares": "Varanasi", "banaras": "Varanasi", "darjeeling": "Bagdogra", "maldives": "Male",
  saigon: "Ho Chi Minh City", "ho chi minh": "Ho Chi Minh City", hcmc: "Ho Chi Minh City", "danang": "Da Nang", "kl": "Kuala Lumpur",
  "denpasar": "Bali", "samui": "Koh Samui", "ko samui": "Koh Samui", "rangoon": "Yangon", "peking": "Beijing", "canton": "Guangzhou",
  "xian": "Xi'an", "xi an": "Xi'an", "naha": "Okinawa", "nadi": "Fiji", "papeete": "Tahiti", "bora bora": "Tahiti",
};

interface CityCenter { name: string; lat: number; lng: number; airport?: string }
const c = (name: string, lat: number, lng: number, airport?: string): CityCenter => ({ name, lat, lng, ...(airport ? { airport } : {}) });

/** City centres (where a traveler actually stays), for cities whose airport sits well outside town or that have none in the table. */
const CITY_CENTERS: CityCenter[] = [
  c("New York", 40.7128, -74.006), c("Chicago", 41.8781, -87.6298), c("Boston", 42.3601, -71.0589), c("Washington", 38.9072, -77.0369),
  c("Philadelphia", 39.9526, -75.1652), c("Miami", 25.7617, -80.1918), c("Orlando", 28.5384, -81.3789), c("Atlanta", 33.749, -84.388),
  c("New Orleans", 29.9511, -90.0715), c("Nashville", 36.1627, -86.7816), c("Austin", 30.2672, -97.7431), c("Dallas", 32.7767, -96.797),
  c("Houston", 29.7604, -95.3698), c("Denver", 39.7392, -104.9903), c("Las Vegas", 36.1147, -115.1728), c("Los Angeles", 34.0522, -118.2437),
  c("San Diego", 32.7157, -117.1611), c("San Francisco", 37.7749, -122.4194), c("Seattle", 47.6062, -122.3321), c("Portland", 45.5152, -122.6784),
  c("Honolulu", 21.3069, -157.8583), c("Toronto", 43.6532, -79.3832), c("Vancouver", 49.2827, -123.1207), c("Montreal", 45.5017, -73.5673),
  c("Mexico City", 19.4326, -99.1332), c("Cancun", 21.1619, -86.8515), c("Havana", 23.1136, -82.3666), c("San Juan", 18.4655, -66.1057, "SJU"),
  c("Bogota", 4.711, -74.0721), c("Cartagena", 10.391, -75.4794), c("Lima", -12.0464, -77.0428), c("Cusco", -13.5319, -71.9675),
  c("Santiago", -33.4489, -70.6693), c("Buenos Aires", -34.6037, -58.3816), c("Rio de Janeiro", -22.9068, -43.1729), c("Sao Paulo", -23.5505, -46.6333),
  c("London", 51.5072, -0.1276), c("Edinburgh", 55.9533, -3.1883), c("Dublin", 53.3498, -6.2603), c("Paris", 48.8566, 2.3522),
  c("Nice", 43.7102, 7.262), c("Amsterdam", 52.3676, 4.9041), c("Brussels", 50.8503, 4.3517), c("Berlin", 52.52, 13.405),
  c("Munich", 48.1351, 11.582), c("Frankfurt", 50.1109, 8.6821), c("Zurich", 47.3769, 8.5417), c("Vienna", 48.2082, 16.3738),
  c("Prague", 50.0755, 14.4378), c("Budapest", 47.4979, 19.0402), c("Krakow", 50.0647, 19.945), c("Madrid", 40.4168, -3.7038),
  c("Barcelona", 41.3874, 2.1686), c("Seville", 37.3891, -5.9845), c("Lisbon", 38.7223, -9.1393), c("Porto", 41.1579, -8.6291),
  c("Rome", 41.9028, 12.4964), c("Milan", 45.4642, 9.19), c("Venice", 45.4408, 12.3155), c("Florence", 43.7696, 11.2558),
  c("Naples", 40.8518, 14.2681), c("Athens", 37.9838, 23.7275), c("Santorini", 36.3932, 25.4615), c("Istanbul", 41.0082, 28.9784),
  c("Copenhagen", 55.6761, 12.5683), c("Stockholm", 59.3293, 18.0686), c("Oslo", 59.9139, 10.7522), c("Helsinki", 60.1699, 24.9384),
  c("Reykjavik", 64.1466, -21.9426), c("Dubrovnik", 42.6507, 18.0944), c("Dubai", 25.2048, 55.2708), c("Abu Dhabi", 24.4539, 54.3773),
  c("Doha", 25.2854, 51.531), c("Tel Aviv", 32.0853, 34.7818), c("Amman", 31.9539, 35.9106), c("Cairo", 30.0444, 31.2357),
  c("Marrakech", 31.6295, -7.9811), c("Cape Town", -33.9249, 18.4241), c("Johannesburg", -26.2041, 28.0473), c("Nairobi", -1.2921, 36.8219),
  c("Zanzibar", -6.1659, 39.2026), c("Delhi", 28.6139, 77.209), c("Mumbai", 19.076, 72.8777), c("Bengaluru", 12.9716, 77.5946),
  c("Chennai", 13.0827, 80.2707), c("Hyderabad", 17.385, 78.4867), c("Kolkata", 22.5726, 88.3639), c("Jaipur", 26.9124, 75.7873),
  c("Goa", 15.4909, 73.8278), c("Kochi", 9.9312, 76.2673), c("Colombo", 6.9271, 79.8612), c("Kathmandu", 27.7172, 85.324),
  c("Male", 4.1755, 73.5093), c("Singapore", 1.3521, 103.8198), c("Kuala Lumpur", 3.139, 101.6869), c("Bangkok", 13.7563, 100.5018),
  c("Chiang Mai", 18.7883, 98.9853), c("Phuket", 7.8804, 98.3923), c("Hanoi", 21.0285, 105.8542), c("Ho Chi Minh City", 10.7769, 106.7009),
  c("Da Nang", 16.0544, 108.2022), c("Siem Reap", 13.3633, 103.8564), c("Phnom Penh", 11.5564, 104.9282), c("Bali", -8.5069, 115.2625),
  c("Jakarta", -6.2088, 106.8456), c("Manila", 14.5995, 120.9842), c("Hong Kong", 22.3193, 114.1694), c("Taipei", 25.033, 121.5654),
  c("Seoul", 37.5665, 126.978), c("Busan", 35.1796, 129.0756), c("Tokyo", 35.6762, 139.6503), c("Osaka", 34.6937, 135.5023),
  c("Sapporo", 43.0618, 141.3545), c("Beijing", 39.9042, 116.4074), c("Shanghai", 31.2304, 121.4737), c("Sydney", -33.8688, 151.2093),
  c("Melbourne", -37.8136, 144.9631), c("Brisbane", -27.4698, 153.0251), c("Perth", -31.9505, 115.8605), c("Auckland", -36.8485, 174.7633),
  c("Queenstown", -45.0312, 168.6626),
  // Popular places served by another city's airport.
  c("Kyoto", 35.0116, 135.7681, "KIX"), c("Hoi An", 15.8801, 108.338, "DAD"), c("Ubud", -8.5069, 115.2625, "DPS"), c("Agra", 27.1767, 78.0081, "DEL"),
  c("Amalfi", 40.634, 14.6027, "NAP"), c("Tulum", 20.2114, -87.4654, "CUN"), c("Banff", 51.1784, -115.5708, "YYC"), c("Napa", 38.2975, -122.2869, "SFO"),
  c("Petra", 30.3285, 35.4444, "AMM"), c("Machu Picchu", -13.1631, -72.545, "CUZ"), c("Bruges", 51.2093, 3.2247, "BRU"), c("Oxford", 51.752, -1.2577, "LHR"),
];

const CENTER_BY_NAME = new Map(CITY_CENTERS.map((x) => [normalizePlace(x.name), x] as const));
/** normalized city name -> its airports in table order (main airport first). */
const AIRPORTS_BY_CITY = new Map<string, string[]>();
for (const [iata, ap] of Object.entries(AIRPORTS)) {
  const key = normalizePlace(ap.city);
  AIRPORTS_BY_CITY.set(key, [...(AIRPORTS_BY_CITY.get(key) ?? []), iata]);
}
// A metro's shared name reaches all of its airports ("New York" -> JFK first, then LGA, then EWR).
for (const key of [...AIRPORTS_BY_CITY.keys()]) {
  const list = AIRPORTS_BY_CITY.get(key) ?? [];
  const first = list[0];
  if (!first) continue;
  for (const sibling of metroAirports(first)) if (!list.includes(sibling)) list.push(sibling);
}

/** Lower-case words that must never be read as a place or an airport code on their own (many are also IATA codes). */
const EVERYDAY_WORDS: ReadonlySet<string> = new Set([
  "sat", "can", "man", "den", "san", "bud", "ham", "led", "med", "per", "nan", "gum", "los", "sin", "fez", "nas", "sal", "dal", "ind", "pit", "oak", "bog", "lim", "rec", "lin", "nap",
  "sub", "dad", "han", "pus", "got", "ber", "dub", "her", "kin", "cur", "tas", "tun", "add", "bio", "vie", "bod", "lux", "str", "inn", "beg", "sea", "las", "aus", "mem", "bur", "gig",
  "mad", "ist", "hel", "sha", "mel", "pen", "dar", "pom", "ala", "ord", "the", "and", "for", "may", "sun", "mon", "fri", "wed", "tue", "thu", "jan", "feb", "mar", "apr", "jun", "jul",
  "aug", "sep", "oct", "nov", "dec", "day", "one", "two", "six", "ten", "all", "any", "our", "out", "now", "new", "old", "big", "but", "not", "was", "has", "had", "him", "his", "its",
  "you", "she", "who", "how", "why", "yes", "let", "get", "put", "see", "say", "way", "too", "via", "nice", "male", "split", "la", "sf", "dc", "kl",
]);

export interface OriginRef { city: string | null; airport: string | null }

const titleCase = (text: string): string => text.replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);

function airportFromName(norm: string): string | null {
  if (!norm) return null;
  const stripped = norm.replace(/\b(international|intl|airport|terminal|apt)\b/g, " ").replace(/\s+/g, " ").trim();
  for (const key of [norm, stripped]) {
    if (!key) continue;
    const nick = AIRPORT_NICKNAMES[key];
    if (nick) return nick;
  }
  return null;
}

function cityAirports(norm: string): { city: string; airports: string[] } | null {
  if (!norm) return null;
  const alias = CITY_ALIASES[norm];
  const key = alias ? normalizePlace(alias) : norm;
  const airports = AIRPORTS_BY_CITY.get(key);
  const first = airports?.[0];
  if (airports && first) return { city: alias ?? AIRPORTS[first]?.city ?? titleCase(key), airports };
  const center = CENTER_BY_NAME.get(key);
  if (center?.airport) return { city: center.name, airports: [center.airport] };
  return null;
}

/**
 * Free text ("JFK", "Boston Logan", "New York", "Heathrow airport") -> a consistent city + airport.
 * A code or an airport's own name pins the airport and the city follows from the table. Unknown cities are kept
 * as a clean city with no airport.
 */
export function resolveOrigin(text: string): OriginRef {
  const raw = text.trim();
  if (!raw) return { city: null, airport: null };
  const upper = raw.toUpperCase();
  if (/^[A-Z]{3}$/.test(upper) && (AIRPORTS[upper] || raw === upper)) return { city: AIRPORTS[upper]?.city ?? null, airport: upper };
  const norm = normalizePlace(raw);
  // "Boston Logan", "London Heathrow airport", "Logan": an airport's own name wins over the city words around it.
  const direct = airportFromName(norm);
  if (direct) return { city: AIRPORTS[direct]?.city ?? null, airport: direct };
  const words = norm.split(" ");
  for (let size = Math.min(3, words.length); size >= 1; size--) {
    for (let i = 0; i + size <= words.length; i++) {
      const nick = AIRPORT_NICKNAMES[words.slice(i, i + size).join(" ")];
      if (nick) return { city: AIRPORTS[nick]?.city ?? null, airport: nick };
    }
  }
  const code = raw.match(/\(([A-Za-z]{3})\)|\b([A-Z]{3})\b/);
  const coded = (code?.[1] ?? code?.[2])?.toUpperCase();
  if (coded && AIRPORTS[coded]) return { city: AIRPORTS[coded]?.city ?? null, airport: coded };
  const cityText = norm.replace(/\b(international|intl|airport|terminal|area|city centre|city center|downtown)\b/g, " ").replace(/\s+/g, " ").trim();
  const hit = cityAirports(cityText) ?? cityAirports(norm);
  if (hit) return { city: hit.city, airport: hit.airports[0] ?? null };
  const clean = cleanPlaceName(raw.replace(/\b(international|intl\.?|airport)\b/gi, " "));
  return { city: clean || null, airport: null };
}

/**
 * Makes an origin's city and airport agree. The airport wins: a city that does not belong to it is replaced by the
 * airport's city. When the original message is known and names the city but not the code, the city wins instead
 * (the code was a wrong guess).
 */
export function reconcileOrigin(origin: OriginRef, rawPrompt?: string | null): OriginRef {
  const cityText = origin.city?.trim() || null;
  const code = origin.airport?.trim().toUpperCase() || null;
  const validCode = code && /^[A-Z]{3}$/.test(code) ? code : null;
  const fromCity = cityText ? resolveOrigin(cityText) : { city: null, airport: null };
  if (!validCode) return fromCity;
  const known = AIRPORTS[validCode];
  // A code the table does not know (a small airport) is kept as given, next to whatever city was named.
  if (!known) return { city: fromCity.city, airport: validCode };
  if (!cityText || !fromCity.airport) {
    // No usable city, or a city the table cannot place (often an airport's name written as a city).
    const unknownCity = cityText && !fromCity.airport ? fromCity.city : null;
    const keep = unknownCity && normalizePlace(unknownCity) !== "" && !/\b(airport|international|terminal)\b/i.test(cityText ?? "") && promptNamesCityOnly(unknownCity, rawPrompt, validCode);
    return { city: keep ? unknownCity : known.city, airport: validCode };
  }
  if (fromCity.airport === validCode || sameMetro(fromCity.airport, validCode)) {
    // "New York" + EWR and "Newark" + EWR are both fine; an airport's own name as the city is not.
    const cityIsAirportName = airportFromName(normalizePlace(cityText)) !== null || /\b(airport|international|terminal)\b/i.test(cityText);
    return { city: cityIsAirportName ? known.city : fromCity.city ?? known.city, airport: validCode };
  }
  if (rawPrompt) {
    const prompt = ` ${normalizePlace(rawPrompt)} `;
    const saysCode = new RegExp(`\\b${validCode}\\b`).test(rawPrompt) || (!EVERYDAY_WORDS.has(validCode.toLowerCase()) && prompt.includes(` ${validCode.toLowerCase()} `));
    const saysCity = prompt.includes(` ${normalizePlace(cityText)} `);
    if (saysCity && !saysCode) return fromCity;
  }
  return { city: known.city, airport: validCode };
}

/** An unplaceable city is kept next to a known airport only when the traveler wrote it and never wrote the code. */
function promptNamesCityOnly(city: string, rawPrompt: string | null | undefined, code: string): boolean {
  if (!rawPrompt) return false;
  const prompt = ` ${normalizePlace(rawPrompt)} `;
  return prompt.includes(` ${normalizePlace(city)} `) && !new RegExp(`\\b${code}\\b`, "i").test(rawPrompt);
}

/** Names that are returned untouched by `cleanPlaceName` (cities in the tables plus whatever the packs register). */
const KNOWN_NAMES = new Set<string>([...CENTER_BY_NAME.keys(), ...AIRPORTS_BY_CITY.keys(), ...Object.keys(CITY_ALIASES)]);
export function registerPlaceNames(names: string[]): void {
  for (const n of names) {
    const key = normalizePlace(n);
    if (key.length >= 3) KNOWN_NAMES.add(key);
  }
}

const TRAILING_STOP = new Set([
  "for", "in", "on", "at", "from", "to", "with", "and", "or", "the", "a", "an", "this", "next", "during", "around", "by", "of", "over", "via", "is", "as", "it", "i", "we", "my", "our",
  "trip", "trips", "vacation", "holiday", "getaway", "break", "visit", "tour", "please", "plan", "weekend", "week", "weeks", "night", "nights", "day", "days", "month", "soon", "sometime", "maybe", "then", "but", "so", "that",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "spring", "summer", "autumn", "fall", "winter", "christmas", "easter",
]);
const LEADING_STOP = new Set(["to", "in", "at", "the", "a", "an", "visit", "visiting", "explore", "exploring", "see", "seeing", "around", "trip", "going", "go", "fly", "flying", "into", "towards", "toward", "for", "of", "plan", "me", "us", "my", "our", "somewhere", "near"]);
const KEEP_THE = /^the (bahamas|maldives|netherlands|philippines|seychelles|azores|algarve|cotswolds|dolomites|hamptons|alps|caribbean|galapagos|highlands|amalfi coast|lake district|gambia|hague|rockies|keys|florida keys|outer banks)\b/i;
/** Small words that sit inside real names ("Rio de Janeiro", "Isle of Skye", "Stratford upon Avon"). */
const CONNECTIVES = new Set(["de", "del", "la", "le", "du", "da", "do", "dos", "of", "the", "and", "el", "al", "en", "sur", "upon", "am", "di"]);
const ABBREVIATION = /\b(st|mt|ft|pt|dr|sta|sto)\.$/i;

/**
 * Trims free text down to a clean place name: one clause, no trailing punctuation, no stray stop-words, at most
 * four words. "Chicago. For" -> "Chicago"; "Lisbon, 5 nights in May" -> "Lisbon"; "Bali, Indonesia" stays.
 * Returns "" when nothing place-like is left.
 */
export function cleanPlaceName(text: string): string {
  const whole = normalizePlace(text);
  if (whole && KNOWN_NAMES.has(whole)) {
    const trimmed = text.replace(/\s+/g, " ").trim().replace(/[\s,;:!?]+$/, "").replace(/(?<![A-Z])\.+$/, "");
    return trimmed === trimmed.toLowerCase() ? titleCase(trimmed) : trimmed;
  }
  let t = text.replace(/[‘’]/g, "'").replace(/["“”()[\]{}<>]/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return "";
  // One clause: cut at sentence punctuation (but not after "St." or "Mt.") and at separators.
  const parts = t.split(/\s+[-–—|/]\s+|[;:!?\n]+/);
  t = (parts[0] ?? "").trim();
  let cut = -1;
  for (const m of t.matchAll(/\.(\s+|$)/g)) {
    const before = t.slice(0, (m.index ?? 0) + 1);
    if (ABBREVIATION.test(before) || /\b[A-Z]\.$/.test(before)) continue;
    cut = m.index ?? -1;
    break;
  }
  if (cut >= 0) t = t.slice(0, cut);
  // A comma is kept only for "Place, Region" (short, capitalised, no numbers or stop-words).
  const comma = t.indexOf(",");
  if (comma >= 0) {
    const head = t.slice(0, comma).trim();
    const tail = t.slice(comma + 1).split(",")[0]?.trim() ?? "";
    const tailWords = tail.split(/\s+/).filter(Boolean);
    const regionLike = tailWords.length > 0 && tailWords.length <= 3 && tailWords.every((w) => /^\p{Lu}[\p{L}.'-]*$/u.test(w) && !TRAILING_STOP.has(w.toLowerCase().replace(/\.$/, "")));
    t = regionLike && head ? `${head}, ${tail}` : head;
  }
  let words = t.split(/\s+/).filter(Boolean);
  const bare = (w: string): string => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  const capital = (w: string | undefined): boolean => !!w && /^\p{Lu}/u.test(w);
  // "Hoi An" and "Cape May" end in words that are otherwise noise.
  const nameTail = (i: number): boolean => {
    const w = bare(words[i] ?? "");
    const prev = words[i - 1];
    if (!capital(words[i]) || !capital(prev)) return false;
    return w === "an" || (w === "may" && bare(prev ?? "") === "cape");
  };
  const droppable = (i: number): boolean => {
    const w = bare(words[i] ?? "");
    return w === "" || /^\d/.test(w) || (TRAILING_STOP.has(w) && !nameTail(i));
  };
  while (words.length > 0 && droppable(words.length - 1)) words.pop();
  while (words.length > 0 && !KEEP_THE.test(words.join(" ")) && (LEADING_STOP.has(bare(words[0] ?? "")) || /^\d/.test(bare(words[0] ?? "")) || bare(words[0] ?? "") === "")) words.shift();
  // A place name never runs on into a clause: stop at the first stop-word or number after the first word.
  for (let i = 1; i < words.length; i++) {
    const w = bare(words[i] ?? "");
    if (CONNECTIVES.has(w) && i < words.length - 1) continue;
    if (droppable(i)) { words = words.slice(0, i); break; }
  }
  while (words.length > 0 && droppable(words.length - 1)) words.pop();
  words = words.slice(0, 5);
  let out = words.join(" ").replace(/^[\s,.'-]+|[\s,;:!?'-]+$/g, "");
  if (!ABBREVIATION.test(out) && !/\b(?:[A-Z]\.){2,}$/.test(out)) out = out.replace(/\.+$/, "");
  if (out.length > 48) out = out.slice(0, 48).replace(/\s+\S*$/, "");
  if (!/\p{L}/u.test(out)) return "";
  return out === out.toLowerCase() ? titleCase(out) : out;
}

export interface LocatedPlace { name: string; lat: number; lng: number; airport: string | null; country: string | null; known: boolean }

/** Where a named city is, and the airport a visitor would fly into. Null when the name is not a city we know. */
export function locatePlace(query: string): LocatedPlace | null {
  const head = query.split(",")[0] ?? query;
  for (const candidate of [query, head]) {
    const norm = normalizePlace(candidate);
    if (!norm) continue;
    const alias = CITY_ALIASES[norm];
    const key = alias ? normalizePlace(alias) : norm;
    const center = CENTER_BY_NAME.get(key);
    const airports = AIRPORTS_BY_CITY.get(key);
    const first = airports?.[0];
    if (center) {
      const airport = center.airport ?? first ?? nearestAirport(center, 250)?.iata ?? null;
      return { name: center.name, lat: center.lat, lng: center.lng, airport, country: airport ? AIRPORTS[airport]?.country ?? null : null, known: true };
    }
    if (first) {
      const ap = AIRPORTS[first];
      if (ap) return { name: ap.city, lat: ap.lat, lng: ap.lng, airport: first, country: ap.country, known: true };
    }
    const nick = airportFromName(norm);
    const nickAp = nick ? AIRPORTS[nick] : undefined;
    if (nick && nickAp) return locatePlace(nickAp.city) ?? { name: nickAp.city, lat: nickAp.lat, lng: nickAp.lng, airport: nick, country: nickAp.country, known: true };
  }
  return null;
}

export interface PlaceMention { start: number; end: number; text: string; place: LocatedPlace; viaAirport: string | null }

const TOKEN = /[\p{L}\p{N}'.]+/gu;

/**
 * Finds known cities, airport names and IATA codes in free text, longest match first. A bare three-letter word
 * counts as an airport code only in capitals, or in lower case when it is not also an everyday word.
 */
export function findPlaceMentions(text: string): PlaceMention[] {
  const tokens = [...text.matchAll(TOKEN)].map((m) => ({ raw: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
  const out: PlaceMention[] = [];
  let i = 0;
  while (i < tokens.length) {
    let matched = false;
    for (let size = Math.min(4, tokens.length - i); size >= 1 && !matched; size--) {
      const slice = tokens.slice(i, i + size);
      const first = slice[0];
      const last = slice[size - 1];
      if (!first || !last) continue;
      const raw = text.slice(first.start, last.end).replace(/[.']+$/, "");
      const norm = normalizePlace(raw);
      if (!norm) continue;
      let viaAirport: string | null = null;
      let place: LocatedPlace | null = null;
      if (size === 1 && /^[A-Za-z]{3}$/.test(raw)) {
        const code = raw.toUpperCase();
        const ap = AIRPORTS[code];
        const asCode = !!ap && (raw === code || !EVERYDAY_WORDS.has(raw.toLowerCase()));
        if (asCode && ap && !cityAirports(norm)) {
          viaAirport = code;
          const located = locatePlace(ap.city);
          place = located ? { ...located, airport: code } : { name: ap.city, lat: ap.lat, lng: ap.lng, airport: code, country: ap.country, known: true };
        }
      }
      if (!place) {
        const nick = airportFromName(norm);
        if (nick && AIRPORTS[nick]) {
          viaAirport = nick;
          const located = locatePlace(AIRPORTS[nick]?.city ?? "");
          place = located ? { ...located, airport: nick } : null;
        }
      }
      if (!place && (size > 1 || norm.length > 3 || CITY_ALIASES[norm] || /^\p{Lu}/u.test(raw))) {
        if (!(size === 1 && EVERYDAY_WORDS.has(norm) && !/^\p{Lu}/u.test(raw))) place = locatePlace(norm);
      }
      if (place) {
        out.push({ start: first.start, end: last.end, text: text.slice(first.start, last.end), place, viaAirport });
        i += size;
        matched = true;
      }
    }
    if (!matched) i += 1;
  }
  return out;
}


