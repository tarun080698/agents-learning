export interface Airport { city: string; lat: number; lng: number }

/** Small built-in table of major airports (IATA -> city + coordinates). Used for long-haul checks and the map's flight path. */
export const AIRPORTS: Record<string, Airport> = {
  JFK: { city: "New York", lat: 40.6413, lng: -73.7781 },
  EWR: { city: "Newark", lat: 40.6895, lng: -74.1745 },
  LGA: { city: "New York", lat: 40.7769, lng: -73.874 },
  BOS: { city: "Boston", lat: 42.3656, lng: -71.0096 },
  PHL: { city: "Philadelphia", lat: 39.8744, lng: -75.2424 },
  IAD: { city: "Washington", lat: 38.9531, lng: -77.4565 },
  DCA: { city: "Washington", lat: 38.8512, lng: -77.0402 },
  ATL: { city: "Atlanta", lat: 33.6407, lng: -84.4277 },
  MIA: { city: "Miami", lat: 25.7959, lng: -80.287 },
  MCO: { city: "Orlando", lat: 28.4312, lng: -81.3081 },
  ORD: { city: "Chicago", lat: 41.9742, lng: -87.9073 },
  DTW: { city: "Detroit", lat: 42.2162, lng: -83.3554 },
  MSP: { city: "Minneapolis", lat: 44.8848, lng: -93.2223 },
  DFW: { city: "Dallas", lat: 32.8998, lng: -97.0403 },
  IAH: { city: "Houston", lat: 29.9902, lng: -95.3368 },
  DEN: { city: "Denver", lat: 39.8561, lng: -104.6737 },
  PHX: { city: "Phoenix", lat: 33.4352, lng: -112.0101 },
  LAS: { city: "Las Vegas", lat: 36.084, lng: -115.1537 },
  LAX: { city: "Los Angeles", lat: 33.9416, lng: -118.4085 },
  SFO: { city: "San Francisco", lat: 37.6213, lng: -122.379 },
  SEA: { city: "Seattle", lat: 47.4502, lng: -122.3088 },
  SAN: { city: "San Diego", lat: 32.7338, lng: -117.1933 },
  HNL: { city: "Honolulu", lat: 21.3187, lng: -157.9225 },
  YYZ: { city: "Toronto", lat: 43.6777, lng: -79.6248 },
  YVR: { city: "Vancouver", lat: 49.1967, lng: -123.1815 },
  YUL: { city: "Montreal", lat: 45.4706, lng: -73.7408 },
  MEX: { city: "Mexico City", lat: 19.4361, lng: -99.0719 },
  CUN: { city: "Cancun", lat: 21.0365, lng: -86.8771 },
  GRU: { city: "Sao Paulo", lat: -23.4356, lng: -46.4731 },
  EZE: { city: "Buenos Aires", lat: -34.8222, lng: -58.5358 },
  BOG: { city: "Bogota", lat: 4.7016, lng: -74.1469 },
  LIM: { city: "Lima", lat: -12.0219, lng: -77.1143 },
  SCL: { city: "Santiago", lat: -33.393, lng: -70.7858 },
  LHR: { city: "London", lat: 51.47, lng: -0.4543 },
  LGW: { city: "London", lat: 51.1537, lng: -0.1821 },
  CDG: { city: "Paris", lat: 49.0097, lng: 2.5479 },
  AMS: { city: "Amsterdam", lat: 52.3105, lng: 4.7683 },
  FRA: { city: "Frankfurt", lat: 50.0379, lng: 8.5622 },
  MUC: { city: "Munich", lat: 48.3537, lng: 11.775 },
  ZRH: { city: "Zurich", lat: 47.4582, lng: 8.5555 },
  MAD: { city: "Madrid", lat: 40.4983, lng: -3.5676 },
  BCN: { city: "Barcelona", lat: 41.2974, lng: 2.0833 },
  LIS: { city: "Lisbon", lat: 38.7742, lng: -9.1342 },
  FCO: { city: "Rome", lat: 41.8003, lng: 12.2389 },
  MXP: { city: "Milan", lat: 45.6306, lng: 8.7281 },
  VIE: { city: "Vienna", lat: 48.1103, lng: 16.5697 },
  CPH: { city: "Copenhagen", lat: 55.618, lng: 12.6508 },
  ARN: { city: "Stockholm", lat: 59.6498, lng: 17.9238 },
  OSL: { city: "Oslo", lat: 60.1976, lng: 11.1004 },
  HEL: { city: "Helsinki", lat: 60.3172, lng: 24.9633 },
  DUB: { city: "Dublin", lat: 53.4264, lng: -6.2499 },
  ATH: { city: "Athens", lat: 37.9364, lng: 23.9445 },
  IST: { city: "Istanbul", lat: 41.2753, lng: 28.7519 },
  KEF: { city: "Reykjavik", lat: 63.985, lng: -22.6056 },
  DXB: { city: "Dubai", lat: 25.2532, lng: 55.3657 },
  DOH: { city: "Doha", lat: 25.2731, lng: 51.6081 },
  AUH: { city: "Abu Dhabi", lat: 24.433, lng: 54.6511 },
  CAI: { city: "Cairo", lat: 30.1219, lng: 31.4056 },
  JNB: { city: "Johannesburg", lat: -26.1367, lng: 28.2411 },
  CPT: { city: "Cape Town", lat: -33.9715, lng: 18.6021 },
  NBO: { city: "Nairobi", lat: -1.3192, lng: 36.9278 },
  DEL: { city: "Delhi", lat: 28.5562, lng: 77.1 },
  BOM: { city: "Mumbai", lat: 19.0896, lng: 72.8656 },
  BLR: { city: "Bengaluru", lat: 13.1986, lng: 77.7066 },
  MAA: { city: "Chennai", lat: 12.9941, lng: 80.1709 },
  HYD: { city: "Hyderabad", lat: 17.2403, lng: 78.4294 },
  CMB: { city: "Colombo", lat: 7.1808, lng: 79.8841 },
  KTM: { city: "Kathmandu", lat: 27.6966, lng: 85.3591 },
  MLE: { city: "Male", lat: 4.1918, lng: 73.5291 },
  SIN: { city: "Singapore", lat: 1.3644, lng: 103.9915 },
  KUL: { city: "Kuala Lumpur", lat: 2.7456, lng: 101.7099 },
  BKK: { city: "Bangkok", lat: 13.69, lng: 100.7501 },
  HKT: { city: "Phuket", lat: 8.1132, lng: 98.3169 },
  CNX: { city: "Chiang Mai", lat: 18.7668, lng: 98.9626 },
  HAN: { city: "Hanoi", lat: 21.2187, lng: 105.8042 },
  DAD: { city: "Da Nang", lat: 16.0439, lng: 108.1994 },
  SGN: { city: "Ho Chi Minh City", lat: 10.8188, lng: 106.652 },
  PQC: { city: "Phu Quoc", lat: 10.1698, lng: 103.9931 },
  CXR: { city: "Nha Trang", lat: 11.9982, lng: 109.2194 },
  PNH: { city: "Phnom Penh", lat: 11.5466, lng: 104.8441 },
  DPS: { city: "Bali", lat: -8.7482, lng: 115.1672 },
  CGK: { city: "Jakarta", lat: -6.1256, lng: 106.6559 },
  MNL: { city: "Manila", lat: 14.5086, lng: 121.0198 },
  HKG: { city: "Hong Kong", lat: 22.308, lng: 113.9185 },
  TPE: { city: "Taipei", lat: 25.0797, lng: 121.2342 },
  ICN: { city: "Seoul", lat: 37.4602, lng: 126.4407 },
  NRT: { city: "Tokyo", lat: 35.772, lng: 140.3929 },
  HND: { city: "Tokyo", lat: 35.5494, lng: 139.7798 },
  KIX: { city: "Osaka", lat: 34.432, lng: 135.2304 },
  PEK: { city: "Beijing", lat: 40.0799, lng: 116.6031 },
  PVG: { city: "Shanghai", lat: 31.1443, lng: 121.8083 },
  SYD: { city: "Sydney", lat: -33.9399, lng: 151.1753 },
  MEL: { city: "Melbourne", lat: -37.669, lng: 144.841 },
  AKL: { city: "Auckland", lat: -37.0082, lng: 174.785 },
};

const CITY_ALIASES: Record<string, string> = { nyc: "JFK", "new york city": "JFK", saigon: "SGN", "ho chi minh": "SGN", "washington dc": "IAD", la: "LAX", sf: "SFO" };

/** Free text ("JFK", "New York") -> origin. Unknown cities are kept as a city with no airport. */
export function resolveOrigin(text: string): { city: string | null; airport: string | null } {
  const v = text.trim();
  const upper = v.toUpperCase();
  if (/^[A-Z]{3}$/.test(upper) && (AIRPORTS[upper] || v === upper)) return { city: AIRPORTS[upper]?.city ?? null, airport: upper };
  const lower = v.toLowerCase();
  const alias = CITY_ALIASES[lower];
  if (alias) return { city: AIRPORTS[alias]?.city ?? v, airport: alias };
  for (const [iata, a] of Object.entries(AIRPORTS)) if (a.city.toLowerCase() === lower) return { city: a.city, airport: iata };
  return { city: v, airport: null };
}

/** Great-circle distance in km. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number): number => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
