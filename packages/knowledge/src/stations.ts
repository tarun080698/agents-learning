import { distanceKm, type Point } from "./airports";

/**
 * Where the main railway, coach and ferry terminals are. A station is not "in the middle of the base": Thivim is
 * 19 km from Candolim, Madgaon 45 km. A leg by train or coach is timed from the terminal it names; one that is not
 * here (and came without coordinates) is looked up elsewhere or the transfer is marked as not confirmed.
 */
export interface Station { name: string; aliases: string[]; country: string; lat: number; lng: number }

const s = (name: string, country: string, lat: number, lng: number, ...aliases: string[]): Station => ({ name, aliases, country, lat, lng });

export const STATIONS: readonly Station[] = [
  // India (Konkan and the big terminals)
  s("Thivim railway station", "IN", 15.6289, 73.8697, "thivim", "tivim"),
  s("Madgaon Junction", "IN", 15.2673, 73.9705, "madgaon", "margao", "mao"),
  s("Karmali railway station", "IN", 15.4937, 73.9217, "karmali", "old goa station"),
  s("Vasco da Gama railway station", "IN", 15.3982, 73.8113, "vasco da gama", "vasco"),
  s("Pernem railway station", "IN", 15.7167, 73.7993, "pernem"),
  s("Mapusa bus stand", "IN", 15.5915, 73.8086, "mapusa bus", "mapusa"),
  s("Panaji Kadamba bus stand", "IN", 15.4961, 73.8368, "kadamba", "panaji bus", "panjim bus"),
  s("Chhatrapati Shivaji Maharaj Terminus", "IN", 18.9398, 72.8355, "csmt", "cst", "victoria terminus", "chhatrapati shivaji"),
  s("Lokmanya Tilak Terminus", "IN", 19.0696, 72.8922, "ltt", "kurla terminus", "lokmanya tilak"),
  s("Mumbai Central", "IN", 18.9696, 72.8194, "mumbai central", "bombay central"),
  s("Dadar railway station", "IN", 19.0186, 72.8436, "dadar"),
  s("Bandra Terminus", "IN", 19.0619, 72.8414, "bandra terminus"),
  s("New Delhi railway station", "IN", 28.6431, 77.2197, "new delhi", "ndls"),
  s("Hazrat Nizamuddin", "IN", 28.5886, 77.2531, "nizamuddin"),
  s("Agra Cantt", "IN", 27.1578, 77.9895, "agra cantt", "agra cantonment"),
  s("Jaipur Junction", "IN", 26.9196, 75.788, "jaipur"),
  s("KSR Bengaluru", "IN", 12.9781, 77.5695, "bengaluru city", "bangalore city", "ksr bengaluru"),
  s("Chennai Central", "IN", 13.0827, 80.2757, "chennai central"),
  s("Ernakulam Junction", "IN", 9.9692, 76.2915, "ernakulam", "kochi station"),
  // United States and Canada (Northeast Corridor and the main hubs)
  s("New York Penn Station", "US", 40.7506, -73.9935, "penn station", "moynihan", "nyp", "new york penn"),
  s("Port Authority Bus Terminal", "US", 40.7569, -73.9903, "port authority"),
  s("Boston South Station", "US", 42.3519, -71.0552, "south station", "bos south"),
  s("Boston Back Bay Station", "US", 42.3473, -71.0752, "back bay station", "back bay"),
  s("Boston North Station", "US", 42.3663, -71.0622, "north station"),
  s("Washington Union Station", "US", 38.8977, -77.0063, "washington union", "union station washington", "union station dc"),
  s("Philadelphia 30th Street Station", "US", 39.9557, -75.182, "30th street", "william h gray"),
  s("Baltimore Penn Station", "US", 39.3076, -76.6156, "baltimore penn"),
  s("New Haven Union Station", "US", 41.2975, -72.9267, "new haven"),
  s("Providence Station", "US", 41.8295, -71.4133, "providence"),
  s("Chicago Union Station", "US", 41.8787, -87.6403, "chicago union"),
  s("Los Angeles Union Station", "US", 34.0562, -118.2365, "los angeles union", "la union station"),
  s("Seattle King Street Station", "US", 47.5984, -122.3301, "king street"),
  s("Portland Union Station", "US", 45.529, -122.6768, "portland union"),
  s("San Diego Santa Fe Depot", "US", 32.7166, -117.1695, "santa fe depot"),
  s("Toronto Union Station", "CA", 43.6453, -79.3806, "toronto union"),
  s("Montréal Gare Centrale", "CA", 45.4999, -73.5665, "gare centrale", "montreal central"),
  s("Vancouver Pacific Central", "CA", 49.2738, -123.0979, "pacific central"),
  // United Kingdom and Ireland
  s("London St Pancras International", "GB", 51.5319, -0.1263, "st pancras", "saint pancras"),
  s("London King's Cross", "GB", 51.5308, -0.1238, "kings cross", "king's cross"),
  s("London Euston", "GB", 51.5282, -0.1337, "euston"),
  s("London Paddington", "GB", 51.5154, -0.1755, "paddington"),
  s("London Waterloo", "GB", 51.5032, -0.1123, "waterloo"),
  s("London Victoria", "GB", 51.4952, -0.1441, "london victoria", "victoria coach station"),
  s("Edinburgh Waverley", "GB", 55.952, -3.189, "waverley"),
  s("Glasgow Central", "GB", 55.8597, -4.2577, "glasgow central"),
  s("Manchester Piccadilly", "GB", 53.4774, -2.2309, "piccadilly"),
  s("Dublin Heuston", "IE", 53.3465, -6.2929, "heuston"),
  // France, Benelux, Switzerland
  s("Paris Gare du Nord", "FR", 48.8809, 2.3553, "gare du nord"),
  s("Paris Gare de Lyon", "FR", 48.8443, 2.3744, "gare de lyon"),
  s("Paris Montparnasse", "FR", 48.8412, 2.3206, "montparnasse"),
  s("Paris Gare de l'Est", "FR", 48.8768, 2.3592, "gare de l'est", "gare de lest"),
  s("Lyon Part-Dieu", "FR", 45.7605, 4.8597, "part-dieu", "part dieu"),
  s("Marseille Saint-Charles", "FR", 43.3027, 5.3806, "saint-charles", "saint charles"),
  s("Nice-Ville", "FR", 43.7046, 7.2619, "nice ville", "nice-ville"),
  s("Bruxelles-Midi", "BE", 50.8354, 4.3365, "brussels midi", "bruxelles midi", "brussel zuid", "brussels south"),
  s("Amsterdam Centraal", "NL", 52.3791, 4.9003, "amsterdam centraal", "amsterdam central"),
  s("Rotterdam Centraal", "NL", 51.925, 4.4689, "rotterdam centraal"),
  s("Zürich HB", "CH", 47.3782, 8.5402, "zurich hb", "zurich hauptbahnhof", "zürich hauptbahnhof"),
  s("Genève Cornavin", "CH", 46.2103, 6.1424, "cornavin", "geneva cornavin"),
  // Germany, Austria, Central Europe
  s("Berlin Hauptbahnhof", "DE", 52.5251, 13.3694, "berlin hbf", "berlin hauptbahnhof"),
  s("München Hauptbahnhof", "DE", 48.1402, 11.5586, "munich hbf", "munchen hbf", "münchen hbf", "munich hauptbahnhof"),
  s("Frankfurt (Main) Hauptbahnhof", "DE", 50.1071, 8.6638, "frankfurt hbf", "frankfurt hauptbahnhof"),
  s("Hamburg Hauptbahnhof", "DE", 53.5528, 10.0067, "hamburg hbf"),
  s("Köln Hauptbahnhof", "DE", 50.9432, 6.9586, "koln hbf", "köln hbf", "cologne hbf"),
  s("Wien Hauptbahnhof", "AT", 48.1853, 16.3761, "wien hbf", "vienna hbf", "vienna hauptbahnhof", "vienna central"),
  s("Salzburg Hauptbahnhof", "AT", 47.8128, 13.0456, "salzburg hbf"),
  s("Praha hlavní nádraží", "CZ", 50.0833, 14.4353, "praha hlavni", "prague main", "prague hlavni"),
  s("Budapest Keleti", "HU", 47.5003, 19.0838, "keleti"),
  // Italy, Spain, Portugal
  s("Roma Termini", "IT", 41.901, 12.5018, "termini", "rome termini"),
  s("Firenze Santa Maria Novella", "IT", 43.7765, 11.2478, "santa maria novella", "florence smn", "firenze smn"),
  s("Venezia Santa Lucia", "IT", 45.4411, 12.321, "santa lucia", "venice santa lucia"),
  s("Milano Centrale", "IT", 45.4862, 9.2046, "milano centrale", "milan central", "milan centrale"),
  s("Napoli Centrale", "IT", 40.8529, 14.2727, "napoli centrale", "naples central", "naples centrale"),
  s("Bologna Centrale", "IT", 44.5059, 11.3432, "bologna centrale"),
  s("Barcelona Sants", "ES", 41.3791, 2.14, "sants"),
  s("Madrid Puerta de Atocha", "ES", 40.4066, -3.6906, "atocha"),
  s("Madrid Chamartín", "ES", 40.4722, -3.6826, "chamartin", "chamartín"),
  s("Sevilla Santa Justa", "ES", 37.3919, -5.9755, "santa justa"),
  s("València Joaquín Sorolla", "ES", 39.4595, -0.3826, "joaquin sorolla", "joaquín sorolla"),
  s("Lisboa Santa Apolónia", "PT", 38.7139, -9.1226, "santa apolonia", "santa apolónia"),
  s("Lisboa Oriente", "PT", 38.7678, -9.0993, "oriente"),
  s("Porto Campanhã", "PT", 41.1489, -8.5856, "campanha", "campanhã"),
  s("Porto São Bento", "PT", 41.1456, -8.6107, "sao bento", "são bento"),
  // Japan, Korea, China, South-East Asia
  s("Tokyo Station", "JP", 35.6812, 139.7671, "tokyo station", "tokyo eki"),
  s("Shinagawa Station", "JP", 35.6285, 139.7388, "shinagawa"),
  s("Shin-Osaka Station", "JP", 34.7335, 135.5002, "shin-osaka", "shin osaka"),
  s("Kyoto Station", "JP", 34.9858, 135.7588, "kyoto station", "kyoto eki"),
  s("Kinosaki Onsen Station", "JP", 35.6238, 134.8131, "kinosaki onsen station", "kinosaki station"),
  s("Hiroshima Station", "JP", 34.3978, 132.4753, "hiroshima station"),
  s("Kanazawa Station", "JP", 36.578, 136.6481, "kanazawa station"),
  s("Seoul Station", "KR", 37.5547, 126.9707, "seoul station"),
  s("Busan Station", "KR", 35.1151, 129.0414, "busan station"),
  s("Hanoi railway station", "VN", 21.0245, 105.8412, "hanoi station", "ga ha noi"),
  s("Da Nang railway station", "VN", 16.0715, 108.2093, "da nang station", "ga da nang"),
  s("Saigon railway station", "VN", 10.7823, 106.6771, "saigon station", "ga sai gon"),
  s("Bangkok Krung Thep Aphiwat", "TH", 13.8046, 100.5407, "krung thep aphiwat", "bang sue grand"),
  s("Hua Lamphong", "TH", 13.7392, 100.5168, "hua lamphong"),
  s("KL Sentral", "MY", 3.1337, 101.6865, "kl sentral"),
  // Australia
  s("Sydney Central Station", "AU", -33.8832, 151.2065, "sydney central"),
  s("Melbourne Southern Cross", "AU", -37.8183, 144.9527, "southern cross"),
];

const flat = (t: string): string => ` ${t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

/**
 * The station a name means, or null. The full name or an alias has to appear as whole words; with `near`, a match
 * further than 150 km from it is somebody else's "Central" and is not taken.
 */
export function findStation(name: string | null | undefined, near?: Point | null): Station | null {
  const q = flat(name ?? "");
  if (q.trim().length < 3) return null;
  let best: { st: Station; score: number } | null = null;
  for (const st of STATIONS) {
    const keys = [st.name, ...st.aliases].map(flat);
    const hit = keys.filter((k) => q.includes(k)).sort((a, b) => b.length - a.length)[0];
    if (!hit) continue;
    if (near && distanceKm(near, st) > 150) continue;
    if (best === null || hit.length > best.score) best = { st, score: hit.length };
  }
  return best?.st ?? null;
}

/** Stations within `maxKm` of a point, nearest first (for "which station serves this base"). */
export function stationsNear(point: Point, maxKm = 60): (Station & { km: number })[] {
  return STATIONS.map((st) => ({ ...st, km: distanceKm(point, st) })).filter((x) => x.km <= maxKm).sort((a, b) => a.km - b.km);
}
