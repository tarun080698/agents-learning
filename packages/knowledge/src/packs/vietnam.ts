import { DestinationPack, type Source, type Trait } from "@trip/protocol";
import type { z } from "zod";
import photos from "./vietnam.photos.json";

/**
 * Vietnam destination pack.
 *
 * Facts are sourced per group (see `sources` on each experience and the pack-level list). Prices are USD estimates
 * converted from posted VND prices and carry freshness "estimate". Where a fact was not certain it is left null.
 * Base coordinates are the point a visitor would call the centre (Hoi An's Old Town, Da Nang's Han riverfront), because
 * walk times and stay ranking are measured from them.
 * Photos are resolved separately (scripts/resolve-photos.ts) into vietnam.photos.json and merged at load.
 */

type PackInput = z.input<typeof DestinationPack>;
type ActivityInput = PackInput["experiences"][number];
type Tags = Partial<Record<Trait, number>>;

export const VIETNAM_BUILT_AT = "2026-11-20T00:00:00.000Z";

const src = (url: string, title: string): Source => ({ url, title, retrievedAt: VIETNAM_BUILT_AT });

const S = {
  vnTravel: src("https://vietnam.travel/", "Vietnam National Authority of Tourism (official)"),
  wvVietnam: src("https://en.wikivoyage.org/wiki/Vietnam", "Vietnam travel guide (Wikivoyage)"),
  climate: src("https://en.wikipedia.org/wiki/Climate_of_Vietnam", "Climate of Vietnam (Wikipedia)"),
  holidays: src("https://en.wikipedia.org/wiki/Public_holidays_in_Vietnam", "Public holidays in Vietnam (Wikipedia)"),
  tet: src("https://en.wikipedia.org/wiki/T%E1%BA%BFt", "Tết, Vietnamese Lunar New Year (Wikipedia)"),
  cuisine: src("https://en.wikipedia.org/wiki/Vietnamese_cuisine", "Vietnamese cuisine (Wikipedia)"),
  evisa: src("https://evisa.gov.vn/", "Vietnam National Electronic Visa portal (official)"),
  rail: src("https://dsvn.vn/", "Vietnam Railways (official)"),
  wvHoiAn: src("https://en.wikivoyage.org/wiki/Hoi_An", "Hoi An travel guide (Wikivoyage)"),
  unescoHoiAn: src("https://whc.unesco.org/en/list/948/", "Hoi An Ancient Town (UNESCO World Heritage Centre)"),
  hoiAnOfficial: src("https://hoianworldheritage.org.vn/", "Hoi An World Heritage (official)"),
  unescoMySon: src("https://whc.unesco.org/en/list/949/", "My Son Sanctuary (UNESCO World Heritage Centre)"),
  wpMySon: src("https://en.wikipedia.org/wiki/M%E1%BB%B9_S%C6%A1n", "Mỹ Sơn (Wikipedia)"),
  wvDaNang: src("https://en.wikivoyage.org/wiki/Da_Nang", "Da Nang travel guide (Wikivoyage)"),
  daNangOfficial: src("https://danangfantasticity.com/en", "Da Nang Tourism portal (official)"),
  wpDragonBridge: src("https://en.wikipedia.org/wiki/Dragon_Bridge_(Da_Nang)", "Dragon Bridge, Da Nang (Wikipedia)"),
  wpMarble: src("https://en.wikipedia.org/wiki/Marble_Mountains_(Vietnam)", "Marble Mountains, Vietnam (Wikipedia)"),
  wpCham: src("https://en.wikipedia.org/wiki/Museum_of_Cham_Sculpture", "Museum of Cham Sculpture (Wikipedia)"),
  wpBaNa: src("https://en.wikipedia.org/wiki/Golden_Bridge_(Vietnam)", "Golden Bridge, Ba Na Hills (Wikipedia)"),
  wpHaiVan: src("https://en.wikipedia.org/wiki/Hai_Van_Pass", "Hai Van Pass (Wikipedia)"),
  wvHue: src("https://en.wikivoyage.org/wiki/Hue", "Hue travel guide (Wikivoyage)"),
  unescoHue: src("https://whc.unesco.org/en/list/678/", "Complex of Hué Monuments (UNESCO World Heritage Centre)"),
  hueOfficial: src("https://hueworldheritage.org.vn/", "Hue Monuments Conservation Centre (official)"),
  wpHueCity: src("https://en.wikipedia.org/wiki/Imperial_City_of_Hu%E1%BA%BF", "Imperial City of Huế (Wikipedia)"),
  wpThienMu: src("https://en.wikipedia.org/wiki/Thi%C3%AAn_M%E1%BB%A5_Temple", "Thiên Mụ Temple (Wikipedia)"),
  wpKhaiDinh: src("https://en.wikipedia.org/wiki/Tomb_of_Kh%E1%BA%A3i_%C4%90%E1%BB%8Bnh", "Tomb of Khải Định (Wikipedia)"),
  wpTuDuc: src("https://en.wikipedia.org/wiki/Tomb_of_T%E1%BB%B1_%C4%90%E1%BB%A9c", "Tomb of Tự Đức (Wikipedia)"),
  wvHanoi: src("https://en.wikivoyage.org/wiki/Hanoi", "Hanoi travel guide (Wikivoyage)"),
  wpHoanKiem: src("https://en.wikipedia.org/wiki/Ho%C3%A0n_Ki%E1%BA%BFm_Lake", "Hoàn Kiếm Lake (Wikipedia)"),
  wpTempleLit: src("https://en.wikipedia.org/wiki/Temple_of_Literature,_Hanoi", "Temple of Literature, Hanoi (Wikipedia)"),
  wpMausoleum: src("https://en.wikipedia.org/wiki/Ho_Chi_Minh_Mausoleum", "Ho Chi Minh Mausoleum (Wikipedia)"),
  wpPuppets: src("https://en.wikipedia.org/wiki/Thang_Long_Water_Puppet_Theatre", "Thang Long Water Puppet Theatre (Wikipedia)"),
  wpEthnology: src("https://en.wikipedia.org/wiki/Vietnam_Museum_of_Ethnology", "Vietnam Museum of Ethnology (Wikipedia)"),
  wpHoaLo: src("https://en.wikipedia.org/wiki/H%E1%BB%8Fa_L%C3%B2_Prison", "Hỏa Lò Prison (Wikipedia)"),
  wpTranQuoc: src("https://en.wikipedia.org/wiki/Tr%E1%BA%A5n_Qu%E1%BB%91c_Pagoda", "Trấn Quốc Pagoda (Wikipedia)"),
  wvHaLong: src("https://en.wikivoyage.org/wiki/Ha_Long_Bay", "Ha Long Bay travel guide (Wikivoyage)"),
  unescoHaLong: src("https://whc.unesco.org/en/list/672/", "Ha Long Bay - Cat Ba Archipelago (UNESCO World Heritage Centre)"),
  wvNinhBinh: src("https://en.wikivoyage.org/wiki/Ninh_Binh", "Ninh Binh travel guide (Wikivoyage)"),
  unescoTrangAn: src("https://whc.unesco.org/en/list/1438/", "Trang An Landscape Complex (UNESCO World Heritage Centre)"),
  wpHoaLu: src("https://en.wikipedia.org/wiki/Hoa_L%C6%B0", "Hoa Lư ancient capital (Wikipedia)"),
  wpBaiDinh: src("https://en.wikipedia.org/wiki/B%C3%A1i_%C4%90%C3%ADnh_Temple", "Bái Đính Temple (Wikipedia)"),
  wvSapa: src("https://en.wikivoyage.org/wiki/Sa_Pa", "Sa Pa travel guide (Wikivoyage)"),
  wpFansipan: src("https://en.wikipedia.org/wiki/Fansipan", "Fansipan (Wikipedia)"),
  wvSaigon: src("https://en.wikivoyage.org/wiki/Ho_Chi_Minh_City", "Ho Chi Minh City travel guide (Wikivoyage)"),
  wpWarRemnants: src("https://en.wikipedia.org/wiki/War_Remnants_Museum", "War Remnants Museum (Wikipedia)"),
  wpPalace: src("https://en.wikipedia.org/wiki/Independence_Palace", "Independence Palace (Wikipedia)"),
  wpBenThanh: src("https://en.wikipedia.org/wiki/B%E1%BA%BFn_Th%C3%A0nh_Market", "Bến Thành Market (Wikipedia)"),
  wpCuChi: src("https://en.wikipedia.org/wiki/C%E1%BB%A7_Chi_tunnels", "Củ Chi tunnels (Wikipedia)"),
  wpPostOffice: src("https://en.wikipedia.org/wiki/Saigon_Central_Post_Office", "Saigon Central Post Office (Wikipedia)"),
  wpJade: src("https://en.wikipedia.org/wiki/Jade_Emperor_Pagoda", "Jade Emperor Pagoda (Wikipedia)"),
  wpThienHau: src("https://en.wikipedia.org/wiki/Thi%C3%AAn_H%E1%BA%ADu_Temple_(Ho_Chi_Minh_City)", "Thiên Hậu Temple, Ho Chi Minh City (Wikipedia)"),
  wvCanTho: src("https://en.wikivoyage.org/wiki/Can_Tho", "Can Tho travel guide (Wikivoyage)"),
  wpCaiRang: src("https://en.wikipedia.org/wiki/C%C3%A1i_R%C4%83ng_Floating_Market", "Cái Răng Floating Market (Wikipedia)"),
  wvPhuQuoc: src("https://en.wikivoyage.org/wiki/Phu_Quoc", "Phu Quoc travel guide (Wikivoyage)"),
  wpHonThom: src("https://en.wikipedia.org/wiki/H%C3%B2n_Th%C6%A1m_cable_car", "Hòn Thơm cable car (Wikipedia)"),
} as const;

const usd = (amount: number) => ({ amount, currency: "USD", basis: "per_person" as const, freshness: "estimate" as const, checkedAt: VIETNAM_BUILT_AT });

