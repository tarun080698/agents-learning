import type { Activity } from "@trip/protocol";
import { mockNow } from "../shared/mock";
import { resolvePack } from "../shared/pack";
import { DEMO, demoSource } from "../shared/demo";
import { normalize } from "../shared/text";
import type { MockFn } from "../shared/types";

const INTEREST_TRAITS: Record<string, (keyof Activity["traitTags"])[]> = {
  food: ["food_adventure"], beach: ["beach"], nature: ["nature"], culture: ["culture"], nightlife: ["nightlife"], markets: ["food_adventure", "culture"], relaxation: ["beach"],
};

const GENERIC: { key: string; name: (b: string) => string; blurb: (b: string) => string; dLat: number; dLng: number; durationMin: number; bestTime: Activity["bestTime"]; priority: number; energy: number; indoor: boolean; tags: Activity["traitTags"]; waypoints?: (b: string) => { name: string; note: string }[] }[] = [
  { key: "old-town-walk", name: (b) => `Demo: ${b} centre on foot`, blurb: (b) => `${DEMO}: an orientation walk through the centre of ${b}. No sight was looked up.`, dLat: 0.001, dLng: 0.001, durationMin: 150, bestTime: "morning", priority: 0.9, energy: 0.4, indoor: false, tags: { culture: 0.8, walkability: 0.9, crowds: 0.6 }, waypoints: (b) => [{ name: `Demo: the main square of ${b}`, note: `${DEMO}: where the walk starts. No place was looked up.` }, { name: `Demo: the oldest street in ${b}`, note: `${DEMO}: the middle of the walk. No place was looked up.` }, { name: `Demo: a viewpoint over ${b}`, note: `${DEMO}: where the walk ends. No place was looked up.` }] },
  { key: "central-market", name: (b) => `Demo: a food market in ${b}`, blurb: () => `${DEMO}: a market visit with a quick local lunch. No venue was looked up.`, dLat: -0.003, dLng: 0.004, durationMin: 75, bestTime: "morning", priority: 0.6, energy: 0.25, indoor: true, tags: { food_adventure: 0.8, crowds: 0.7, culture: 0.5 } },
  { key: "signature-museum", name: (b) => `Demo: a museum in ${b}`, blurb: () => `${DEMO}: a museum visit as a rainy-day anchor. No venue was looked up.`, dLat: 0.006, dLng: -0.005, durationMin: 120, bestTime: "afternoon", priority: 0.7, energy: 0.3, indoor: true, tags: { culture: 0.9, crowds: 0.5 } },
  { key: "sunset-viewpoint", name: (b) => `Demo: a sunset view over ${b}`, blurb: () => `${DEMO}: a viewpoint for golden hour. No place was looked up.`, dLat: 0.012, dLng: 0.009, durationMin: 75, bestTime: "sunset", priority: 0.65, energy: 0.35, indoor: false, tags: { nature: 0.6, crowds: 0.5 } },
  { key: "waterfront-walk", name: (b) => `Demo: a walk in a park or along the water in ${b}`, blurb: () => `${DEMO}: an easy outdoor hour. No place was looked up.`, dLat: 0.009, dLng: -0.011, durationMin: 90, bestTime: "morning", priority: 0.55, energy: 0.3, indoor: false, tags: { nature: 0.6, pace: 0.3 }, waypoints: (b) => [{ name: `Demo: the park gate in ${b}`, note: `${DEMO}: the start. No place was looked up.` }, { name: `Demo: the waterside path in ${b}`, note: `${DEMO}: the easy stretch. No place was looked up.` }] },
  { key: "neighbourhood", name: (b) => `Demo: a neighbourhood away from the centre of ${b}`, blurb: () => `${DEMO}: an afternoon in a residential quarter with cafes and small shops. No place was looked up.`, dLat: -0.014, dLng: 0.012, durationMin: 120, bestTime: "afternoon", priority: 0.5, energy: 0.3, indoor: false, tags: { novelty: 0.7, crowds: 0.2, walkability: 0.7 } },
  { key: "landmark", name: (b) => `Demo: a landmark building in ${b}`, blurb: () => `${DEMO}: the one sight most visitors come for. No sight was looked up.`, dLat: 0.004, dLng: 0.006, durationMin: 90, bestTime: "any", priority: 0.75, energy: 0.3, indoor: true, tags: { culture: 0.7, crowds: 0.8 } },
  { key: "gallery", name: (b) => `Demo: a gallery or small museum in ${b}`, blurb: () => `${DEMO}: a quieter second museum. No venue was looked up.`, dLat: -0.008, dLng: -0.009, durationMin: 90, bestTime: "any", priority: 0.45, energy: 0.25, indoor: true, tags: { culture: 0.8, crowds: 0.3, novelty: 0.5 } },
  { key: "day-trip", name: (b) => `Demo: a half-day trip out of ${b}`, blurb: () => `${DEMO}: a morning outside the city. No destination was looked up.`, dLat: 0.11, dLng: -0.09, durationMin: 240, bestTime: "morning", priority: 0.5, energy: 0.6, indoor: false, tags: { nature: 0.7, pace: 0.7, novelty: 0.6 }, waypoints: (b) => [{ name: `Demo: a village outside ${b}`, note: `${DEMO}: the first stop. No place was looked up.` }, { name: `Demo: a lookout outside ${b}`, note: `${DEMO}: the turnaround. No place was looked up.` }] },
  { key: "food-evening", name: (b) => `Demo: a food evening in ${b}`, blurb: () => `${DEMO}: an evening of local dishes. No venue was looked up.`, dLat: -0.005, dLng: -0.004, durationMin: 180, bestTime: "evening", priority: 0.7, energy: 0.3, indoor: false, tags: { food_adventure: 0.9, nightlife: 0.5 }, waypoints: (b) => [{ name: `Demo: a street-food lane in ${b}`, note: `${DEMO}: the first plates. No venue was looked up.` }, { name: `Demo: a dessert stall in ${b}`, note: `${DEMO}: the last stop. No venue was looked up.` }] },
];

