import { VIETNAM_PHOTOS } from "@trip/knowledge";
import type { Source, StayData, TraitTags } from "@trip/protocol";
import { mockNow } from "../shared/mock";
import { resolvePack, sourcesForBase } from "../shared/pack";
import { DEMO, demoSource } from "../shared/demo";
import { normalize, slug } from "../shared/text";
import type { MockFn } from "../shared/types";
import { applyMusts, mustHaves } from "./musts";

type Candidate = { id: string; title: string; data: StayData; sources: Source[] };
interface Fixture { key: string; name: string; area: string; lat: number; lng: number; rating: number | null; reviews: number | null; price: number; walk: number; facts: string[]; tags: TraitTags }

/** Placeholder stays for a destination without a pack, named after the place itself and priced from the brief's budget band. */
const DEMO_KINDS: { key: string; name: (c: string) => string; area: (c: string) => string; factor: number; walk: number; dLat: number; dLng: number; facts: string[]; tags: TraitTags }[] = [
  { key: "centre", name: (c) => `Demo stay near ${c} centre`, area: (c) => `Central ${c}`, factor: 1, walk: 6, dLat: 0.002, dLng: -0.002, facts: ["Mid-range, walkable to the centre"], tags: { comfort: 0.6, walkability: 0.8, budget: 0.5 } },
  { key: "budget", name: (c) => `Demo budget stay in ${c}`, area: (c) => `${c}, a few stops out`, factor: 0.55, walk: 18, dLat: -0.012, dLng: 0.009, facts: ["Lowest nightly rate of the three"], tags: { budget: 0.2, comfort: 0.4, walkability: 0.5 } },
  { key: "boutique", name: (c) => `Demo boutique stay in ${c}`, area: (c) => `Central ${c}`, factor: 1.4, walk: 10, dLat: 0.006, dLng: 0.005, facts: ["Larger rooms, higher rate"], tags: { comfort: 0.85, budget: 0.75, novelty: 0.5, walkability: 0.65 } },
];

/** Illustrative properties (descriptive names, no real brands) placed in real neighbourhoods of each base. */
const FIXTURES: Record<string, { areaNote: string; stays: Fixture[] }> = {
  "hoi-an": {
    areaNote: "An Hoi, the islet facing the Old Town: you can walk to the lanterns at night and sleep on a quiet lane. Tra Que and An Bang trade that walk for herb gardens or sand.",
    stays: [
      { key: "riverside-boutique", name: "Riverside boutique, An Hoi", area: "An Hoi", lat: 15.8752, lng: 108.3248, rating: 4.6, reviews: 1240, price: 78, walk: 8,
        facts: ["8-min walk to the Old Town over the footbridge", "River-view rooms and a small pool", "Free bicycles", "Night market around the corner, quiet after 22:00"],
        tags: { walkability: 0.85, comfort: 0.7, culture: 0.7, crowds: 0.5, budget: 0.5, beach: 0.2, nightlife: 0.4, novelty: 0.3 } },
      { key: "garden-homestay", name: "Garden homestay, Tra Que", area: "Tra Que", lat: 15.9004, lng: 108.3372, rating: 4.8, reviews: 410, price: 41, walk: 35,
        facts: ["Free bikes: 10 minutes to the Old Town or the beach", "Family-run, breakfast from the herb garden", "Four rooms around a courtyard"],
        tags: { budget: 0.2, novelty: 0.65, nature: 0.6, walkability: 0.3, comfort: 0.45, pace: 0.2, crowds: 0.15 } },
      { key: "beach-villa", name: "Beach villa, An Bang", area: "An Bang Beach", lat: 15.9128, lng: 108.3415, rating: 4.5, reviews: 620, price: 96, walk: 55,
        facts: ["Pool on the sand", "15 minutes by taxi to the Old Town", "Seafood shacks a short walk along the beach"],
        tags: { beach: 0.95, comfort: 0.8, walkability: 0.2, budget: 0.7, nature: 0.5, pace: 0.15 } },
      { key: "heritage-house", name: "Heritage house, Old Town", area: "Old Town", lat: 15.8776, lng: 108.329, rating: 4.4, reviews: 980, price: 112, walk: 2,
        facts: ["Inside the car-free heritage core", "A restored 19th-century merchant house", "Lively street until about 22:00"],
        tags: { walkability: 0.98, culture: 0.9, crowds: 0.8, comfort: 0.65, budget: 0.75, nightlife: 0.45 } },
      { key: "ricefield-retreat", name: "Rice-field retreat, Cam Chau", area: "Cam Chau and Cam Thanh", lat: 15.8815, lng: 108.352, rating: 4.7, reviews: 530, price: 58, walk: 22,
        facts: ["Pool facing the paddies", "Free bikes: 8 minutes to the Old Town", "Very quiet at night"],
        tags: { nature: 0.7, pace: 0.2, comfort: 0.6, walkability: 0.5, budget: 0.35, novelty: 0.45, crowds: 0.2 } },
    ],
  },
  "da-nang": {
    areaNote: "My Khe for a single night: the beach is across the road, the airport is 15 minutes away and the Dragon Bridge is a short ride. The riverfront suits anyone who would rather walk to dinner and the bridges.",
    stays: [
      // Walk times here are to the My Khe seafront, the part of town this one night is planned around.
      { key: "beachfront-my-khe", name: "Beachfront, My Khe", area: "My Khe Beach", lat: 16.0605, lng: 108.2465, rating: 4.6, reviews: 2210, price: 65, walk: 4,
        facts: ["Sea-view rooms across the road from My Khe Beach", "6 minutes by car from the Dragon Bridge", "Rooftop pool", "15 minutes to the airport"],
        tags: { beach: 0.7, comfort: 0.7, walkability: 0.7, budget: 0.45, nightlife: 0.4, crowds: 0.5 } },
      { key: "city-hotel", name: "City hotel, Hai Chau", area: "Han riverfront (Hai Chau)", lat: 16.0672, lng: 108.2218, rating: 4.4, reviews: 1500, price: 38, walk: 32,
        facts: ["5-min walk to Han Market and the riverfront", "A 10-minute ride to the beach", "10 minutes to the airport", "Plain, clean rooms"],
        tags: { budget: 0.15, walkability: 0.5, comfort: 0.35, culture: 0.4, beach: 0.1, crowds: 0.6 } },
      { key: "riverside-loft", name: "Riverside loft, Han River", area: "Han riverfront (Hai Chau)", lat: 16.0655, lng: 108.2298, rating: 4.6, reviews: 340, price: 88, walk: 24,
        facts: ["Floor-to-ceiling view of the Dragon Bridge", "Kitchenette and a washing machine", "10-min walk to the bridge's head for the weekend show"],
        tags: { comfort: 0.8, novelty: 0.6, walkability: 0.6, budget: 0.65, nightlife: 0.55, beach: 0.3 } },
      { key: "an-thuong-guesthouse", name: "Surf-side guesthouse, An Thuong", area: "An Thuong", lat: 16.0498, lng: 108.2445, rating: 4.3, reviews: 760, price: 45, walk: 16,
        facts: ["Two blocks from the sand", "Cafes and bars on the doorstep", "Board and bike rental downstairs"],
        tags: { beach: 0.8, nightlife: 0.65, budget: 0.25, walkability: 0.6, comfort: 0.45, novelty: 0.4 } },
    ],
  },
};