interface ActSpec {
  id: string; baseId: string; name: string; blurb: string; lat: number; lng: number; durationMin: number;
  bestTime?: ActivityInput["bestTime"]; openDays?: number[]; hours?: [string, string]; price?: number; needsBooking?: boolean;
  priority: number; energy: number; indoor?: boolean; tags: Tags; sources: Source[];
}
/** The named places inside the long and open-ended stops: what a walk passes, what a beach afternoon or a hill station holds. */
const WAYPOINTS: Record<string, { name: string; note: string }[]> = {
  "hoi-an-old-town-walk": [
    { name: "Japanese Covered Bridge", note: "The 400-year-old bridge at the west end; start here before the tour groups." },
    { name: "Tan Ky Old House", note: "A merchant family's house with flood marks on the wall; ten minutes inside." },
    { name: "Fujian (Phuc Kien) Assembly Hall", note: "The grandest of the Chinese halls, with incense coils hanging from the roof." },
    { name: "Bach Dang riverfront", note: "End on the river as the lanterns come on." },
  ],
  "an-bang-beach": [
    { name: "Soul Kitchen", note: "Loungers and shade for the price of a drink, right on the sand." },
    { name: "The Deck House", note: "A calmer stretch a few minutes north, good for a late-afternoon swim." },
  ],
  "hoi-an-countryside-cycle": [
    { name: "Tra Que vegetable village", note: "Ride the raised paths between the herb beds." },
    { name: "An Bang Beach", note: "The turnaround point: a coconut on the sand before riding back." },
  ],
  "my-son-sanctuary": [
    { name: "Tower groups B, C and D", note: "The best-preserved towers; see them first, before the heat." },
    { name: "Tower group G", note: "Restored brickwork on a small rise, usually empty." },
  ],
  "marble-mountains": [
    { name: "Thuy Son (Water Mountain)", note: "The one to climb: stone steps or the lift from gate 2." },
    { name: "Huyen Khong Cave", note: "A cathedral-sized cave lit from holes in the roof." },
    { name: "Linh Ung Pagoda", note: "The pagoda near the top, with views to the sea." },
  ],
  "ba-na-hills-golden-bridge": [
    { name: "Golden Bridge", note: "Go straight here from the cable car, before 9:30 if you can." },
    { name: "Le Jardin d'Amour", note: "Nine themed gardens on the way to the upper station." },
    { name: "French Village", note: "The mock-medieval square at the top; lunch is here." },
    { name: "Fantasy Park", note: "Indoor rides, useful when the cloud comes in." },
  ],
  "hai-van-pass": [
    { name: "Hai Van Gate (Hai Van Quan)", note: "The old brick gate and bunkers at the summit." },
    { name: "Lap An Lagoon", note: "Oyster farms and still water on the Lang Co side." },
    { name: "Lang Co Beach", note: "A long empty beach for a swim before turning back." },
  ],
  "hue-imperial-city": [
    { name: "Ngo Mon Gate", note: "The main gate; climb to the pavilion for the view down the axis." },
    { name: "Thai Hoa Palace", note: "The throne hall, with its lacquered columns." },
    { name: "The Mieu Temple and the Nine Dynastic Urns", note: "The quiet south-west corner most visitors skip." },
    { name: "Forbidden Purple City", note: "Mostly ruins and gardens now; allow time to wander." },
  ],
  "hanoi-old-quarter-walk": [
    { name: "Hang Ma Street", note: "Paper lanterns and votive goods, at its brightest before festivals." },
    { name: "Bach Ma Temple", note: "The oldest temple in the quarter, a calm two minutes off the street." },
    { name: "Dong Xuan Market", note: "The wholesale market at the north end; go in for the scale of it." },
    { name: "Ta Hien Street", note: "End here for a fresh beer on a low stool." },
  ],
  "hanoi-street-food-evening": [
    { name: "Bun cha on Hang Manh", note: "Grilled pork and noodles, the dish to start on." },
    { name: "Banh cuon Thanh Van", note: "Steamed rice rolls made to order at the door." },
    { name: "Cafe Giang", note: "Egg coffee where it was invented." },
    { name: "Ta Hien beer corner", note: "The last stop, on the pavement." },
  ],
  "fansipan-cable-car": [
    { name: "Muong Hoa funicular", note: "From Sapa town to the cable-car station." },
    { name: "Kim Son Bao Thang Pagoda", note: "The pagoda complex below the summit." },
    { name: "Fansipan summit marker", note: "The steel pyramid at 3,143 m; 600 steps or a second funicular." },
  ],
  "cat-cat-village": [
    { name: "Tien Sa Waterfall", note: "The falls at the bottom of the village, by the bamboo water wheels." },
    { name: "Old French hydroelectric station", note: "Now the stage for a short Hmong dance show." },
  ],
  "saigon-colonial-core-walk": [
    { name: "Saigon Central Post Office", note: "Go in for the vaulted hall and the old map murals." },
    { name: "Notre-Dame Cathedral Basilica", note: "Across the square; under restoration, seen from outside." },
    { name: "Saigon Opera House", note: "Down Dong Khoi, the street the walk follows." },
    { name: "Nguyen Hue walking street", note: "End at the People's Committee Hall as it lights up." },
  ],
  "saigon-street-food-by-scooter": [
    { name: "Vinh Khanh Street (District 4)", note: "The seafood street: grilled scallops and snails at plastic tables." },
    { name: "Ho Thi Ky flower market", note: "A ride through the night flower market and its food alley." },
    { name: "Banh Xeo 46A", note: "Sizzling crepes, a stop most tours make." },
  ],
  "cu-chi-tunnels": [
    { name: "Ben Dinh tunnels", note: "The section nearest the city; a 20 m crawl is optional." },
    { name: "Hoang Cam kitchen", note: "The smokeless field kitchen, with boiled cassava to try." },
  ],
  "cai-rang-floating-market": [
    { name: "Cai Rang floating market", note: "Wholesale boats with their goods hung from a pole; busiest before 7:00." },
    { name: "Hu tieu noodle workshop", note: "A family workshop on a side canal making rice-noodle sheets." },
  ],
  "sao-beach": [
    { name: "Bai Sao north end", note: "The quieter end, past the last restaurant." },
    { name: "Paradiso Restaurant", note: "Loungers and a shower for the price of lunch." },
  ],
  "hon-thom-cable-car": [
    { name: "An Thoi cable-car station", note: "The start of the 7.9 km sea crossing; morning light is clearest." },
    { name: "Aquatopia Water Park", note: "Slides and a lazy river on the island; included in most tickets." },
    { name: "Hon Thom beach", note: "A swim before the ride back." },
  ],
};

const act = (a: ActSpec): ActivityInput => ({
  id: a.id, baseId: a.baseId, placeId: null, name: a.name, blurb: a.blurb, lat: a.lat, lng: a.lng, durationMin: a.durationMin,
  bestTime: a.bestTime ?? "any", openDays: a.openDays ?? null, openHours: a.hours ? { open: a.hours[0], close: a.hours[1] } : null,
  price: a.price === undefined ? null : usd(a.price), needsBooking: a.needsBooking ?? false, priority: a.priority, energy: a.energy,
  indoor: a.indoor ?? false, photos: [], traitTags: a.tags, sources: a.sources,
  ...(WAYPOINTS[a.id] ? { waypoints: WAYPOINTS[a.id] } : {}),
});

