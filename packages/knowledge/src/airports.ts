/**
 * Built-in table of major airports: IATA -> city, ISO country, coordinates and standard UTC offset (hours, no DST).
 * Coordinates come from the public-domain OurAirports dataset. Used for distance checks, flight sanity rules,
 * origin resolution, the map's flight path and demo data. Within a city the first airport listed is its main one.
 */
export interface Airport { city: string; country: string; lat: number; lng: number; tz: number }

const a = (city: string, country: string, lat: number, lng: number, tz: number): Airport => ({ city, country, lat, lng, tz });

export const AIRPORTS: Record<string, Airport> = {
  // North America: United States
  JFK: a("New York", "US", 40.6394, -73.7793, -5),
  EWR: a("Newark", "US", 40.6894, -74.1705, -5),
  LGA: a("New York", "US", 40.7772, -73.8726, -5),
  BOS: a("Boston", "US", 42.362, -71.0079, -5),
  PHL: a("Philadelphia", "US", 39.8719, -75.2411, -5),
  IAD: a("Washington", "US", 38.9445, -77.4558, -5),
  DCA: a("Washington", "US", 38.8521, -77.0377, -5),
  BWI: a("Baltimore", "US", 39.1754, -76.6683, -5),
  ATL: a("Atlanta", "US", 33.6367, -84.4281, -5),
  MIA: a("Miami", "US", 25.796, -80.2898, -5),
  FLL: a("Fort Lauderdale", "US", 26.0726, -80.1527, -5),
  MCO: a("Orlando", "US", 28.4294, -81.309, -5),
  TPA: a("Tampa", "US", 27.9755, -82.5332, -5),
  RSW: a("Fort Myers", "US", 26.5347, -81.7528, -5),
  JAX: a("Jacksonville", "US", 30.4925, -81.6878, -5),
  CLT: a("Charlotte", "US", 35.214, -80.9431, -5),
  RDU: a("Raleigh", "US", 35.8787, -78.7873, -5),
  CHS: a("Charleston", "US", 32.8962, -80.0382, -5),
  SAV: a("Savannah", "US", 32.1266, -81.2, -5),
  ORD: a("Chicago", "US", 41.9786, -87.9048, -6),
  MDW: a("Chicago", "US", 41.786, -87.7524, -6),
  DTW: a("Detroit", "US", 42.2138, -83.3538, -5),
  CLE: a("Cleveland", "US", 41.4117, -81.8498, -5),
  CMH: a("Columbus", "US", 39.998, -82.8919, -5),
  CVG: a("Cincinnati", "US", 39.0488, -84.6678, -5),
  IND: a("Indianapolis", "US", 39.7173, -86.2944, -5),
  PIT: a("Pittsburgh", "US", 40.4915, -80.2329, -5),
  BUF: a("Buffalo", "US", 42.9405, -78.7322, -5),
  BDL: a("Hartford", "US", 41.9386, -72.688, -5),
  MSP: a("Minneapolis", "US", 44.8801, -93.2217, -6),
  MKE: a("Milwaukee", "US", 42.9472, -87.8966, -6),
  STL: a("St. Louis", "US", 38.7487, -90.37, -6),
  MCI: a("Kansas City", "US", 39.3017, -94.7139, -6),
  OMA: a("Omaha", "US", 41.3032, -95.8941, -6),
  BNA: a("Nashville", "US", 36.1245, -86.6782, -6),
  MEM: a("Memphis", "US", 35.0438, -89.9763, -6),
  MSY: a("New Orleans", "US", 29.9934, -90.2647, -6),
  DFW: a("Dallas", "US", 32.8968, -97.038, -6),
  DAL: a("Dallas", "US", 32.8448, -96.8477, -6),
  IAH: a("Houston", "US", 29.9844, -95.3414, -6),
  HOU: a("Houston", "US", 29.6453, -95.2768, -6),
  AUS: a("Austin", "US", 30.1975, -97.662, -6),
  SAT: a("San Antonio", "US", 29.5337, -98.4698, -6),
  DEN: a("Denver", "US", 39.86, -104.6738, -7),
  SLC: a("Salt Lake City", "US", 40.7889, -111.9799, -7),
  ABQ: a("Albuquerque", "US", 35.04, -106.6089, -7),
  BOI: a("Boise", "US", 43.5644, -116.223, -7),
  PHX: a("Phoenix", "US", 33.4353, -112.0059, -7),
  LAS: a("Las Vegas", "US", 36.0834, -115.1518, -8),
  RNO: a("Reno", "US", 39.4991, -119.768, -8),
  LAX: a("Los Angeles", "US", 33.9425, -118.408, -8),
  BUR: a("Burbank", "US", 34.2028, -118.3581, -8),
  SNA: a("Santa Ana", "US", 33.6751, -117.8693, -8),
  SAN: a("San Diego", "US", 32.7336, -117.19, -8),
  SFO: a("San Francisco", "US", 37.6198, -122.3748, -8),
  OAK: a("Oakland", "US", 37.7201, -122.2212, -8),
  SJC: a("San Jose", "US", 37.3625, -121.9292, -8),
  SMF: a("Sacramento", "US", 38.6954, -121.591, -8),
  SEA: a("Seattle", "US", 47.4479, -122.3103, -8),
  PDX: a("Portland", "US", 45.5887, -122.598, -8),
  ANC: a("Anchorage", "US", 61.179, -149.9926, -9),
  HNL: a("Honolulu", "US", 21.3184, -157.9257, -10),
  OGG: a("Maui", "US", 20.8963, -156.4318, -10),
  KOA: a("Kona", "US", 19.7388, -156.0456, -10),
  LIH: a("Kauai", "US", 21.9744, -159.3371, -10),
  SJU: a("San Juan", "PR", 18.4394, -66.0018, -4),
  // Canada
  YYZ: a("Toronto", "CA", 43.6759, -79.6294, -5),
  YVR: a("Vancouver", "CA", 49.1939, -123.184, -8),
  YUL: a("Montreal", "CA", 45.4678, -73.7423, -5),
  YYC: a("Calgary", "CA", 51.1188, -114.0099, -7),
  YEG: a("Edmonton", "CA", 53.3097, -113.58, -7),
  YOW: a("Ottawa", "CA", 45.3225, -75.6692, -5),
  YHZ: a("Halifax", "CA", 44.8808, -63.5086, -4),
  YWG: a("Winnipeg", "CA", 49.91, -97.2399, -6),
  YQB: a("Quebec City", "CA", 46.7911, -71.3933, -5),
  // Mexico, Central America, Caribbean
  MEX: a("Mexico City", "MX", 19.4358, -99.0703, -6),
  CUN: a("Cancun", "MX", 21.0408, -86.8735, -5),
  GDL: a("Guadalajara", "MX", 20.5233, -103.3101, -6),
  MTY: a("Monterrey", "MX", 25.7785, -100.107, -6),
  SJD: a("Los Cabos", "MX", 23.1519, -109.7207, -7),
  PVR: a("Puerto Vallarta", "MX", 20.6799, -105.2544, -6),
  OAX: a("Oaxaca", "MX", 16.9988, -96.7261, -6),
  HAV: a("Havana", "CU", 22.9892, -82.4091, -5),
  PUJ: a("Punta Cana", "DO", 18.5671, -68.3646, -4),
  SDQ: a("Santo Domingo", "DO", 18.4297, -69.6689, -4),
  MBJ: a("Montego Bay", "JM", 18.5034, -77.9132, -5),
  KIN: a("Kingston", "JM", 17.9357, -76.7875, -5),
  NAS: a("Nassau", "BS", 25.039, -77.4662, -5),
  AUA: a("Aruba", "AW", 12.5011, -70.0143, -4),
  CUR: a("Curacao", "CW", 12.1889, -68.9598, -4),
  BGI: a("Barbados", "BB", 13.0747, -59.491, -4),
  SXM: a("St. Maarten", "SX", 18.041, -63.1089, -4),
  UVF: a("St. Lucia", "LC", 13.7332, -60.9526, -4),
  GCM: a("Grand Cayman", "KY", 19.2928, -81.3577, -5),
  BDA: a("Bermuda", "BM", 32.3638, -64.6782, -4),
  SJO: a("San Jose", "CR", 9.9939, -84.2088, -6),
  LIR: a("Liberia", "CR", 10.5933, -85.5444, -6),
  PTY: a("Panama City", "PA", 9.0714, -79.3835, -5),
  GUA: a("Guatemala City", "GT", 14.5829, -90.5275, -6),
  BZE: a("Belize City", "BZ", 17.54, -88.3036, -6),
  SAL: a("San Salvador", "SV", 13.4445, -89.0558, -6),
  // South America
  GRU: a("Sao Paulo", "BR", -23.4313, -46.47, -3),
  GIG: a("Rio de Janeiro", "BR", -22.81, -43.2506, -3),
  BSB: a("Brasilia", "BR", -15.8692, -47.9208, -3),
  SSA: a("Salvador", "BR", -12.9086, -38.3225, -3),
  REC: a("Recife", "BR", -8.1275, -34.923, -3),
  FLN: a("Florianopolis", "BR", -27.6703, -48.5525, -3),
  IGU: a("Foz do Iguacu", "BR", -25.5942, -54.4894, -3),
  EZE: a("Buenos Aires", "AR", -34.8222, -58.5358, -3),
  AEP: a("Buenos Aires", "AR", -34.5594, -58.4155, -3),
  MDZ: a("Mendoza", "AR", -32.8317, -68.7929, -3),
  BRC: a("Bariloche", "AR", -41.1512, -71.1575, -3),
  USH: a("Ushuaia", "AR", -54.8433, -68.2958, -3),
  BOG: a("Bogota", "CO", 4.7016, -74.1469, -5),
  MDE: a("Medellin", "CO", 6.1645, -75.4231, -5),
  CTG: a("Cartagena", "CO", 10.4424, -75.513, -5),
  LIM: a("Lima", "PE", -12.0219, -77.1143, -5),
  CUZ: a("Cusco", "PE", -13.5357, -71.9388, -5),
  SCL: a("Santiago", "CL", -33.3903, -70.7947, -4),
  PUQ: a("Punta Arenas", "CL", -53.0026, -70.8546, -3),
  UIO: a("Quito", "EC", -0.1254, -78.3543, -5),
  GYE: a("Guayaquil", "EC", -2.1574, -79.8836, -5),
  MVD: a("Montevideo", "UY", -34.8356, -56.0265, -3),
  LPB: a("La Paz", "BO", -16.5103, -68.1894, -4),
  CCS: a("Caracas", "VE", 10.6022, -66.9912, -4),
  ASU: a("Asuncion", "PY", -25.2402, -57.5192, -3),
  // Europe: UK and Ireland
  LHR: a("London", "GB", 51.4707, -0.4599, 0),
  LGW: a("London", "GB", 51.1487, -0.1857, 0),
  STN: a("London", "GB", 51.885, 0.235, 0),
  LTN: a("London", "GB", 51.8747, -0.3683, 0),
  LCY: a("London", "GB", 51.5053, 0.0553, 0),
  MAN: a("Manchester", "GB", 53.3494, -2.2795, 0),
  EDI: a("Edinburgh", "GB", 55.9501, -3.3723, 0),
  GLA: a("Glasgow", "GB", 55.8719, -4.4331, 0),
  BHX: a("Birmingham", "GB", 52.4539, -1.748, 0),
  BRS: a("Bristol", "GB", 51.3823, -2.7165, 0),
  DUB: a("Dublin", "IE", 53.4287, -6.2621, 0),
  // Europe: west and central
  CDG: a("Paris", "FR", 49.009, 2.5541, 1),
  ORY: a("Paris", "FR", 48.7295, 2.359, 1),
  NCE: a("Nice", "FR", 43.6584, 7.2159, 1),
  LYS: a("Lyon", "FR", 45.726, 5.0901, 1),
  MRS: a("Marseille", "FR", 43.4381, 5.2125, 1),
  TLS: a("Toulouse", "FR", 43.6291, 1.3638, 1),
  BOD: a("Bordeaux", "FR", 44.8287, -0.7154, 1),
  AMS: a("Amsterdam", "NL", 52.3086, 4.7639, 1),
  BRU: a("Brussels", "BE", 50.9014, 4.4844, 1),
  LUX: a("Luxembourg", "LU", 49.6268, 6.2121, 1),
  FRA: a("Frankfurt", "DE", 50.0267, 8.5584, 1),
  MUC: a("Munich", "DE", 48.3538, 11.7861, 1),
  BER: a("Berlin", "DE", 52.3617, 13.5023, 1),
  HAM: a("Hamburg", "DE", 53.6304, 9.9882, 1),
  DUS: a("Dusseldorf", "DE", 51.2895, 6.7668, 1),
  CGN: a("Cologne", "DE", 50.8659, 7.1427, 1),
  STR: a("Stuttgart", "DE", 48.6899, 9.222, 1),
  ZRH: a("Zurich", "CH", 47.4581, 8.5481, 1),
  GVA: a("Geneva", "CH", 46.2381, 6.109, 1),
  BSL: a("Basel", "FR", 47.6007, 7.5211, 1),
  VIE: a("Vienna", "AT", 48.1103, 16.5697, 1),
  SZG: a("Salzburg", "AT", 47.7933, 13.0043, 1),
  INN: a("Innsbruck", "AT", 47.2602, 11.344, 1),
  PRG: a("Prague", "CZ", 50.1009, 14.2599, 1),
  BUD: a("Budapest", "HU", 47.4302, 19.2624, 1),
  WAW: a("Warsaw", "PL", 52.1657, 20.9671, 1),
  KRK: a("Krakow", "PL", 50.0777, 19.7848, 1),
  // Europe: Iberia
  MAD: a("Madrid", "ES", 40.4934, -3.5722, 1),
  BCN: a("Barcelona", "ES", 41.2971, 2.0785, 1),
  AGP: a("Malaga", "ES", 36.6782, -4.5002, 1),
  SVQ: a("Seville", "ES", 37.418, -5.8931, 1),
  VLC: a("Valencia", "ES", 39.4892, -0.481, 1),
  BIO: a("Bilbao", "ES", 43.3011, -2.9106, 1),
  PMI: a("Palma de Mallorca", "ES", 39.5517, 2.7388, 1),
  IBZ: a("Ibiza", "ES", 38.8729, 1.3731, 1),
  TFS: a("Tenerife", "ES", 28.0445, -16.5725, 0),
  LPA: a("Gran Canaria", "ES", 27.9319, -15.3866, 0),
  LIS: a("Lisbon", "PT", 38.7813, -9.1359, 0),
  OPO: a("Porto", "PT", 41.2481, -8.6814, 0),
  FAO: a("Faro", "PT", 37.0159, -7.9709, 0),
  FNC: a("Madeira", "PT", 32.6978, -16.7746, 0),
  PDL: a("Ponta Delgada", "PT", 37.7412, -25.6979, -1),
  // Europe: Italy, Greece, Turkey, Balkans
  FCO: a("Rome", "IT", 41.8045, 12.252, 1),
  MXP: a("Milan", "IT", 45.6306, 8.7281, 1),
  LIN: a("Milan", "IT", 45.4451, 9.2767, 1),
  VCE: a("Venice", "IT", 45.5053, 12.3519, 1),
  FLR: a("Florence", "IT", 43.8086, 11.2028, 1),
  PSA: a("Pisa", "IT", 43.6839, 10.3927, 1),
  BLQ: a("Bologna", "IT", 44.5354, 11.2887, 1),
  NAP: a("Naples", "IT", 40.886, 14.2908, 1),
  CTA: a("Catania", "IT", 37.4668, 15.0664, 1),
  PMO: a("Palermo", "IT", 38.176, 13.091, 1),
  MLA: a("Malta", "MT", 35.8459, 14.4915, 1),
  ATH: a("Athens", "GR", 37.9364, 23.9445, 2),
  SKG: a("Thessaloniki", "GR", 40.5193, 22.97, 2),
  JTR: a("Santorini", "GR", 36.4, 25.4786, 2),
  JMK: a("Mykonos", "GR", 37.4351, 25.3481, 2),
  HER: a("Heraklion", "GR", 35.3397, 25.1803, 2),
  CFU: a("Corfu", "GR", 39.6014, 19.9122, 2),
  RHO: a("Rhodes", "GR", 36.4054, 28.0862, 2),
  LCA: a("Larnaca", "CY", 34.8751, 33.6249, 2),
  IST: a("Istanbul", "TR", 41.2749, 28.7321, 3),
  SAW: a("Istanbul", "TR", 40.8986, 29.3092, 3),
  AYT: a("Antalya", "TR", 36.8987, 30.8005, 3),
  ADB: a("Izmir", "TR", 38.2924, 27.157, 3),
  ASR: a("Kayseri", "TR", 38.7704, 35.4954, 3),
  ZAG: a("Zagreb", "HR", 45.7429, 16.0688, 1),
  DBV: a("Dubrovnik", "HR", 42.5622, 18.2655, 1),
  SPU: a("Split", "HR", 43.5389, 16.298, 1),
  LJU: a("Ljubljana", "SI", 46.2237, 14.4576, 1),
  BEG: a("Belgrade", "RS", 44.8184, 20.3091, 1),
  SJJ: a("Sarajevo", "BA", 43.8246, 18.3315, 1),
  TIA: a("Tirana", "AL", 41.4147, 19.7206, 1),
  TIV: a("Tivat", "ME", 42.4047, 18.7233, 1),
  OTP: a("Bucharest", "RO", 44.5718, 26.1033, 2),
  SOF: a("Sofia", "BG", 42.6964, 23.4177, 2),
  // Europe: north and east
  CPH: a("Copenhagen", "DK", 55.6179, 12.656, 1),
  ARN: a("Stockholm", "SE", 59.6485, 17.9288, 1),
  GOT: a("Gothenburg", "SE", 57.6628, 12.2798, 1),
  OSL: a("Oslo", "NO", 60.1939, 11.1004, 1),
  BGO: a("Bergen", "NO", 60.2934, 5.2181, 1),
  TOS: a("Tromso", "NO", 69.6833, 18.9189, 1),
  HEL: a("Helsinki", "FI", 60.3184, 24.9633, 2),
  KEF: a("Reykjavik", "IS", 63.985, -22.6056, 0),
  RIX: a("Riga", "LV", 56.9208, 23.9707, 2),
  TLL: a("Tallinn", "EE", 59.4132, 24.8326, 2),
  VNO: a("Vilnius", "LT", 54.6341, 25.2858, 2),
  KBP: a("Kyiv", "UA", 50.345, 30.8947, 2),
  SVO: a("Moscow", "RU", 55.9775, 37.3867, 3),
  LED: a("St. Petersburg", "RU", 59.8003, 30.2625, 3),
  TBS: a("Tbilisi", "GE", 41.6692, 44.9547, 4),
  EVN: a("Yerevan", "AM", 40.1489, 44.3979, 4),
  GYD: a("Baku", "AZ", 40.4728, 50.0509, 4),
  // Middle East
  DXB: a("Dubai", "AE", 25.2498, 55.371, 4),
  AUH: a("Abu Dhabi", "AE", 24.441, 54.6492, 4),
  SHJ: a("Sharjah", "AE", 25.3286, 55.5172, 4),
  DOH: a("Doha", "QA", 25.2731, 51.6081, 3),
  BAH: a("Bahrain", "BH", 26.2673, 50.6376, 3),
  KWI: a("Kuwait City", "KW", 29.2245, 47.9698, 3),
  MCT: a("Muscat", "OM", 23.6002, 58.2853, 4),
  RUH: a("Riyadh", "SA", 24.9576, 46.6988, 3),
  JED: a("Jeddah", "SA", 21.6802, 39.1574, 3),
  MED: a("Medina", "SA", 24.5534, 39.7051, 3),
  AMM: a("Amman", "JO", 31.7226, 35.9932, 3),
  TLV: a("Tel Aviv", "IL", 32.0114, 34.8867, 2),
  BEY: a("Beirut", "LB", 33.8198, 35.4874, 2),
  IKA: a("Tehran", "IR", 35.4161, 51.1522, 3.5),
  // Africa
  CAI: a("Cairo", "EG", 30.1115, 31.3967, 2),
  HRG: a("Hurghada", "EG", 27.1768, 33.7967, 2),
  SSH: a("Sharm El Sheikh", "EG", 27.9773, 34.3947, 2),
  LXR: a("Luxor", "EG", 25.671, 32.7064, 2),
  CMN: a("Casablanca", "MA", 33.3675, -7.59, 1),
  RAK: a("Marrakech", "MA", 31.6048, -8.0358, 1),
  FEZ: a("Fes", "MA", 33.9273, -4.978, 1),
  TNG: a("Tangier", "MA", 35.7317, -5.9215, 1),
  TUN: a("Tunis", "TN", 36.851, 10.2272, 1),
  ALG: a("Algiers", "DZ", 36.6939, 3.2145, 1),
  JNB: a("Johannesburg", "ZA", -26.1401, 28.2468, 2),
  CPT: a("Cape Town", "ZA", -33.974, 18.6043, 2),
  DUR: a("Durban", "ZA", -29.6134, 31.1179, 2),
  NBO: a("Nairobi", "KE", -1.3189, 36.9282, 3),
  MBA: a("Mombasa", "KE", -4.0348, 39.5942, 3),
  ADD: a("Addis Ababa", "ET", 8.9779, 38.7993, 3),
  DAR: a("Dar es Salaam", "TZ", -6.8735, 39.2073, 3),
  ZNZ: a("Zanzibar", "TZ", -6.222, 39.2249, 3),
  JRO: a("Kilimanjaro", "TZ", -3.427, 37.0735, 3),
  EBB: a("Entebbe", "UG", 0.0424, 32.4435, 3),
  KGL: a("Kigali", "RW", -1.9686, 30.1395, 2),
  LOS: a("Lagos", "NG", 6.5774, 3.3212, 1),
  ABV: a("Abuja", "NG", 9.0068, 7.2632, 1),
  ACC: a("Accra", "GH", 5.6052, -0.1668, 0),
  DSS: a("Dakar", "SN", 14.6709, -17.0728, 0),
  ABJ: a("Abidjan", "CI", 5.2614, -3.9263, 0),
  MRU: a("Mauritius", "MU", -20.4302, 57.6836, 4),
  SEZ: a("Seychelles", "SC", -4.6743, 55.5218, 4),
  TNR: a("Antananarivo", "MG", -18.7969, 47.4788, 3),
  WDH: a("Windhoek", "NA", -22.4799, 17.4709, 2),
  VFA: a("Victoria Falls", "ZW", -18.0974, 25.8369, 2),
  LUN: a("Lusaka", "ZM", -15.3308, 28.4527, 2),
  HRE: a("Harare", "ZW", -17.9318, 31.0928, 2),
  MPM: a("Maputo", "MZ", -25.9208, 32.5726, 2),
  // South Asia
  DEL: a("Delhi", "IN", 28.5556, 77.0952, 5.5),
  BOM: a("Mumbai", "IN", 19.0887, 72.8679, 5.5),
  BLR: a("Bengaluru", "IN", 13.1979, 77.7063, 5.5),
  MAA: a("Chennai", "IN", 12.99, 80.1693, 5.5),
  HYD: a("Hyderabad", "IN", 17.2313, 78.4299, 5.5),
  CCU: a("Kolkata", "IN", 22.654, 88.4476, 5.5),
  AMD: a("Ahmedabad", "IN", 23.0772, 72.6347, 5.5),
  PNQ: a("Pune", "IN", 18.5821, 73.9197, 5.5),
  GOI: a("Goa", "IN", 15.3801, 73.8333, 5.5),
  GOX: a("Goa", "IN", 15.7443, 73.8606, 5.5),
  COK: a("Kochi", "IN", 10.151, 76.4008, 5.5),
  TRV: a("Thiruvananthapuram", "IN", 8.4819, 76.92, 5.5),
  JAI: a("Jaipur", "IN", 26.8242, 75.8122, 5.5),
  UDR: a("Udaipur", "IN", 24.6177, 73.8961, 5.5),
  LKO: a("Lucknow", "IN", 26.7606, 80.8893, 5.5),
  VNS: a("Varanasi", "IN", 25.4522, 82.8625, 5.5),
  ATQ: a("Amritsar", "IN", 31.7096, 74.7973, 5.5),
  IXC: a("Chandigarh", "IN", 30.6735, 76.7885, 5.5),
  SXR: a("Srinagar", "IN", 33.9871, 74.7742, 5.5),
  GAU: a("Guwahati", "IN", 26.1067, 91.5852, 5.5),
  IXB: a("Bagdogra", "IN", 26.6812, 88.3286, 5.5),
  CMB: a("Colombo", "LK", 7.1808, 79.8841, 5.5),
  KTM: a("Kathmandu", "NP", 27.6966, 85.3591, 5.75),
  PBH: a("Paro", "BT", 27.4032, 89.4246, 6),
  DAC: a("Dhaka", "BD", 23.8433, 90.3978, 6),
  MLE: a("Male", "MV", 4.1918, 73.5291, 5),
  ISB: a("Islamabad", "PK", 33.549, 72.8257, 5),
  KHI: a("Karachi", "PK", 24.9065, 67.1608, 5),
  LHE: a("Lahore", "PK", 31.5216, 74.4036, 5),
  // Southeast Asia
  SIN: a("Singapore", "SG", 1.3502, 103.994, 8),
  KUL: a("Kuala Lumpur", "MY", 2.7456, 101.71, 8),
  PEN: a("Penang", "MY", 5.2963, 100.2762, 8),
  LGK: a("Langkawi", "MY", 6.3297, 99.7287, 8),
  BKI: a("Kota Kinabalu", "MY", 5.9327, 116.0493, 8),
  KCH: a("Kuching", "MY", 1.4874, 110.3529, 8),
  BKK: a("Bangkok", "TH", 13.6811, 100.747, 7),
  DMK: a("Bangkok", "TH", 13.9126, 100.607, 7),
  HKT: a("Phuket", "TH", 8.1133, 98.3174, 7),
  CNX: a("Chiang Mai", "TH", 18.7668, 98.9626, 7),
  USM: a("Koh Samui", "TH", 9.5478, 100.062, 7),
  KBV: a("Krabi", "TH", 8.0956, 98.989, 7),
  HAN: a("Hanoi", "VN", 21.2212, 105.807, 7),
  DAD: a("Da Nang", "VN", 16.0439, 108.199, 7),
  SGN: a("Ho Chi Minh City", "VN", 10.8188, 106.652, 7),
  PQC: a("Phu Quoc", "VN", 10.1698, 103.9935, 7),
  CXR: a("Nha Trang", "VN", 11.9982, 109.219, 7),
  HUI: a("Hue", "VN", 16.4006, 107.7041, 7),
  DLI: a("Da Lat", "VN", 11.7506, 108.367, 7),
  HPH: a("Hai Phong", "VN", 20.8174, 106.7243, 7),
  VCA: a("Can Tho", "VN", 10.0834, 105.7094, 7),
  PNH: a("Phnom Penh", "KH", 11.5472, 104.8447, 7),
  SAI: a("Siem Reap", "KH", 13.3697, 104.2238, 7),
  VTE: a("Vientiane", "LA", 17.9851, 102.5667, 7),
  LPQ: a("Luang Prabang", "LA", 19.9043, 102.1672, 7),
  RGN: a("Yangon", "MM", 16.9073, 96.1332, 6.5),
  DPS: a("Bali", "ID", -8.7484, 115.1671, 8),
  CGK: a("Jakarta", "ID", -6.1256, 106.656, 7),
  SUB: a("Surabaya", "ID", -7.3798, 112.787, 7),
  YIA: a("Yogyakarta", "ID", -7.9053, 110.0573, 7),
  LOP: a("Lombok", "ID", -8.76, 116.2782, 8),
  MNL: a("Manila", "PH", 14.5086, 121.02, 8),
  CEB: a("Cebu", "PH", 10.3093, 123.9797, 8),
  MPH: a("Boracay", "PH", 11.9245, 121.954, 8),
  PPS: a("Puerto Princesa", "PH", 9.742, 118.7591, 8),
  BWN: a("Bandar Seri Begawan", "BN", 4.9442, 114.928, 8),
  // East and Central Asia
  HKG: a("Hong Kong", "HK", 22.3118, 113.9149, 8),
  MFM: a("Macau", "MO", 22.1496, 113.592, 8),
  TPE: a("Taipei", "TW", 25.0777, 121.233, 8),
  KHH: a("Kaohsiung", "TW", 22.5771, 120.35, 8),
  ICN: a("Seoul", "KR", 37.4691, 126.451, 9),
  GMP: a("Seoul", "KR", 37.5583, 126.791, 9),
  PUS: a("Busan", "KR", 35.1795, 128.938, 9),
  CJU: a("Jeju", "KR", 33.5121, 126.4925, 9),
  NRT: a("Tokyo", "JP", 35.7686, 140.3887, 9),
  HND: a("Tokyo", "JP", 35.5497, 139.787, 9),
  KIX: a("Osaka", "JP", 34.4273, 135.244, 9),
  ITM: a("Osaka", "JP", 34.7809, 135.4408, 9),
  NGO: a("Nagoya", "JP", 34.8584, 136.805, 9),
  FUK: a("Fukuoka", "JP", 33.5859, 130.451, 9),
  CTS: a("Sapporo", "JP", 42.7748, 141.6904, 9),
  OKA: a("Okinawa", "JP", 26.1924, 127.6398, 9),
  PEK: a("Beijing", "CN", 40.0773, 116.5967, 8),
  PKX: a("Beijing", "CN", 39.5013, 116.414, 8),
  PVG: a("Shanghai", "CN", 31.1434, 121.805, 8),
  SHA: a("Shanghai", "CN", 31.1981, 121.3343, 8),
  CAN: a("Guangzhou", "CN", 23.3924, 113.299, 8),
  SZX: a("Shenzhen", "CN", 22.6395, 113.8033, 8),
  CTU: a("Chengdu", "CN", 30.5583, 103.946, 8),
  XIY: a("Xi'an", "CN", 34.4422, 108.7624, 8),
  KMG: a("Kunming", "CN", 25.1103, 102.9367, 8),
  HGH: a("Hangzhou", "CN", 30.2361, 120.4289, 8),
  CKG: a("Chongqing", "CN", 29.7123, 106.6519, 8),
  XMN: a("Xiamen", "CN", 24.5439, 118.1275, 8),
  UBN: a("Ulaanbaatar", "MN", 47.6469, 106.8198, 8),
  TAS: a("Tashkent", "UZ", 41.2579, 69.2812, 5),
  ALA: a("Almaty", "KZ", 43.3543, 77.0428, 5),
  // Oceania
  SYD: a("Sydney", "AU", -33.9461, 151.177, 10),
  MEL: a("Melbourne", "AU", -37.6707, 144.8379, 10),
  BNE: a("Brisbane", "AU", -27.3842, 153.117, 10),
  PER: a("Perth", "AU", -31.9403, 115.967, 8),
  ADL: a("Adelaide", "AU", -34.9475, 138.5334, 9.5),
  CNS: a("Cairns", "AU", -16.8789, 145.7495, 10),
  OOL: a("Gold Coast", "AU", -28.166, 153.5066, 10),
  DRW: a("Darwin", "AU", -12.415, 130.8818, 9.5),
  HBA: a("Hobart", "AU", -42.837, 147.513, 10),
  CBR: a("Canberra", "AU", -35.3069, 149.195, 10),
  AKL: a("Auckland", "NZ", -37.012, 174.7863, 12),
  WLG: a("Wellington", "NZ", -41.3268, 174.8069, 12),
  CHC: a("Christchurch", "NZ", -43.489, 172.5321, 12),
  ZQN: a("Queenstown", "NZ", -45.0192, 168.7464, 12),
  NAN: a("Fiji", "FJ", -17.7618, 177.4378, 12),
  PPT: a("Tahiti", "PF", -17.5535, -149.6069, -10),
  RAR: a("Rarotonga", "CK", -21.2027, -159.806, -10),
  NOU: a("Noumea", "NC", -22.0146, 166.213, 11),
  POM: a("Port Moresby", "PG", -9.4434, 147.22, 10),
  GUM: a("Guam", "GU", 13.485, 144.7973, 10),
};