const GENERIC_KINDS: { label: string; factor: number; rating: number; reviews: number; tags: TraitTags; facts: string[] }[] = [
  { label: "Boutique hotel", factor: 1, rating: 4.5, reviews: 860, tags: { comfort: 0.7, walkability: 0.75, budget: 0.5 }, facts: ["Well-reviewed mid-size hotel", "Breakfast included"] },
  { label: "Guesthouse", factor: 0.55, rating: 4.6, reviews: 420, tags: { budget: 0.2, novelty: 0.55, comfort: 0.4, walkability: 0.6 }, facts: ["Family-run, a handful of rooms", "Best value in the area"] },
  { label: "Design hotel with a view", factor: 1.35, rating: 4.4, reviews: 1320, tags: { comfort: 0.85, budget: 0.75, novelty: 0.5, walkability: 0.55 }, facts: ["Rooftop terrace", "Larger rooms"] },
  { label: "Quiet lodge", factor: 0.8, rating: 4.7, reviews: 310, tags: { pace: 0.2, nature: 0.6, comfort: 0.6, walkability: 0.35, budget: 0.4 }, facts: ["Garden setting", "Free bicycles"] },
];

const metersToWalkMin = (m: number) => Math.max(1, Math.round((m * 1.3) / 80));
function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

export const mock: MockFn<"stay_scout"> = (input) => {
  const { base, brief, budgetPerNight } = input;
  const pack = resolvePack(null, brief);
  const packBase = pack?.bases.find((b) => b.id === base.id) ?? null;
  const checkedAt = mockNow();
  // Without a pack nothing is known about this place: the stays are demo placeholders and say so.
  const demo = !pack || !packBase;
  const sources: Source[] = demo ? [demoSource(base.name, checkedAt)] : sourcesForBase(pack, base.id, 2);
  const mid = budgetPerNight.max > 0 ? (budgetPerNight.min + budgetPerNight.max) / 2 : 80;

  let fixtures: Fixture[];
  let areaNote: string;
  const known = demo ? undefined : FIXTURES[base.id];
  if (known) {
    fixtures = known.stays;
    areaNote = known.areaNote;
  } else if (demo) {
    const located = base.lat !== 0 || base.lng !== 0;
    fixtures = DEMO_KINDS.map((kind) => ({
      key: slug(`demo-${kind.key}`), name: kind.name(base.name), area: kind.area(base.name),
      lat: located ? base.lat + kind.dLat : 0, lng: located ? base.lng + kind.dLng : 0,
      rating: null, reviews: null, price: Math.max(18, Math.round((mid * kind.factor) / 5) * 5), walk: kind.walk,
      facts: [`${DEMO}: a placeholder, not a real property`, ...kind.facts], tags: kind.tags,
    }));
    areaNote = `${DEMO}: placeholder stays around the centre of ${base.name}. No property, price or rating was looked up.`;
  } else {
    const areas = packBase?.areas.length ? packBase.areas : [
      { name: `Central ${base.name}`, character: "Walkable to the main sights.", lat: base.lat + 0.002, lng: base.lng - 0.002 },
      { name: `${base.name} old quarter`, character: "Older streets with small guesthouses.", lat: base.lat - 0.004, lng: base.lng + 0.003 },
      { name: `${base.name} waterfront`, character: "Newer hotels with views.", lat: base.lat + 0.008, lng: base.lng + 0.007 },
    ];
    fixtures = areas.slice(0, 4).map((area, i) => {
      const kind = GENERIC_KINDS[i % GENERIC_KINDS.length]!;
      const walk = metersToWalkMin(distanceM(area, base));
      return {
        key: slug(`${kind.label}-${area.name}`), name: `${kind.label}, ${area.name.replace(/\s*\(.*\)/, "")}`, area: area.name, lat: area.lat, lng: area.lng,
        rating: kind.rating, reviews: kind.reviews, price: Math.max(18, Math.round(mid * kind.factor)), walk,
        facts: [area.character, ...kind.facts], tags: kind.tags,
      };
    });
    areaNote = `${areas[0]!.name}: ${areas[0]!.character} The other picks trade that location for price or quiet.`;
  }

  const excluded = input.excludeNames.map(normalize);
  let candidates: Candidate[] = fixtures
    .filter((f) => !excluded.some((x) => x && (normalize(f.name).includes(x) || x.includes(normalize(f.name)))))
    .map((f) => {
      const photo = VIETNAM_PHOTOS[`area:${base.id}:${f.area}`];
      const data: StayData = {
        kind: "stay", baseId: base.id, placeId: null, name: f.name, area: f.area, lat: f.lat, lng: f.lng, rating: f.rating, reviewCount: f.reviews,
        price: { amount: f.price, currency: "USD", basis: "per_night", freshness: "estimate", checkedAt },
        walkMinToCenter: f.walk, facts: f.facts, photos: photo ? [photo] : [], traitTags: f.tags, bookingUrl: null,
      };
      return { id: `stay-${base.id}-${f.key}`, title: f.name, data, sources };
    });

  const wants = input.constraints.join(" ").toLowerCase();
  const keepIfAny = (next: Candidate[]) => (next.length > 0 ? next : candidates);
  if (budgetPerNight.max > 0) candidates = keepIfAny(candidates.filter((c) => c.data.price.amount <= budgetPerNight.max * 1.5));
  const walkCap = wants.match(/(\d{1,2})\s*[- ]?min/);
  if (walkCap && /walk/.test(wants)) candidates = keepIfAny(candidates.filter((c) => (c.data.walkMinToCenter ?? 99) <= Number(walkCap[1])));
  const priceCap = wants.match(/(?:under|below|max|<=?)\s*\$\s*(\d[\d,]*)/);
  if (priceCap) candidates = keepIfAny(candidates.filter((c) => c.data.price.amount <= Number(priceCap[1]!.replace(/,/g, ""))));
  if (/\b(cheap|cheaper|cheapest|budget|less expensive|value)\b/.test(wants)) candidates.sort((a, b) => a.data.price.amount - b.data.price.amount);
  else if (/\b(beach|sea|ocean|sand)\b/.test(wants)) candidates.sort((a, b) => (b.data.traitTags.beach ?? 0) - (a.data.traitTags.beach ?? 0));
  else if (/\b(walk|closer|close|central|centre|center|old town)\b/.test(wants)) candidates.sort((a, b) => (a.data.walkMinToCenter ?? 99) - (b.data.walkMinToCenter ?? 99));
  else if (/\b(local|quiet|authentic|homestay)\b/.test(wants)) candidates.sort((a, b) => (b.data.traitTags.novelty ?? 0) - (a.data.traitTags.novelty ?? 0));
  else if (/\b(nicer|luxur\w*|upscale|comfort\w*|pool)\b/.test(wants)) candidates.sort((a, b) => (b.data.traitTags.comfort ?? 0) - (a.data.traitTags.comfort ?? 0));

  if (candidates.length === 0) {
    // Everything was excluded: return the first fixture again rather than nothing, flagged in the area note.
    const f = fixtures[0]!;
    candidates = [{
      id: `stay-${base.id}-${f.key}`, title: f.name, sources,
      data: { kind: "stay", baseId: base.id, placeId: null, name: f.name, area: f.area, lat: f.lat, lng: f.lng, rating: f.rating, reviewCount: f.reviews, price: { amount: f.price, currency: "USD", basis: "per_night", freshness: "estimate", checkedAt }, walkMinToCenter: f.walk, facts: f.facts, photos: [], traitTags: f.tags, bookingUrl: null },
    }];
    areaNote = `${areaNote} Nothing new matched after exclusions, so the closest fit is shown again.`;
  }

  return {
    output: { candidates: applyMusts(candidates, mustHaves(input)), areaNote },
    notes: [`choosing a neighbourhood in ${base.name}`, `shortlisting stays near ${candidates[0]!.data.area}`, "checking ratings, walk times and nightly rates"],
  };
};
