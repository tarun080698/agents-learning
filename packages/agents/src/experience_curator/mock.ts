import type { Activity } from "@trip/protocol";
import { mockNow } from "../shared/mock";
import { resolvePack } from "../shared/pack";
import { normalize, source } from "../shared/text";
import type { MockFn } from "../shared/types";

const INTEREST_TRAITS: Record<string, (keyof Activity["traitTags"])[]> = {
  food: ["food_adventure"], beach: ["beach"], nature: ["nature"], culture: ["culture"], nightlife: ["nightlife"], markets: ["food_adventure", "culture"], relaxation: ["beach"],
};

const GENERIC: { key: string; name: (b: string) => string; blurb: (b: string) => string; dLat: number; dLng: number; durationMin: number; bestTime: Activity["bestTime"]; priority: number; energy: number; indoor: boolean; tags: Activity["traitTags"] }[] = [
  { key: "old-town-walk", name: (b) => `${b} old centre on foot`, blurb: (b) => `An orientation walk through the historic heart of ${b}.`, dLat: 0.001, dLng: 0.001, durationMin: 150, bestTime: "morning", priority: 0.9, energy: 0.4, indoor: false, tags: { culture: 0.8, walkability: 0.9, crowds: 0.6 } },
  { key: "central-market", name: (b) => `${b} central market`, blurb: () => "The main market hall: produce, snacks and a quick local lunch.", dLat: -0.003, dLng: 0.004, durationMin: 75, bestTime: "morning", priority: 0.6, energy: 0.25, indoor: true, tags: { food_adventure: 0.8, crowds: 0.7, culture: 0.5 } },
  { key: "signature-museum", name: (b) => `${b}'s main museum`, blurb: () => "The city's signature collection; a good rainy-day anchor.", dLat: 0.006, dLng: -0.005, durationMin: 120, bestTime: "afternoon", priority: 0.7, energy: 0.3, indoor: true, tags: { culture: 0.9, crowds: 0.5 } },
  { key: "sunset-viewpoint", name: (b) => `Sunset viewpoint over ${b}`, blurb: () => "A short climb or lift to the best view in town for golden hour.", dLat: 0.012, dLng: 0.009, durationMin: 75, bestTime: "sunset", priority: 0.65, energy: 0.35, indoor: false, tags: { nature: 0.6, crowds: 0.5 } },
  { key: "food-evening", name: (b) => `Neighbourhood food evening in ${b}`, blurb: () => "Three or four stops for the dishes locals queue for.", dLat: -0.005, dLng: -0.004, durationMin: 180, bestTime: "evening", priority: 0.7, energy: 0.3, indoor: false, tags: { food_adventure: 0.9, nightlife: 0.5 } },
];

export const mock: MockFn<"experience_curator"> = (input) => {
  const { brief, route } = input;
  const pack = resolvePack(input.pack, brief, route);
  const baseIds = new Set(route.bases.map((b) => b.id));
  const avoid = brief.hard.avoid.map(normalize).filter(Boolean);
  const boosted = new Set(brief.interests.flatMap((i) => INTEREST_TRAITS[i] ?? []));
  const retrievedAt = mockNow();

  let activities: Activity[] = (pack?.experiences ?? [])
    .filter((e) => baseIds.has(e.baseId))
    .filter((e) => !avoid.some((a) => normalize(e.name).includes(a)))
    .map((e) => {
      const bump = [...boosted].some((t) => (e.traitTags[t] ?? 0) >= 0.7) ? 0.1 : 0;
      const must = brief.hard.mustDo.some((m) => normalize(e.name).includes(normalize(m)) || normalize(m).includes(normalize(e.name)));
      return { ...e, priority: Math.min(1, Math.round((e.priority + bump + (must ? 0.3 : 0)) * 100) / 100) };
    });

  for (const base of route.bases) {
    if (activities.filter((a) => a.baseId === base.id).length >= 3) continue;
    const wiki = source(`https://en.wikivoyage.org/wiki/${encodeURIComponent(base.name.replace(/ /g, "_"))}`, `${base.name} travel guide (Wikivoyage)`, retrievedAt);
    for (const g of GENERIC) {
      const id = `${base.id}-${g.key}`;
      if (activities.some((a) => a.id === id)) continue;
      activities.push({
        id, baseId: base.id, placeId: null, name: g.name(base.name), blurb: g.blurb(base.name), lat: base.lat + g.dLat, lng: base.lng + g.dLng, durationMin: g.durationMin,
        bestTime: g.bestTime, openDays: null, openHours: null, price: null, needsBooking: false, priority: g.priority, energy: g.energy, indoor: g.indoor, photos: [], traitTags: g.tags, sources: [wiki],
      });
    }
  }
  activities = activities.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

  const names = route.bases.map((b) => b.name);
  return {
    output: { activities },
    notes: [`collecting what is worth doing in ${names.join(" and ")}`, "checking opening days and hours", `ranking ${activities.length} activities for the day planner`],
  };
};