const experiences: ActivityInput[] = [
  /* ---------------------------- Hoi An ---------------------------- */
  act({
    id: "hoi-an-old-town-walk", baseId: "hoi-an", name: "Hoi An Old Town on foot",
    blurb: "The UNESCO-listed trading port: the Japanese Covered Bridge, merchant houses, assembly halls and yellow-walled lanes closed to cars. One ticket covers a handful of heritage houses.",
    lat: 15.8771, lng: 108.326, durationMin: 150, bestTime: "afternoon", price: 5, priority: 0.95, energy: 0.35,
    tags: { culture: 0.9, walkability: 0.95, crowds: 0.7, novelty: 0.2, pace: 0.3 }, sources: [S.unescoHoiAn, S.hoiAnOfficial, S.wvHoiAn],
  }),
  act({
    id: "hoi-an-lantern-boat", baseId: "hoi-an", name: "Lantern boat on the Hoai River",
    blurb: "At dusk the Old Town riverfront glows with silk lanterns. Small wooden boats take you out for about 20 minutes to float a paper lantern with a candle.",
    lat: 15.8766, lng: 108.3271, durationMin: 45, bestTime: "evening", hours: ["17:30", "21:30"], price: 6, priority: 0.9, energy: 0.1,
    tags: { culture: 0.6, nightlife: 0.35, crowds: 0.75, novelty: 0.3, pace: 0.2 }, sources: [S.hoiAnOfficial, S.wvHoiAn],
  }),
  act({
    id: "my-son-sanctuary", baseId: "hoi-an", name: "My Son Sanctuary",
    blurb: "Ruined Hindu temple towers of the Champa kingdom (4th to 13th century) in a jungle valley about an hour inland. Go at opening for cool air and few tour groups.",
    lat: 15.7636, lng: 108.1242, durationMin: 150, bestTime: "morning", hours: ["06:00", "17:00"], price: 6, priority: 0.85, energy: 0.55,
    tags: { culture: 0.95, nature: 0.5, early_bird: 0.8, crowds: 0.4, novelty: 0.4 }, sources: [S.unescoMySon, S.wpMySon],
  }),
  act({
    id: "tra-que-cooking-class", baseId: "hoi-an", name: "Tra Que herb village cooking class",
    blurb: "Work a plot with the farmers of Tra Que, the village that grows Hoi An's herbs, then cook a lunch of local dishes with what you picked.",
    lat: 15.901, lng: 108.338, durationMin: 240, bestTime: "morning", price: 35, needsBooking: true, priority: 0.75, energy: 0.4,
    tags: { food_adventure: 0.85, culture: 0.6, nature: 0.45, novelty: 0.5, pace: 0.3 }, sources: [S.wvHoiAn, S.vnTravel],
  }),
  act({
    id: "cam-thanh-basket-boats", baseId: "hoi-an", name: "Cam Thanh basket boats",
    blurb: "Round bamboo basket boats paddled through the Bay Mau nipa-palm forest east of town. Touristy and good fun; earlier is calmer.",
    lat: 15.877, lng: 108.375, durationMin: 90, bestTime: "morning", hours: ["07:00", "17:00"], price: 8, priority: 0.65, energy: 0.3,
    tags: { nature: 0.6, novelty: 0.45, crowds: 0.6, culture: 0.4 }, sources: [S.wvHoiAn, S.vnTravel],
  }),
  act({
    id: "an-bang-beach", baseId: "hoi-an", name: "An Bang Beach afternoon",
    blurb: "A relaxed stretch of sand 4 km north of the Old Town with loungers, seafood shacks and a soft afternoon light. Swimming is best from March to September.",
    lat: 15.9137, lng: 108.3407, durationMin: 180, bestTime: "afternoon", priority: 0.6, energy: 0.2,
    tags: { beach: 0.95, nature: 0.5, pace: 0.15, crowds: 0.4 }, sources: [S.wvHoiAn],
  }),
  act({
    id: "hoi-an-central-market", baseId: "hoi-an", name: "Hoi An Central Market breakfast",
    blurb: "The covered market by the river: a food hall with cao lau, mi Quang and banh xeo stalls, and a wet market that is busiest early.",
    lat: 15.8772, lng: 108.3312, durationMin: 60, bestTime: "morning", hours: ["06:00", "18:00"], priority: 0.55, energy: 0.2, indoor: true,
    tags: { food_adventure: 0.8, culture: 0.5, crowds: 0.6, early_bird: 0.6, walkability: 0.8 }, sources: [S.wvHoiAn],
  }),
  act({
    id: "hoi-an-countryside-cycle", baseId: "hoi-an", name: "Rice-paddy bike loop to Tra Que and An Bang",
    blurb: "Flat, easy lanes through rice paddies and shrimp ponds between the Old Town, Tra Que and the coast. Most stays lend bicycles.",
    lat: 15.8935, lng: 108.3385, durationMin: 120, bestTime: "morning", priority: 0.5, energy: 0.5,
    tags: { nature: 0.7, novelty: 0.5, early_bird: 0.55, pace: 0.4 }, sources: [S.wvHoiAn],
  }),
  act({
    id: "hoi-an-night-market", baseId: "hoi-an", name: "An Hoi night market",
    blurb: "Lantern stalls and street snacks along Nguyen Hoang Street on An Hoi islet, across the bridge from the Old Town.",
    lat: 15.8756, lng: 108.3262, durationMin: 60, bestTime: "evening", hours: ["17:00", "22:00"], priority: 0.45, energy: 0.15,
    tags: { nightlife: 0.5, food_adventure: 0.55, crowds: 0.8, walkability: 0.8 }, sources: [S.wvHoiAn],
  }),
  act({
    id: "thanh-ha-pottery-village", baseId: "hoi-an", name: "Thanh Ha pottery village",
    blurb: "A riverside craft village 3 km west of the Old Town where families still throw pots on kick wheels; you can try the wheel yourself.",
    lat: 15.8787, lng: 108.301, durationMin: 75, bestTime: "afternoon", hours: ["08:00", "17:00"], price: 2, priority: 0.35, energy: 0.2,
    tags: { culture: 0.65, novelty: 0.6, crowds: 0.2 }, sources: [S.wvHoiAn, S.hoiAnOfficial],
  }),

  /* ---------------------------- Da Nang ---------------------------- */
  act({
    id: "marble-mountains", baseId: "da-nang", name: "Marble Mountains",
    blurb: "Five limestone and marble outcrops south of the city. Thuy Son has stone stairways, cave shrines and pagodas with views over the coast.",
    lat: 16.0035, lng: 108.264, durationMin: 150, bestTime: "morning", hours: ["07:00", "17:30"], price: 2, priority: 0.85, energy: 0.6,
    tags: { culture: 0.7, nature: 0.6, early_bird: 0.6, crowds: 0.6 }, sources: [S.wpMarble, S.wvDaNang],
  }),
  act({
    id: "dragon-bridge-fire-show", baseId: "da-nang", name: "Dragon Bridge fire and water show",
    blurb: "The dragon-shaped bridge over the Han River breathes fire, then water, at 21:00 on Saturday and Sunday nights (and some public holidays). Stand at the dragon's head on the east bank.",
    lat: 16.0611, lng: 108.2274, durationMin: 30, bestTime: "evening", openDays: [6, 0], hours: ["21:00", "21:30"], price: 0, priority: 0.7, energy: 0.1,
    tags: { nightlife: 0.55, crowds: 0.85, novelty: 0.35 }, sources: [S.wpDragonBridge, S.daNangOfficial],
  }),
  act({
    id: "han-river-night-cruise", baseId: "da-nang", name: "Han River night cruise",
    blurb: "A 45 to 90 minute evening boat along the Han River past the lit Dragon, Han and Tran Thi Ly bridges. Runs nightly from the Bach Dang riverfront.",
    lat: 16.074, lng: 108.225, durationMin: 75, bestTime: "evening", hours: ["18:00", "22:00"], price: 6, priority: 0.55, energy: 0.1,
    tags: { nightlife: 0.5, crowds: 0.5, pace: 0.2 }, sources: [S.daNangOfficial, S.wvDaNang],
  }),
  act({
    id: "my-khe-beach", baseId: "da-nang", name: "My Khe Beach at sunrise",
    blurb: "Da Nang's long city beach. Locals swim and exercise here from first light; the water is calmest in the morning.",
    lat: 16.062, lng: 108.247, durationMin: 90, bestTime: "sunrise", priority: 0.6, energy: 0.25,
    tags: { beach: 0.95, early_bird: 0.8, nature: 0.4, crowds: 0.5 }, sources: [S.wvDaNang, S.daNangOfficial],
  }),
  act({
    id: "han-market", baseId: "da-nang", name: "Han Market",
    blurb: "The city's central market by the river: dried seafood, coffee, fabric and a food court upstairs. Good for edible souvenirs before a flight.",
    lat: 16.0685, lng: 108.2243, durationMin: 60, bestTime: "morning", hours: ["06:00", "19:00"], priority: 0.55, energy: 0.2, indoor: true,
    tags: { food_adventure: 0.6, culture: 0.4, crowds: 0.7, walkability: 0.6 }, sources: [S.wvDaNang],
  }),
  act({
    id: "son-tra-linh-ung-pagoda", baseId: "da-nang", name: "Linh Ung Pagoda and Son Tra Peninsula",
    blurb: "A 67 m Lady Buddha statue looking back at the city from the forested Son Tra Peninsula, home to red-shanked douc langurs.",
    lat: 16.1002, lng: 108.2778, durationMin: 90, bestTime: "sunset", priority: 0.6, energy: 0.3,
    tags: { nature: 0.7, culture: 0.6, crowds: 0.5 }, sources: [S.wvDaNang, S.daNangOfficial],
  }),
  act({
    id: "museum-of-cham-sculpture", baseId: "da-nang", name: "Museum of Cham Sculpture",
    blurb: "The largest collection of Champa stone sculpture anywhere, in a 1919 French-colonial building. Pairs well with My Son, and a good rainy-day stop.",
    lat: 16.0603, lng: 108.2233, durationMin: 75, bestTime: "any", hours: ["07:30", "17:00"], price: 3, priority: 0.5, energy: 0.2, indoor: true,
    tags: { culture: 0.9, crowds: 0.3, novelty: 0.4 }, sources: [S.wpCham],
  }),
  act({
    id: "ba-na-hills-golden-bridge", baseId: "da-nang", name: "Ba Na Hills and the Golden Bridge",
    blurb: "A long cable car up to a hill-station theme park and the pedestrian bridge held by two giant stone hands. Very busy by late morning; go at opening.",
    lat: 15.995, lng: 107.9965, durationMin: 330, bestTime: "morning", hours: ["08:00", "17:00"], price: 36, priority: 0.55, energy: 0.6,
    tags: { crowds: 0.95, nature: 0.45, novelty: 0.3, budget: 0.6, pace: 0.7 }, sources: [S.wpBaNa, S.wvDaNang],
  }),
  act({
    id: "hai-van-pass", baseId: "da-nang", name: "Hai Van Pass",
    blurb: "The 21 km coastal mountain road between Da Nang and Hue, with an old gate and bunkers at the top. Clear mornings give the best views.",
    lat: 16.1886, lng: 108.1305, durationMin: 180, bestTime: "morning", priority: 0.5, energy: 0.45,
    tags: { nature: 0.85, novelty: 0.5, early_bird: 0.5 }, sources: [S.wpHaiVan],
  }),

  /* ------------------------------ Hue ------------------------------ */
  act({
    id: "hue-imperial-city", baseId: "hue", name: "Hue Imperial City",
    blurb: "The walled citadel of the Nguyen emperors (1802 to 1945): the Noon Gate, throne palace, temples and the Forbidden Purple City, partly restored after 1968.",
    lat: 16.4698, lng: 107.5773, durationMin: 180, bestTime: "morning", hours: ["07:00", "17:30"], price: 8, priority: 0.95, energy: 0.5,
    tags: { culture: 0.98, crowds: 0.6, walkability: 0.6 }, sources: [S.unescoHue, S.hueOfficial, S.wpHueCity],
  }),
  act({
    id: "thien-mu-pagoda", baseId: "hue", name: "Thien Mu Pagoda",
    blurb: "A seven-storey 19th-century tower above the Perfume River, 4 km upstream from the citadel. A working monastery; often combined with a boat ride.",
    lat: 16.4536, lng: 107.5449, durationMin: 60, bestTime: "afternoon", hours: ["08:00", "18:00"], price: 0, priority: 0.7, energy: 0.2,
    tags: { culture: 0.85, nature: 0.4, crowds: 0.5 }, sources: [S.wpThienMu, S.wvHue],
  }),
  act({
    id: "tomb-of-tu-duc", baseId: "hue", name: "Tomb of Tu Duc",
    blurb: "The most poetic of the royal tombs: pavilions around a lotus lake in a pine forest, built as the emperor's retreat while he was alive.",
    lat: 16.4328, lng: 107.5656, durationMin: 90, bestTime: "morning", hours: ["07:00", "17:30"], price: 6, priority: 0.75, energy: 0.35,
    tags: { culture: 0.9, nature: 0.55, crowds: 0.4 }, sources: [S.wpTuDuc, S.hueOfficial],
  }),
  act({
    id: "tomb-of-khai-dinh", baseId: "hue", name: "Tomb of Khai Dinh",
    blurb: "A hillside tomb from the 1920s that mixes Vietnamese and European styles, with a glass-and-porcelain mosaic interior.",
    lat: 16.399, lng: 107.5903, durationMin: 60, bestTime: "afternoon", hours: ["07:00", "17:30"], price: 6, priority: 0.7, energy: 0.4,
    tags: { culture: 0.9, crowds: 0.55, novelty: 0.35 }, sources: [S.wpKhaiDinh, S.hueOfficial],
  }),
  act({
    id: "perfume-river-boat", baseId: "hue", name: "Perfume River dragon boat at sunset",
    blurb: "An hour on a painted dragon boat from the Toa Kham wharf as the light goes over the citadel walls.",
    lat: 16.469, lng: 107.594, durationMin: 60, bestTime: "sunset", priority: 0.5, energy: 0.1,
    tags: { nature: 0.5, culture: 0.5, pace: 0.2 }, sources: [S.wvHue],
  }),
  act({
    id: "dong-ba-market", baseId: "hue", name: "Dong Ba Market and Hue street food",
    blurb: "Hue's oldest market, the place to try bun bo Hue, com hen and the city's small steamed rice cakes at stall prices.",
    lat: 16.473, lng: 107.589, durationMin: 75, bestTime: "morning", hours: ["06:00", "19:00"], priority: 0.55, energy: 0.25, indoor: true,
    tags: { food_adventure: 0.9, culture: 0.5, crowds: 0.7 }, sources: [S.wvHue],
  }),

  /* ----------------------------- Hanoi ----------------------------- */
  act({
    id: "hanoi-old-quarter-walk", baseId: "hanoi", name: "Old Quarter walk",
    blurb: "The 36 guild streets north of Hoan Kiem Lake: tube houses, temples, street barbers and a great deal of traffic. Best on foot, early or after dark.",
    lat: 21.0338, lng: 105.85, durationMin: 150, bestTime: "morning", priority: 0.9, energy: 0.45,
    tags: { culture: 0.8, walkability: 0.9, crowds: 0.85, food_adventure: 0.6 }, sources: [S.wvHanoi],
  }),
  act({
    id: "hoan-kiem-lake", baseId: "hanoi", name: "Hoan Kiem Lake and Ngoc Son Temple",
    blurb: "The lake at the heart of the city, with a red bridge to an island temple. The lakeside roads close to traffic on weekend evenings.",
    lat: 21.0287, lng: 105.8524, durationMin: 60, bestTime: "sunrise", hours: ["07:00", "18:00"], price: 2, priority: 0.75, energy: 0.2,
    tags: { culture: 0.6, walkability: 0.9, early_bird: 0.6, crowds: 0.6 }, sources: [S.wpHoanKiem, S.wvHanoi],
  }),
  act({
    id: "temple-of-literature", baseId: "hanoi", name: "Temple of Literature",
    blurb: "Vietnam's first national university, founded in 1076: five courtyards, stone stelae on tortoise backs listing doctoral laureates.",
    lat: 21.0294, lng: 105.8355, durationMin: 75, bestTime: "morning", hours: ["08:00", "17:00"], price: 3, priority: 0.8, energy: 0.25,
    tags: { culture: 0.95, crowds: 0.6 }, sources: [S.wpTempleLit, S.wvHanoi],
  }),
  act({
    id: "ho-chi-minh-mausoleum", baseId: "hanoi", name: "Ho Chi Minh Mausoleum complex",
    blurb: "The mausoleum on Ba Dinh Square, the stilt house and the One Pillar Pagoda. The mausoleum opens mornings only, is closed on Mondays and Fridays, and shuts for some weeks each year for maintenance. Dress modestly.",
    lat: 21.0368, lng: 105.8347, durationMin: 120, bestTime: "morning", openDays: [0, 2, 3, 4, 6], hours: ["07:30", "10:30"], price: 0, priority: 0.7, energy: 0.35,
    tags: { culture: 0.9, early_bird: 0.7, crowds: 0.75 }, sources: [S.wpMausoleum, S.wvHanoi],
  }),
  act({
    id: "thang-long-water-puppets", baseId: "hanoi", name: "Thang Long water puppet show",
    blurb: "A 50-minute show of the northern delta's water puppetry with a live folk orchestra, by Hoan Kiem Lake. Several shows each afternoon and evening; book a day ahead.",
    lat: 21.0317, lng: 105.8534, durationMin: 60, bestTime: "evening", hours: ["15:00", "21:00"], price: 6, needsBooking: true, priority: 0.6, energy: 0.1, indoor: true,
    tags: { culture: 0.8, crowds: 0.6, novelty: 0.4 }, sources: [S.wpPuppets],
  }),
  act({
    id: "hanoi-street-food-evening", baseId: "hanoi", name: "Old Quarter street-food evening",
    blurb: "Bun cha, pho cuon, banh cuon and egg coffee on low plastic stools, with or without a guide.",
    lat: 21.0345, lng: 105.849, durationMin: 180, bestTime: "evening", price: 30, priority: 0.75, energy: 0.3,
    tags: { food_adventure: 0.98, nightlife: 0.5, crowds: 0.7, walkability: 0.8 }, sources: [S.wvHanoi, S.cuisine],
  }),
  act({
    id: "vietnam-museum-of-ethnology", baseId: "hanoi", name: "Vietnam Museum of Ethnology",
    blurb: "The country's 54 ethnic groups explained well, with full-size traditional houses in the garden. Closed on Mondays.",
    lat: 21.0405, lng: 105.7986, durationMin: 120, bestTime: "any", openDays: [0, 2, 3, 4, 5, 6], hours: ["08:30", "17:30"], price: 2, priority: 0.55, energy: 0.3, indoor: true,
    tags: { culture: 0.95, crowds: 0.3, novelty: 0.45 }, sources: [S.wpEthnology],
  }),
  act({
    id: "hoa-lo-prison", baseId: "hanoi", name: "Hoa Lo Prison museum",
    blurb: "What remains of the French colonial prison later known to American POWs as the Hanoi Hilton. Sobering and well presented.",
    lat: 21.0253, lng: 105.8465, durationMin: 75, bestTime: "any", hours: ["08:00", "17:00"], price: 2, priority: 0.55, energy: 0.3, indoor: true,
    tags: { culture: 0.85, crowds: 0.55 }, sources: [S.wpHoaLo],
  }),
  act({
    id: "tran-quoc-pagoda-west-lake", baseId: "hanoi", name: "Tran Quoc Pagoda and West Lake at sunset",
    blurb: "Hanoi's oldest pagoda on a small island in West Lake, then a lakeside walk or coffee as the light fades.",
    lat: 21.048, lng: 105.8367, durationMin: 75, bestTime: "sunset", hours: ["07:30", "18:00"], price: 0, priority: 0.5, energy: 0.2,
    tags: { culture: 0.7, nature: 0.4, crowds: 0.4 }, sources: [S.wpTranQuoc],
  }),

  /* --------------------------- Ha Long Bay --------------------------- */
  act({
    id: "ha-long-bay-cruise", baseId: "ha-long-bay", name: "Ha Long Bay cruise",
    blurb: "Some 1,600 limestone islands rising from the Gulf of Tonkin. A day boat covers a cave and a viewpoint; an overnight cruise adds sunset and a quiet early morning on deck.",
    lat: 20.929, lng: 106.988, durationMin: 360, bestTime: "midday", price: 50, needsBooking: true, priority: 0.95, energy: 0.3,
    tags: { nature: 0.95, crowds: 0.75, comfort: 0.6, budget: 0.6 }, sources: [S.unescoHaLong, S.wvHaLong],
  }),
  act({
    id: "sung-sot-cave", baseId: "ha-long-bay", name: "Sung Sot (Surprise) Cave",
    blurb: "The bay's largest show cave, on Bo Hon Island: two vast chambers reached by a stone stairway, included on most cruise routes.",
    lat: 20.8445, lng: 107.0916, durationMin: 60, bestTime: "any", priority: 0.6, energy: 0.4, indoor: true,
    tags: { nature: 0.8, crowds: 0.8 }, sources: [S.wvHaLong, S.unescoHaLong],
  }),
  act({
    id: "lan-ha-bay-kayaking", baseId: "ha-long-bay", name: "Kayaking in Lan Ha Bay",
    blurb: "The quieter southern extension of the bay off Cat Ba Island, with floating villages and lagoons reached by paddling through low arches.",
    lat: 20.762, lng: 107.078, durationMin: 150, bestTime: "morning", price: 20, needsBooking: true, priority: 0.65, energy: 0.6,
    tags: { nature: 0.95, novelty: 0.6, crowds: 0.3 }, sources: [S.wvHaLong, S.unescoHaLong],
  }),

  /* ---------------------------- Ninh Binh ---------------------------- */
  act({
    id: "trang-an-boat-tour", baseId: "ninh-binh", name: "Trang An boat tour",
    blurb: "A rowed sampan through flooded limestone valleys and low river caves, stopping at small temples. About three hours; a mixed natural and cultural World Heritage site.",
    lat: 20.253, lng: 105.917, durationMin: 180, bestTime: "morning", hours: ["07:00", "16:00"], price: 10, priority: 0.9, energy: 0.3,
    tags: { nature: 0.95, culture: 0.6, crowds: 0.65, early_bird: 0.5 }, sources: [S.unescoTrangAn, S.wvNinhBinh],
  }),
  act({
    id: "tam-coc-boat", baseId: "ninh-binh", name: "Tam Coc river caves",
    blurb: "Rowers, often using their feet, take you along the Ngo Dong River through three caves between rice fields. Greenest in May and June.",
    lat: 20.2156, lng: 105.9372, durationMin: 120, bestTime: "afternoon", hours: ["07:00", "17:00"], price: 10, priority: 0.7, energy: 0.2,
    tags: { nature: 0.9, crowds: 0.7 }, sources: [S.wvNinhBinh],
  }),
  act({
    id: "hang-mua-viewpoint", baseId: "ninh-binh", name: "Hang Mua viewpoint",
    blurb: "About 500 steep stone steps to a dragon-topped ridge over the Tam Coc valley. Hot at midday; go early or late.",
    lat: 20.23, lng: 105.935, durationMin: 90, bestTime: "sunset", hours: ["06:00", "19:00"], price: 4, priority: 0.75, energy: 0.8,
    tags: { nature: 0.9, early_bird: 0.5, crowds: 0.6 }, sources: [S.wvNinhBinh],
  }),
  act({
    id: "hoa-lu-ancient-capital", baseId: "ninh-binh", name: "Hoa Lu ancient capital",
    blurb: "Two 17th-century temples to the Dinh and Le kings on the site of Vietnam's 10th-century capital, ringed by karst hills.",
    lat: 20.2853, lng: 105.9066, durationMin: 60, bestTime: "any", hours: ["07:00", "17:00"], price: 1, priority: 0.5, energy: 0.2,
    tags: { culture: 0.85, crowds: 0.4 }, sources: [S.wpHoaLu, S.unescoTrangAn],
  }),
  act({
    id: "bai-dinh-pagoda", baseId: "ninh-binh", name: "Bai Dinh Pagoda",
    blurb: "A very large modern Buddhist complex beside an old cave pagoda, with corridors of 500 stone arhats.",
    lat: 20.2757, lng: 105.8647, durationMin: 120, bestTime: "afternoon", priority: 0.45, energy: 0.45,
    tags: { culture: 0.75, crowds: 0.6 }, sources: [S.wpBaiDinh],
  }),

  /* ------------------------------ Sapa ------------------------------ */
  act({
    id: "muong-hoa-valley-trek", baseId: "sapa", name: "Muong Hoa Valley trek",
    blurb: "A day's walk on terrace paths through the Hmong and Giay villages of Lao Chai and Ta Van with a local guide. Muddy after rain; terraces are green from June and golden in September.",
    lat: 22.301, lng: 103.888, durationMin: 300, bestTime: "morning", price: 25, needsBooking: true, priority: 0.9, energy: 0.85,
    tags: { nature: 0.98, culture: 0.7, novelty: 0.6, early_bird: 0.6, crowds: 0.4 }, sources: [S.wvSapa],
  }),
  act({
    id: "fansipan-cable-car", baseId: "sapa", name: "Fansipan by cable car",
    blurb: "A cable car to just below the 3,147 m summit of Indochina's highest mountain, then stairs or a funicular to the top. Views depend entirely on cloud.",
    lat: 22.3345, lng: 103.8224, durationMin: 240, bestTime: "morning", price: 32, priority: 0.7, energy: 0.5,
    tags: { nature: 0.9, crowds: 0.7, budget: 0.6 }, sources: [S.wpFansipan, S.wvSapa],
  }),
  act({
    id: "cat-cat-village", baseId: "sapa", name: "Cat Cat village walk",
    blurb: "A short, steep loop from town down to a Hmong village and waterfall. The easiest taste of the valley, and the busiest.",
    lat: 22.329, lng: 103.831, durationMin: 120, bestTime: "afternoon", price: 4, priority: 0.5, energy: 0.5,
    tags: { nature: 0.7, culture: 0.6, crowds: 0.8 }, sources: [S.wvSapa],
  }),

  /* ------------------------ Ho Chi Minh City ------------------------ */
  act({
    id: "war-remnants-museum", baseId: "ho-chi-minh-city", name: "War Remnants Museum",
    blurb: "A hard, essential account of the war from the Vietnamese side: photography galleries, aircraft and armour in the yard.",
    lat: 10.7795, lng: 106.6921, durationMin: 120, bestTime: "any", hours: ["07:30", "17:30"], price: 2, priority: 0.9, energy: 0.4, indoor: true,
    tags: { culture: 0.95, crowds: 0.7 }, sources: [S.wpWarRemnants, S.wvSaigon],
  }),
  act({
    id: "independence-palace", baseId: "ho-chi-minh-city", name: "Independence Palace",
    blurb: "The 1960s presidential palace left as it was on 30 April 1975, from the cabinet room to the basement war rooms.",
    lat: 10.777, lng: 106.6953, durationMin: 90, bestTime: "any", hours: ["08:00", "16:30"], price: 3, priority: 0.8, energy: 0.3, indoor: true,
    tags: { culture: 0.9, crowds: 0.6 }, sources: [S.wpPalace, S.wvSaigon],
  }),
  act({
    id: "saigon-colonial-core-walk", baseId: "ho-chi-minh-city", name: "Central Post Office and Dong Khoi walk",
    blurb: "The 1891 Central Post Office, the brick Notre-Dame Cathedral (exterior only while under restoration), the Opera House and the book street between them.",
    lat: 10.7799, lng: 106.6999, durationMin: 90, bestTime: "morning", priority: 0.7, energy: 0.3,
    tags: { culture: 0.75, walkability: 0.85, crowds: 0.6 }, sources: [S.wpPostOffice, S.wvSaigon],
  }),
  act({
    id: "ben-thanh-market", baseId: "ho-chi-minh-city", name: "Ben Thanh Market",
    blurb: "The city's landmark market: souvenirs and fabric inside (bargain hard), food stalls in the middle and a street-food scene outside after dark.",
    lat: 10.7725, lng: 106.698, durationMin: 60, bestTime: "any", hours: ["07:00", "19:00"], priority: 0.55, energy: 0.25, indoor: true,
    tags: { food_adventure: 0.6, crowds: 0.9, culture: 0.4 }, sources: [S.wpBenThanh],
  }),
  act({
    id: "cu-chi-tunnels", baseId: "ho-chi-minh-city", name: "Cu Chi tunnels",
    blurb: "Part of the Viet Cong tunnel network about 1.5 hours north-west of the centre. Ben Duoc is the quieter of the two sites; a half-day trip.",
    lat: 11.061, lng: 106.526, durationMin: 180, bestTime: "morning", hours: ["07:00", "17:00"], price: 5, priority: 0.75, energy: 0.55,
    tags: { culture: 0.85, crowds: 0.7, early_bird: 0.5 }, sources: [S.wpCuChi, S.wvSaigon],
  }),
  act({
    id: "saigon-street-food-by-scooter", baseId: "ho-chi-minh-city", name: "Street food by scooter",
    blurb: "An evening on the back of a scooter through Districts 4, 3 and 10 for snails, banh xeo, grilled skewers and che.",
    lat: 10.761, lng: 106.703, durationMin: 240, bestTime: "evening", needsBooking: true, priority: 0.75, energy: 0.4,
    tags: { food_adventure: 0.98, nightlife: 0.65, novelty: 0.6, crowds: 0.6 }, sources: [S.wvSaigon, S.cuisine],
  }),
  act({
    id: "jade-emperor-pagoda", baseId: "ho-chi-minh-city", name: "Jade Emperor Pagoda",
    blurb: "An incense-dark Taoist temple from 1909 with carved woodwork and papier-mache deities. Small and atmospheric.",
    lat: 10.792, lng: 106.6982, durationMin: 45, bestTime: "morning", hours: ["07:00", "18:00"], price: 0, priority: 0.5, energy: 0.15,
    tags: { culture: 0.8, crowds: 0.45, novelty: 0.4 }, sources: [S.wpJade],
  }),
  act({
    id: "cho-lon-thien-hau", baseId: "ho-chi-minh-city", name: "Cho Lon and Thien Hau Temple",
    blurb: "Saigon's Chinatown in District 5: Binh Tay Market, herbal medicine streets and an 18th-century temple hung with incense coils.",
    lat: 10.7533, lng: 106.6612, durationMin: 120, bestTime: "morning", priority: 0.5, energy: 0.35,
    tags: { culture: 0.8, food_adventure: 0.6, novelty: 0.55, crowds: 0.5 }, sources: [S.wpThienHau, S.wvSaigon],
  }),

  /* --------------------------- Mekong Delta --------------------------- */
  act({
    id: "cai-rang-floating-market", baseId: "can-tho", name: "Cai Rang floating market at dawn",
    blurb: "The delta's largest wholesale floating market, 6 km upriver from Can Tho. Busiest between 05:00 and 07:30 and mostly over by 09:00; noodle boats pull alongside for breakfast.",
    lat: 10.0036, lng: 105.746, durationMin: 180, bestTime: "sunrise", hours: ["05:00", "09:00"], price: 15, needsBooking: true, priority: 0.95, energy: 0.35,
    tags: { culture: 0.8, food_adventure: 0.7, early_bird: 0.98, novelty: 0.5, crowds: 0.6 }, sources: [S.wpCaiRang, S.wvCanTho],
  }),
  act({
    id: "can-tho-canals-and-orchards", baseId: "can-tho", name: "Small canals and orchards",
    blurb: "After the market, a sampan through narrow side canals to a rice-noodle workshop and a fruit garden.",
    lat: 9.992, lng: 105.72, durationMin: 150, bestTime: "morning", price: 10, priority: 0.65, energy: 0.3,
    tags: { nature: 0.8, culture: 0.6, novelty: 0.5, crowds: 0.3 }, sources: [S.wvCanTho],
  }),
  act({
    id: "ninh-kieu-wharf-evening", baseId: "can-tho", name: "Ninh Kieu wharf evening",
    blurb: "The riverside promenade, a lit pedestrian bridge and a night market with delta snacks.",
    lat: 10.0343, lng: 105.7883, durationMin: 75, bestTime: "evening", priority: 0.45, energy: 0.15,
    tags: { nightlife: 0.4, food_adventure: 0.6, walkability: 0.7, crowds: 0.5 }, sources: [S.wvCanTho],
  }),

  /* ----------------------------- Phu Quoc ----------------------------- */
  act({
    id: "sao-beach", baseId: "phu-quoc", name: "Sao Beach",
    blurb: "White sand and shallow turquoise water on the island's south-east coast. Calmest and clearest in the dry season, roughly November to April.",
    lat: 10.057, lng: 104.037, durationMin: 180, bestTime: "morning", priority: 0.8, energy: 0.15,
    tags: { beach: 0.98, nature: 0.6, crowds: 0.6, pace: 0.1 }, sources: [S.wvPhuQuoc],
  }),
  act({
    id: "hon-thom-cable-car", baseId: "phu-quoc", name: "Hon Thom cable car",
    blurb: "A sea-crossing cable car of nearly 8 km from An Thoi over fishing boats and islets to Hon Thom island.",
    lat: 10.0273, lng: 104.0085, durationMin: 210, bestTime: "morning", priority: 0.6, energy: 0.3,
    tags: { nature: 0.6, crowds: 0.8, novelty: 0.4, budget: 0.6 }, sources: [S.wpHonThom, S.wvPhuQuoc],
  }),
  act({
    id: "an-thoi-snorkelling", baseId: "phu-quoc", name: "An Thoi islands snorkelling",
    blurb: "A boat day around the small islands off the southern tip for coral and swimming. Dry season only; seas are rough from June to September.",
    lat: 9.95, lng: 104.02, durationMin: 300, bestTime: "morning", price: 30, needsBooking: true, priority: 0.65, energy: 0.5,
    tags: { beach: 0.8, nature: 0.9, novelty: 0.4, crowds: 0.5 }, sources: [S.wvPhuQuoc],
  }),
  act({
    id: "phu-quoc-night-market", baseId: "phu-quoc", name: "Phu Quoc night market",
    blurb: "Grilled seafood, peanut candy and pepper stalls in Duong Dong town from early evening.",
    lat: 10.2176, lng: 103.9597, durationMin: 75, bestTime: "evening", hours: ["17:00", "23:00"], priority: 0.5, energy: 0.15,
    tags: { food_adventure: 0.75, nightlife: 0.5, crowds: 0.75 }, sources: [S.wvPhuQuoc],
  }),
];