export const mock: MockFn<"experience_curator"> = (input) => {
  const { brief, route } = input;
  if (input.find) {
    // A look-up for one named thing: demo data stands in for the search, and says so. "nowhere" is never found.
    const f = input.find;
    const base = route.bases.find((b) => b.id === f.baseId) ?? route.bases[0]!;
    const missing = /\bnowhere\b|\bdoes not exist\b/i.test(f.name);
    const made: Activity = {
      id: `${base.id}-found-${normalize(f.name).replace(/\s+/g, "-").slice(0, 40)}`, baseId: base.id, placeId: null, name: `Demo: ${f.name}`, blurb: `${DEMO}: stands in for "${f.name}" in ${base.name}. Nothing was looked up.`,
      lat: base.lat + 0.004, lng: base.lng - 0.003, durationMin: 75, bestTime: "any", openDays: null, openHours: null, price: null, needsBooking: false, priority: 0.9, energy: 0.3, indoor: false, photos: [], traitTags: {},
      sources: [demoSource(base.name, mockNow())], description: `${DEMO}: stands in for "${f.name}". In a real plan this line says what to see there, how long to allow and one practical tip.`,
    };
    return { output: { activities: [...f.known, ...(missing ? [] : [made])] }, notes: [`looking up ${f.name} in ${base.name}`] };
  }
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
    const wiki = demoSource(base.name, retrievedAt);
    const located = base.lat !== 0 || base.lng !== 0;
    for (const g of GENERIC) {
      const id = `${base.id}-${g.key}`;
      if (activities.some((a) => a.id === id)) continue;
      activities.push({
        id, baseId: base.id, placeId: null, name: g.name(base.name), blurb: g.blurb(base.name), lat: located ? base.lat + g.dLat : 0, lng: located ? base.lng + g.dLng : 0, durationMin: g.durationMin,
        bestTime: g.bestTime, openDays: null, openHours: null, price: null, needsBooking: false, priority: g.priority, energy: g.energy, indoor: g.indoor, photos: [], traitTags: g.tags, sources: [wiki],
        description: `${g.blurb(base.name)} Allow about ${g.durationMin >= 90 ? `${Math.round(g.durationMin / 30) / 2} h` : `${g.durationMin} min`}; in a real plan this line says what to see, what to try and one practical tip.`,
        ...(g.waypoints ? { waypoints: g.waypoints(base.name) } : {}),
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