/** Airports that serve the same metro area and are interchangeable for a traveler. */
export const METRO_AIRPORTS: Record<string, string[]> = {
  NYC: ["JFK", "EWR", "LGA"],
  CHI: ["ORD", "MDW"],
  WAS: ["IAD", "DCA", "BWI"],
  MIA: ["MIA", "FLL"],
  DFW: ["DFW", "DAL"],
  HOU: ["IAH", "HOU"],
  GOA: ["GOI", "GOX"], // Dabolim and Mopa: one destination, two airports an hour and a half apart
  LAX: ["LAX", "BUR", "SNA"],
  SFO: ["SFO", "OAK", "SJC"],
  LON: ["LHR", "LGW", "STN", "LTN", "LCY"],
  PAR: ["CDG", "ORY"],
  MIL: ["MXP", "LIN"],
  IST: ["IST", "SAW"],
  DXB: ["DXB", "SHJ"],
  TYO: ["NRT", "HND"],
  OSA: ["KIX", "ITM"],
  SEL: ["ICN", "GMP"],
  BJS: ["PEK", "PKX"],
  SHA: ["PVG", "SHA"],
  BKK: ["BKK", "DMK"],
  BUE: ["EZE", "AEP"],
};

const METRO_OF = new Map<string, string[]>();
for (const group of Object.values(METRO_AIRPORTS)) for (const code of group) METRO_OF.set(code, group);