const PHOTOS = photos as Record<string, string>;

const duel = (trait: Trait, a: string, aDelta: number, b: string, bDelta: number) => ({
  trait,
  a: { label: a, image: PHOTOS[`duel:${a}`] ?? null, delta: aDelta },
  b: { label: b, image: PHOTOS[`duel:${b}`] ?? null, delta: bDelta },
});

const raw: PackInput = {
  id: "vietnam",
  destination: "Vietnam",
  country: "Vietnam",
  version: 1,
  builtAt: VIETNAM_BUILT_AT,
  summary:
    "A long, narrow country with three distinct climates. The north (Hanoi, Ha Long Bay, Ninh Binh, Sapa) is karst scenery and the old capital; the centre (Hue, Da Nang, Hoi An) is imperial and trading-port heritage beside long beaches; the south (Ho Chi Minh City, the Mekong Delta, Phu Quoc) is tropical, fast and river-bound. Distances are large: a short trip works best in one region, and each added region costs a domestic flight.",
  airports: [
    { iata: "HAN", city: "Hanoi", lat: 21.2212, lng: 105.8072 },
    { iata: "DAD", city: "Da Nang", lat: 16.0439, lng: 108.1994 },
    { iata: "SGN", city: "Ho Chi Minh City", lat: 10.8188, lng: 106.6519 },
    { iata: "CXR", city: "Nha Trang (Cam Ranh)", lat: 11.9982, lng: 109.2194 },
    { iata: "PQC", city: "Phu Quoc", lat: 10.1698, lng: 103.9931 },
    { iata: "HUI", city: "Hue", lat: 16.4015, lng: 107.7026 },
    { iata: "VCA", city: "Can Tho", lat: 10.0851, lng: 105.7119 },
  ],
  bases: [
    {
      id: "hanoi", name: "Hanoi", region: "north", lat: 21.0285, lng: 105.8542,
      character: "The thousand-year-old capital: lakes, a dense Old Quarter, French-era boulevards and the country's best street food per square metre.",
      idealNights: { min: 2, max: 4 }, nearestAirport: "HAN",
      areas: [
        { name: "Old Quarter", character: "Loud, dense and walkable; street food at the door, light sleepers beware.", lat: 21.034, lng: 105.85 },
        { name: "French Quarter", character: "Wide tree-lined streets south of the lake, the Opera House and smarter hotels.", lat: 21.0245, lng: 105.856 },
        { name: "Ba Dinh", character: "Leafy government district near the mausoleum and the Temple of Literature; quiet at night.", lat: 21.036, lng: 105.834 },
        { name: "West Lake (Tay Ho)", character: "Lakeside cafes and expat restaurants, 15 minutes by taxi from the centre.", lat: 21.059, lng: 105.823 },
      ],
      traitTags: { culture: 0.9, food_adventure: 0.95, crowds: 0.8, walkability: 0.75, nightlife: 0.6, nature: 0.15, beach: 0, pace: 0.6 },
    },
    {
      id: "ha-long-bay", name: "Ha Long Bay", region: "north", lat: 20.9558, lng: 107.044,
      character: "A bay of limestone islands best seen from a boat; most visitors spend one night on board rather than on shore.",
      idealNights: { min: 1, max: 2 }, nearestAirport: "HAN",
      areas: [
        { name: "Tuan Chau harbour", character: "Where most Ha Long Bay cruises depart; practical, not pretty.", lat: 20.929, lng: 106.988 },
        { name: "Bai Chay", character: "The resort strip of Ha Long City, for a night on land before or after a day boat.", lat: 20.9558, lng: 107.044 },
        { name: "Cat Ba and Lan Ha Bay", character: "The quieter southern bay and a national-park island with hiking and kayaking.", lat: 20.727, lng: 107.048 },
      ],
      traitTags: { nature: 0.95, crowds: 0.7, comfort: 0.6, culture: 0.3, walkability: 0.1, pace: 0.3, novelty: 0.2 },
    },
    {
      id: "ninh-binh", name: "Ninh Binh", region: "north", lat: 20.215, lng: 105.937,
      character: "Karst towers over rice fields and slow rivers, sometimes called Ha Long Bay on land. Rural, quiet and cyclable.",
      idealNights: { min: 1, max: 3 }, nearestAirport: "HAN",
      areas: [
        { name: "Tam Coc", character: "Village base with homestays, bike hire and restaurants at the foot of the cliffs.", lat: 20.215, lng: 105.937 },
        { name: "Trang An", character: "Quieter lodges among the paddies near the boat wharf.", lat: 20.253, lng: 105.915 },
      ],
      traitTags: { nature: 0.95, culture: 0.6, crowds: 0.5, walkability: 0.4, pace: 0.3, novelty: 0.45, nightlife: 0.05 },
    },
    {
      id: "sapa", name: "Sapa", region: "north", lat: 22.3364, lng: 103.8438,
      character: "A hill town at 1,500 m above terraced valleys farmed by Hmong, Dao and Giay communities. Trekking country; cold and often in cloud from December to February.",
      idealNights: { min: 2, max: 3 }, nearestAirport: "HAN",
      areas: [
        { name: "Sapa town", character: "Hotels, restaurants and the cable-car station; built up and busy at weekends.", lat: 22.3364, lng: 103.8438 },
        { name: "Ta Van and the Muong Hoa valley", character: "Village homestays among the terraces, 10 km below town.", lat: 22.301, lng: 103.888 },
      ],
      traitTags: { nature: 0.98, culture: 0.7, novelty: 0.6, crowds: 0.5, walkability: 0.5, comfort: 0.3, beach: 0 },
    },
    {
      id: "hue", name: "Hue", region: "central", lat: 16.4637, lng: 107.5909,
      character: "The last imperial capital: a walled citadel, royal tombs along the Perfume River and a refined, spicy court cuisine. The wettest city in the country from September to December.",
      idealNights: { min: 1, max: 3 }, nearestAirport: "HUI",
      areas: [
        { name: "South bank (Le Loi and Pham Ngu Lao)", character: "Most hotels and restaurants, a short walk over the bridge to the citadel.", lat: 16.468, lng: 107.595 },
        { name: "Citadel (north bank)", character: "Quiet residential streets inside the old walls.", lat: 16.4725, lng: 107.5796 },
      ],
      traitTags: { culture: 0.98, food_adventure: 0.8, crowds: 0.45, walkability: 0.55, pace: 0.4, beach: 0.1, nightlife: 0.25 },
    },
    {
      id: "da-nang", name: "Da Nang", region: "central", lat: 16.0655, lng: 108.224,
      character: "A modern beach city with the region's main airport, a long sandy seafront, showpiece bridges and a strong local seafood and noodle scene.",
      idealNights: { min: 1, max: 3 }, nearestAirport: "DAD",
      areas: [
        { name: "My Khe Beach", character: "Beachfront hotels and seafood restaurants on a wide, swimmable city beach.", lat: 16.06, lng: 108.246 },
        { name: "Han riverfront (Hai Chau)", character: "The city centre: markets, the Cham museum and the Dragon Bridge within walking distance.", lat: 16.068, lng: 108.224 },
        { name: "An Thuong", character: "A grid of cafes, bars and guesthouses two blocks from the sand.", lat: 16.05, lng: 108.244 },
        { name: "Son Tra", character: "Quiet resorts under a forested peninsula north of the city.", lat: 16.1, lng: 108.278 },
      ],
      traitTags: { beach: 0.85, comfort: 0.6, nightlife: 0.5, food_adventure: 0.7, culture: 0.4, crowds: 0.5, walkability: 0.45, nature: 0.5 },
    },
    {
      id: "hoi-an", name: "Hoi An", region: "central", lat: 15.8772, lng: 108.3283,
      character: "A preserved 15th to 19th-century trading port of yellow shophouses and lanterns, with tailors, a distinctive local cuisine, rice paddies and a beach a short bike ride away.",
      idealNights: { min: 2, max: 4 }, nearestAirport: "DAD",
      areas: [
        { name: "Old Town", character: "Inside the car-free heritage core: atmospheric, pricier and lively until about 22:00.", lat: 15.877, lng: 108.328 },
        { name: "An Hoi", character: "The islet across the footbridge: riverside boutique hotels and the night market, 5 to 10 minutes on foot from the Old Town.", lat: 15.8755, lng: 108.3255 },
        { name: "Cam Chau and Cam Thanh", character: "Garden villas among rice fields and palm waterways east of town; quiet, a bike ride from everything.", lat: 15.879, lng: 108.357 },
        { name: "Tra Que", character: "Homestays beside the herb gardens, halfway between town and the beach.", lat: 15.901, lng: 108.338 },
        { name: "An Bang Beach", character: "Beach villas and seafood shacks 4 km north of the Old Town.", lat: 15.913, lng: 108.341 },
      ],
      traitTags: { culture: 0.9, walkability: 0.9, food_adventure: 0.8, beach: 0.55, crowds: 0.65, pace: 0.25, nightlife: 0.3, comfort: 0.6, novelty: 0.3 },
    },
    {
      id: "ho-chi-minh-city", name: "Ho Chi Minh City", region: "south", lat: 10.7769, lng: 106.7009,
      character: "Vietnam's largest city, still called Saigon by most: war history, French-era landmarks, rooftop bars and the country's most varied food, all at speed.",
      idealNights: { min: 2, max: 4 }, nearestAirport: "SGN",
      areas: [
        { name: "District 1", character: "The centre: most sights, hotels and nightlife within walking distance.", lat: 10.7757, lng: 106.7004 },
        { name: "District 3", character: "Leafier and more local, with villas, cafes and some of the best street food.", lat: 10.784, lng: 106.686 },
        { name: "Thao Dien", character: "A riverside expat enclave of brunch spots and boutiques, 25 minutes from the centre.", lat: 10.803, lng: 106.735 },
        { name: "Cho Lon (District 5)", character: "Chinatown: markets, temples and old shophouses.", lat: 10.754, lng: 106.663 },
      ],
      traitTags: { nightlife: 0.9, food_adventure: 0.95, culture: 0.7, crowds: 0.9, pace: 0.8, walkability: 0.55, nature: 0.05, beach: 0, comfort: 0.6 },
    },
    {
      id: "can-tho", name: "Mekong Delta (Can Tho)", region: "south", lat: 10.034, lng: 105.788,
      character: "The delta's main city and the base for dawn floating markets, canal boats and orchard homestays.",
      idealNights: { min: 1, max: 2 }, nearestAirport: "VCA",
      areas: [
        { name: "Ninh Kieu wharf", character: "Riverside hotels beside the boat piers and the night market.", lat: 10.034, lng: 105.788 },
        { name: "Cai Rang and the canals", character: "Garden homestays on the water, close to the floating market at dawn.", lat: 10.005, lng: 105.746 },
      ],
      traitTags: { nature: 0.75, culture: 0.7, early_bird: 0.9, novelty: 0.55, food_adventure: 0.7, crowds: 0.35, pace: 0.3, beach: 0 },
    },
    {
      id: "phu-quoc", name: "Phu Quoc", region: "south", lat: 10.217, lng: 103.959,
      character: "A large island in the Gulf of Thailand with resort beaches, pepper farms and fish-sauce makers. Dry and calm from November to April.",
      idealNights: { min: 2, max: 5 }, nearestAirport: "PQC",
      areas: [
        { name: "Duong Dong and Long Beach", character: "The main town and the long west-coast strip of hotels facing the sunset.", lat: 10.19, lng: 103.967 },
        { name: "Ong Lang", character: "Quieter coves and small resorts north of town.", lat: 10.264, lng: 103.937 },
        { name: "An Thoi and the south", character: "Sao Beach, the cable car and boats to the southern islets.", lat: 10.015, lng: 104.012 },
      ],
      traitTags: { beach: 0.98, comfort: 0.75, nature: 0.6, pace: 0.15, culture: 0.2, nightlife: 0.35, walkability: 0.2, crowds: 0.5 },
    },
  ],
  routes: [
    {
      id: "north", name: "North", baseIds: ["hanoi", "ha-long-bay", "ninh-binh"], minNights: 3, maxNights: 7, entryAirport: "HAN", exitAirport: "HAN",
      pitch: "The capital's street life, a night among the limestone islands of Ha Long Bay and, with more time, the karst valleys of Ninh Binh. Best from October to April; cool and often misty in January to March.",
      traitTags: { culture: 0.8, nature: 0.75, food_adventure: 0.85, crowds: 0.7, pace: 0.6, beach: 0.05 },
    },
    {
      id: "central", name: "Central", baseIds: ["hoi-an", "da-nang"], minNights: 3, maxNights: 6, entryAirport: "DAD", exitAirport: "DAD",
      pitch: "Lantern-lit Hoi An with a night on the beach in Da Nang. One airport, a 45-minute transfer and no internal flights. Warm and mostly dry from February to August.",
      traitTags: { culture: 0.8, beach: 0.65, walkability: 0.85, pace: 0.25, food_adventure: 0.75, crowds: 0.6, nature: 0.45 },
    },
    {
      id: "central-heritage", name: "Central heritage", baseIds: ["hue", "hoi-an", "da-nang"], minNights: 5, maxNights: 8, entryAirport: "HUI", exitAirport: "DAD",
      pitch: "The imperial citadel and royal tombs of Hue, the Hai Van Pass, then Hoi An and the coast. Three World Heritage sites in one compact region.",
      traitTags: { culture: 0.95, beach: 0.5, food_adventure: 0.8, pace: 0.45, nature: 0.5, crowds: 0.55 },
    },
    {
      id: "south", name: "South", baseIds: ["ho-chi-minh-city", "can-tho", "phu-quoc"], minNights: 3, maxNights: 8, entryAirport: "SGN", exitAirport: "SGN",
      pitch: "Big-city Saigon, a dawn floating market in the Mekong Delta and, with more time, a few beach days on Phu Quoc. Hot and dry from December to April.",
      traitTags: { nightlife: 0.8, food_adventure: 0.9, culture: 0.6, crowds: 0.8, pace: 0.7, beach: 0.45, nature: 0.4 },
    },
    {
      id: "north-central", name: "North and Central", baseIds: ["hanoi", "ha-long-bay", "hue", "hoi-an"], minNights: 7, maxNights: 10, entryAirport: "HAN", exitAirport: "DAD",
      pitch: "Hanoi and Ha Long Bay, a flight south to Hue, then over the Hai Van Pass to Hoi An. Flying out of Da Nang avoids backtracking.",
      traitTags: { culture: 0.95, nature: 0.7, food_adventure: 0.85, pace: 0.65, crowds: 0.65, beach: 0.35 },
    },
    {
      id: "full-length", name: "Full length", baseIds: ["hanoi", "ha-long-bay", "hue", "hoi-an", "ho-chi-minh-city", "can-tho"], minNights: 10, maxNights: 14, entryAirport: "HAN", exitAirport: "SGN",
      pitch: "North to south in one line: Hanoi, Ha Long Bay, Hue, Hoi An, Saigon and the Mekong Delta, with two domestic flights. The classic first trip when you have two weeks.",
      traitTags: { culture: 0.9, nature: 0.65, food_adventure: 0.9, pace: 0.8, crowds: 0.7, novelty: 0.3, beach: 0.3 },
    },
    {
      id: "north-mountains", name: "North with mountains", baseIds: ["hanoi", "sapa", "ninh-binh"], minNights: 6, maxNights: 9, entryAirport: "HAN", exitAirport: "HAN",
      pitch: "Hanoi, two or three days trekking between hill villages around Sapa, then the river valleys of Ninh Binh. For walkers; best in September to November and March to May.",
      traitTags: { nature: 0.95, culture: 0.75, novelty: 0.6, pace: 0.6, early_bird: 0.6, crowds: 0.45, beach: 0 },
    },
  ],
  transfers: [
    { from: "hanoi", to: "ha-long-bay", mode: "car or shuttle via the expressway", minutes: 150, costUsd: 15 },
    { from: "hanoi", to: "ninh-binh", mode: "car or limousine van", minutes: 100, costUsd: 10 },
    { from: "hanoi", to: "ninh-binh", mode: "train", minutes: 140, costUsd: 6 },
    { from: "ha-long-bay", to: "ninh-binh", mode: "car or shuttle", minutes: 200, costUsd: 16 },
    { from: "hanoi", to: "sapa", mode: "expressway sleeper bus", minutes: 345, costUsd: 16 },
    { from: "hanoi", to: "sapa", mode: "night train to Lao Cai, then van", minutes: 540, costUsd: 35 },
    { from: "hanoi", to: "hue", mode: "flight HAN to HUI", minutes: 75, costUsd: 60 },
    { from: "hanoi", to: "da-nang", mode: "flight HAN to DAD", minutes: 85, costUsd: 55 },
    { from: "hanoi", to: "ho-chi-minh-city", mode: "flight HAN to SGN", minutes: 130, costUsd: 70 },
    { from: "hanoi", to: "phu-quoc", mode: "flight HAN to PQC", minutes: 130, costUsd: 85 },
    { from: "ha-long-bay", to: "hue", mode: "car to HAN, then flight to HUI", minutes: 300, costUsd: 80 },
    { from: "hue", to: "da-nang", mode: "car via the Hai Van tunnel", minutes: 120, costUsd: 45 },
    { from: "hue", to: "da-nang", mode: "train along the coast", minutes: 165, costUsd: 6 },
    { from: "hue", to: "hoi-an", mode: "car via the Hai Van Pass with stops", minutes: 210, costUsd: 60 },
    { from: "da-nang", to: "hoi-an", mode: "car or ride-hail", minutes: 45, costUsd: 14 },
    { from: "da-nang", to: "ho-chi-minh-city", mode: "flight DAD to SGN", minutes: 90, costUsd: 50 },
    { from: "hoi-an", to: "ho-chi-minh-city", mode: "car to DAD, then flight to SGN", minutes: 195, costUsd: 65 },
    { from: "hue", to: "ho-chi-minh-city", mode: "flight HUI to SGN", minutes: 85, costUsd: 55 },
    { from: "ho-chi-minh-city", to: "can-tho", mode: "limousine bus or car", minutes: 210, costUsd: 9 },
    { from: "ho-chi-minh-city", to: "phu-quoc", mode: "flight SGN to PQC", minutes: 60, costUsd: 45 },
    { from: "can-tho", to: "phu-quoc", mode: "flight VCA to PQC", minutes: 50, costUsd: null },
  ],
  seasons: [
    { month: 1, byRegion: { north: "Coolest month: about 14 to 20 C in Hanoi, grey and drizzly; Sapa can drop near freezing. Ha Long is often misty.", central: "Tail of the rainy season: cool, showers easing, sea too rough for swimming. Hue is wetter than Hoi An.", south: "Dry season: sunny, about 22 to 32 C, low humidity. Peak time for Saigon, the delta and Phu Quoc." } },
    { month: 2, byRegion: { north: "Cool, about 15 to 21 C, with fine drizzle and low cloud; Ha Long views are hit and miss.", central: "Turning dry and warm, about 20 to 27 C; mostly dry in Hoi An and Da Nang, with the odd shower.", south: "Dry and hot, about 23 to 33 C. Calm clear seas on Phu Quoc." } },
    { month: 3, byRegion: { north: "Warming, about 18 to 24 C, still humid and misty; terraces around Sapa are being planted.", central: "Dry, sunny and comfortable, about 22 to 29 C. One of the best months; beach weather begins.", south: "Dry and hotter, up to about 34 C." } },
    { month: 4, byRegion: { north: "Warm, about 22 to 28 C, with the first showers; a good month for Ninh Binh and Sapa.", central: "Dry and warm to hot, about 24 to 31 C; calm seas.", south: "The hottest month, about 26 to 35 C, humid before the rains." } },
    { month: 5, byRegion: { north: "Hot, about 25 to 32 C, with heavy but short storms; rice fields in Ninh Binh turn green then gold.", central: "Hot and dry, about 26 to 34 C; full beach season.", south: "Rainy season begins: hot with a downpour most afternoons." } },
    { month: 6, byRegion: { north: "Hot and wet, about 27 to 34 C; storms can cancel Ha Long cruises at short notice.", central: "Very hot and dry, up to 35 C or more; plan sights for early morning.", south: "Wet season: daily afternoon rain, green delta, rougher seas on Phu Quoc." } },
    { month: 7, byRegion: { north: "Peak heat and rain; typhoon risk on the coast.", central: "Very hot and dry; domestic holiday crowds on the beaches.", south: "Wet season with heavy afternoon showers; Phu Quoc's west coast is rough." } },
    { month: 8, byRegion: { north: "Hot and the wettest month; typhoon risk for Ha Long Bay.", central: "Hot; the first storms arrive late in the month.", south: "Wet season continues; sightseeing is fine around the showers." } },
    { month: 9, byRegion: { north: "Rain easing and heat dropping to about 25 to 31 C; rice terraces around Sapa turn gold before harvest.", central: "Rainy season starts, with typhoon risk; expect some disruption.", south: "Among the wettest months, with heavy afternoon storms." } },
    { month: 10, byRegion: { north: "The best month: dry, clear, about 22 to 29 C.", central: "Peak of the rains and typhoon season; Hoi An's Old Town often floods.", south: "Rain tapering off towards the end of the month." } },
    { month: 11, byRegion: { north: "Dry, clear and mild, about 19 to 26 C; excellent for Ha Long Bay and Ninh Binh.", central: "Still very wet, especially Hue; flooding possible in Hoi An.", south: "Dry season returns; Phu Quoc's seas calm down." } },
    { month: 12, byRegion: { north: "Cool and mostly dry, about 15 to 22 C; cold in Sapa.", central: "Rain easing through the month; cool and often overcast.", south: "Dry, sunny and at its most comfortable, about 22 to 31 C; peak season prices." } },
  ],
  experiences,
  dishes: [
    { name: "Pho", where: "Hanoi (everywhere, best in the north)", note: "Rice noodle soup with beef or chicken; in Hanoi the broth is clear and served with few herbs. A breakfast dish." },
    { name: "Bun cha", where: "Hanoi", note: "Charcoal-grilled pork patties and belly in a sweet-sour dipping broth with rice vermicelli. Lunch only at most shops." },
    { name: "Cha ca La Vong", where: "Hanoi", note: "Turmeric-marinated fish fried at the table with dill and spring onion." },
    { name: "Egg coffee (ca phe trung)", where: "Hanoi", note: "Robusta coffee under a whipped egg-yolk and condensed-milk cream." },
    { name: "Bun bo Hue", where: "Hue", note: "Spicy lemongrass beef and pork noodle soup with thick round noodles." },
    { name: "Com hen", where: "Hue", note: "Rice with baby clams, herbs, peanuts and crackling; a cheap local breakfast." },
    { name: "Banh khoai and banh beo", where: "Hue", note: "A crisp filled pancake and small steamed rice cakes from the imperial city's snack tradition." },
    { name: "Cao lau", where: "Hoi An", note: "Chewy noodles found only in Hoi An, with pork, greens and croutons and very little broth." },
    { name: "Mi Quang", where: "Da Nang and Quang Nam", note: "Wide turmeric noodles with pork, shrimp, peanuts and a rice cracker in a shallow broth." },
    { name: "Com ga Hoi An", where: "Hoi An", note: "Turmeric rice cooked in chicken stock with shredded chicken and herbs." },
    { name: "White rose dumplings (banh bao banh vac)", where: "Hoi An", note: "Translucent shrimp dumplings made by one family and sold across town." },
    { name: "Banh mi", where: "Hoi An and Saigon", note: "The baguette sandwich; Hoi An's versions are heavily filled and sauced." },
    { name: "Banh xeo", where: "Central and southern Vietnam", note: "A crisp turmeric rice-flour pancake with shrimp and bean sprouts, wrapped in greens; small in the centre, plate-sized in the south." },
    { name: "Com tam", where: "Ho Chi Minh City", note: "Broken rice with a grilled pork chop, shredded pork skin and a steamed egg cake." },
    { name: "Hu tieu", where: "Mekong Delta and Saigon", note: "Pork and seafood noodle soup of Chinese-Cambodian origin, eaten for breakfast on the boats at Cai Rang." },
    { name: "Goi cuon", where: "Southern Vietnam", note: "Fresh rice-paper rolls with shrimp, pork and herbs, dipped in peanut-hoisin sauce." },
    { name: "Ca phe sua da", where: "Everywhere", note: "Strong iced drip coffee with sweetened condensed milk." },
  ],
  events: [
    { name: "Tết (Lunar New Year)", when: "Late January to mid-February; the date moves every year with the lunar calendar. In 2027 the first day is 2027-02-06.", note: "The biggest holiday of the year. Many restaurants, shops and some sights close for three to seven days around it, transport sells out weeks ahead and prices rise. The week before is festive; the week after is quiet." },
    { name: "Hoi An lantern festival", when: "The 14th day of every lunar month (full moon), from dusk.", note: "The Old Town dims its electric lights and the river fills with floating lanterns. More crowded than a normal evening." },
    { name: "Hung Kings' Commemoration Day", when: "The 10th day of the 3rd lunar month (usually April).", note: "A public holiday; expect domestic travel peaks." },
    { name: "Reunification Day and Labour Day", when: "30 April and 1 May.", note: "A long weekend when beaches, trains and flights are at their busiest and most expensive." },
    { name: "Da Nang International Fireworks Festival", when: "Usually on several nights between June and July; dates are announced each year.", note: "Competition nights over the Han River; hotels in Da Nang fill up." },
    { name: "National Day", when: "2 September.", note: "A public holiday with domestic travel peaks around it." },
    { name: "Mid-Autumn Festival (Tết Trung Thu)", when: "The 15th day of the 8th lunar month (September or early October).", note: "Lanterns, lion dances and mooncakes; especially lively in Hanoi's Old Quarter and in Hoi An." },
  ],
  practical: {
    currency: "Vietnamese dong (VND). Cash is needed for markets, street food and small shops; cards work in hotels and larger restaurants. ATMs are common in cities. Notes have many zeros and some look alike, so count carefully.",
    tipping: "Not expected. Rounding up or 5 to 10 percent is appreciated in tourist restaurants, and a tip for guides, drivers and boat rowers is customary.",
    connectivity: "4G coverage is good along the whole coast. Tourist SIMs and eSIMs from Viettel, Vinaphone or MobiFone are cheap and sold at every international airport; free Wi-Fi is near universal in hotels and cafes.",
    transportApps: ["Grab", "Be", "Xanh SM"],
    etiquette: [
      "Cover shoulders and knees at temples, pagodas and the Ho Chi Minh Mausoleum, and take shoes off where others have.",
      "Do not touch people on the head, and avoid pointing your feet at altars or people.",
      "Ask before photographing people, especially in hill villages and at markets.",
      "Hand over money and objects with your right hand or both hands.",
      "Keep your voice down in disagreements; losing your temper gets you nowhere.",
    ],
    scams: [
      "Unmetered or rigged-meter taxis at airports and stations: book through Grab, Be or Xanh SM, or use the Mai Linh and Vinasun companies.",
      "Cyclo and boat rides quoted vaguely, then charged per person or per hour: agree the total price first.",
      "Phone and bag snatching from passing motorbikes, mainly in Ho Chi Minh City: keep phones away from the kerb.",
      "Street vendors who hand you their carrying pole or shine your shoes unasked, then demand payment for the photo or service.",
      "Restaurants without printed prices: ask before you order, especially for seafood sold by weight.",
      "Mixing up the 20,000 and 500,000 dong notes, which are both blue.",
    ],
  },
  duels: [
    duel("beach", "Lantern-lit old town", -0.3, "Beach bungalow", 0.3),
    duel("food_adventure", "Street-food crawl", 0.3, "Chef's tasting menu", -0.3),
    duel("early_bird", "Sunrise hikes", 0.3, "Slow mornings", -0.3),
    duel("nature", "Hanoi's Old Quarter on foot", -0.3, "Limestone bays by kayak", 0.3),
    duel("culture", "Imperial tombs of Hue", 0.3, "A hammock on Phu Quoc", -0.3),
    duel("nightlife", "Saigon rooftop bars", 0.3, "Quiet riverside evenings", -0.3),
    duel("crowds", "Golden Bridge at Ba Na Hills", 0.3, "An empty cove on Son Tra", -0.3),
    duel("novelty", "The classic Ha Long cruise", -0.3, "A homestay in a Sapa hill village", 0.3),
  ],
  sources: [
    S.vnTravel, S.wvVietnam, S.climate, S.holidays, S.tet, S.cuisine, S.evisa, S.rail,
    S.unescoHoiAn, S.unescoMySon, S.unescoHue, S.unescoHaLong, S.unescoTrangAn,
    S.wvHanoi, S.wvHaLong, S.wvNinhBinh, S.wvSapa, S.wvHue, S.wvDaNang, S.wvHoiAn, S.wvSaigon, S.wvCanTho, S.wvPhuQuoc,
    S.hoiAnOfficial, S.daNangOfficial, S.hueOfficial,
  ],
};

/** Photo keys: `activity:<id>`, `duel:<label>`, `area:<baseId>:<area name>`. */
export const VIETNAM_PHOTOS: Readonly<Record<string, string>> = PHOTOS;

function withPhotos(pack: DestinationPack): DestinationPack {
  return {
    ...pack,
    experiences: pack.experiences.map((e) => {
      const url = PHOTOS[`activity:${e.id}`];
      return url && e.photos.length === 0 ? { ...e, photos: [url] } : e;
    }),
  };
}

export const vietnam: DestinationPack = withPhotos(DestinationPack.parse(raw));