/** The airport itself plus its metro siblings ("JFK" -> JFK, EWR, LGA). */
export function metroAirports(iata: string): string[] {
  const code = iata.trim().toUpperCase();
  return METRO_OF.get(code) ?? [code];
}

export function sameMetro(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = a.trim().toUpperCase();
  const y = b.trim().toUpperCase();
  return x === y || metroAirports(x).includes(y);
}

export interface Point { lat: number; lng: number }

/** Great-circle distance in km. */
export function distanceKm(a: Point, b: Point): number {
  const rad = (d: number): number => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const airportOf = (iata: string | null | undefined): Airport | null => (iata ? AIRPORTS[iata.trim().toUpperCase()] ?? null : null);

/** Closest airport in the table to a point, or null when nothing lies within `maxKm`. */
export function nearestAirport(point: Point, maxKm = 300): { iata: string; km: number } | null {
  let best: { iata: string; km: number } | null = null;
  for (const [iata, ap] of Object.entries(AIRPORTS)) {
    const km = distanceKm(point, ap);
    if (km <= maxKm && (best === null || km < best.km)) best = { iata, km };
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Flight sanity rules (shared by the engine's validator, the Flight Scout's brief and the demo data)            */
/* ------------------------------------------------------------------ */

export const FLIGHT_RULES = {
  /** Block speed used for the nonstop estimate, plus fixed taxi, climb and descent time. */
  cruiseKmh: 800,
  overheadHours: 0.7,
  /** A leg may take the nonstop estimate plus this much per stop, plus general slack. */
  perStopHours: 4.5, // a 3–4 h layover is ordinary on long-haul connections
  slackHours: 2,
  /** Whatever the stops, never more than factor x nonstop + extra. */
  ceilingFactor: 2.2,
  ceilingExtraHours: 3,
  /** Faster than this share of the nonstop estimate is not a real flight. */
  floorFactor: 0.8,
  /** Below this great-circle distance a route is short haul: at most one stop and a looser detour limit. */
  shortHaulKm: 3000,
  detourShort: 1.6,
  detourLong: 1.35,
  maxStopsShort: 1,
  maxStops: 2,
  /** Believable round-trip fare per traveler, USD. */
  minFareUsd: 40,
  maxFareUsd: 15_000,
} as const;

export const nonstopHours = (km: number): number => km / FLIGHT_RULES.cruiseKmh + FLIGHT_RULES.overheadHours;

/** Believable total duration (hours, layovers included) for one direction with `stops` connections. */
export function durationBand(km: number, stops: number): { min: number; max: number; nonstop: number } {
  const nonstop = nonstopHours(km);
  const byStops = nonstop + FLIGHT_RULES.perStopHours * Math.max(0, stops) + FLIGHT_RULES.slackHours;
  const ceiling = FLIGHT_RULES.ceilingFactor * nonstop + FLIGHT_RULES.ceilingExtraHours;
  return { min: FLIGHT_RULES.floorFactor * nonstop, max: Math.min(byStops, ceiling), nonstop };
}

export const maxStopsFor = (km: number | null): number => (km !== null && km < FLIGHT_RULES.shortHaulKm ? FLIGHT_RULES.maxStopsShort : FLIGHT_RULES.maxStops);
export const detourLimitFor = (km: number): number => (km < FLIGHT_RULES.shortHaulKm ? FLIGHT_RULES.detourShort : FLIGHT_RULES.detourLong);

/** (origin -> via -> destination) / (origin -> destination). 1 = exactly on the way. */
export function detourRatio(origin: Point, via: Point, destination: Point): number {
  const direct = distanceKm(origin, destination);
  if (direct < 1) return Number.POSITIVE_INFINITY;
  return (distanceKm(origin, via) + distanceKm(via, destination)) / direct;
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** The numbers a flight between two points has to respect, or null when either end is unknown. */
export function flightFacts(origin: Point | null, destination: Point | null): { km: number; nonstopHours: number; maxStops: number; maxHoursByStops: number[]; minHours: number; detourLimit: number } | null {
  if (!origin || !destination) return null;
  const km = distanceKm(origin, destination);
  if (km < 50) return null;
  const maxStops = maxStopsFor(km);
  return {
    km: Math.round(km), nonstopHours: r1(nonstopHours(km)), maxStops,
    maxHoursByStops: Array.from({ length: maxStops + 1 }, (_, stops) => r1(durationBand(km, stops).max)),
    minHours: r1(durationBand(km, 0).min), detourLimit: detourLimitFor(km),
  };
}

/** Marks lines the engine adds to the Flight Scout's constraints: route facts and rules, not traveler wishes. */
export const ROUTE_CHECK_PREFIX = "Route check:";

/** Road transfer between an airport and a stay when no routing data is available: 35 km/h door to door plus 15 min, never under 20 min. */
export function airportTransferMinutes(airport: Point, stay: Point): number {
  return Math.max(20, Math.round((distanceKm(airport, stay) / 35) * 60 + 15));
}
