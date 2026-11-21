import { AIRPORTS, cleanPlaceName, locatePlace, nearestAirport } from "@trip/knowledge";
import type { Base, DestinationPack, RouteData, Source, TasteProfile, Trait } from "@trip/protocol";
import { monthName, monthOf } from "../shared/dates";
import { findGazetteer } from "../shared/gazetteer";
import { mockNow } from "../shared/mock";
import { resolvePack, sourcesForBase } from "../shared/pack";
import { DEMO, demoSource } from "../shared/demo";
import { joinList, numberWord, slug } from "../shared/text";
import type { MockFn } from "../shared/types";

type Shape = { id: string; title: string; data: RouteData; sources: Source[] };
type PackRoute = DestinationPack["routes"][number];

const TRADEOFFS: Record<string, { pros: string[]; cons: string[] }> = {
  north: { pros: ["The country's best street food", "A night among the islands of Ha Long Bay"], cons: ["Cool and often misty from January to March", "About 2.5 hours by road each way to the bay"] },
  central: { pros: ["One airport and no internal flights", "Old Town evenings on foot, beach 15 minutes away", "A 45-minute transfer is the only travel day"], cons: ["Skips Hanoi and Saigon", "Heavy rain and flooding from October to December"] },
  "central-heritage": { pros: ["Three World Heritage sites in one region", "The Hai Van Pass drive"], cons: ["Hue is the wettest city in Vietnam from September to December", "Two transfers"] },
  south: { pros: ["Big-city energy and nightlife", "Dawn floating market in the delta"], cons: ["Hot all year", "About 3.5 hours by road to Can Tho"] },
  "north-central": { pros: ["Capital, bay and heritage coast in one trip", "Open-jaw flights save a day"], cons: ["One domestic flight", "Three or four hotel changes"] },
  "full-length": { pros: ["Every headline sight from north to south"], cons: ["Two domestic flights", "A fast pace with five or six bases"] },
  "north-mountains": { pros: ["Terraced valleys and village treks", "Karst rivers in Ninh Binh"], cons: ["A 5.5-hour road journey to Sapa each way", "Cold and cloudy in winter"] },
};

/** Months when a region is at its best / worst (used for the season note and a small ranking nudge). */
const GOOD: Record<string, number[]> = { north: [3, 4, 10, 11, 12], central: [2, 3, 4, 5, 6, 7, 8], south: [12, 1, 2, 3, 4] };
const BAD: Record<string, number[]> = { north: [6, 7, 8], central: [10, 11], south: [9] };

function maxBasesFor(nights: number): number {
  return nights <= 4 ? 2 : nights <= 7 ? 3 : nights <= 10 ? 4 : 6;
}

function allocate(pack: DestinationPack, route: PackRoute, nights: number): Base[] {
  const picked: { base: DestinationPack["bases"][number]; nights: number }[] = [];
  let used = 0;
  for (const id of route.baseIds) {
    const base = pack.bases.find((b) => b.id === id);
    if (!base || picked.length >= maxBasesFor(nights)) continue;
    const min = Math.max(1, Math.round(base.idealNights.min));
    if (picked.length > 0 && used + min > nights) continue;
    picked.push({ base, nights: Math.min(min, Math.max(1, nights - used)) });
    used += picked[picked.length - 1]!.nights;
  }
  let guard = 0;
  while (used < nights && guard++ < 100) {
    const next = picked.find((p) => p.nights < p.base.idealNights.max) ?? picked[0]!;
    next.nights += 1;
    used += 1;
  }
  return picked.map(({ base, nights: n }) => ({ id: base.id, name: base.name, nights: n, lat: base.lat, lng: base.lng, why: base.character.split(". ")[0]!.replace(/\.$/, "") + "." }));
}

function tasteScore(tags: Partial<Record<Trait, number>>, taste: TasteProfile): number {
  let score = 0;
  for (const [trait, value] of Object.entries(tags) as [Trait, number][]) {
    const t = taste.traits[trait];
    if (!t) continue;
    score += (t.mean - 0.5) * (value - 0.5) * (1 - t.uncertainty * 0.5);
  }
  return score;
}

function packShapes(pack: DestinationPack, nights: number, month: number | null, taste: TasteProfile, avoid: string[]): { shapes: Shape[]; recommendedId: string; because: string } {
  const fit = (r: PackRoute) => (nights < r.minNights ? r.minNights - nights : nights > r.maxNights ? nights - r.maxNights : 0);
  const regionOf = (r: PackRoute) => pack.bases.find((b) => b.id === r.baseIds[0])?.region ?? "";
  const allowed = pack.routes.filter((r) => !avoid.some((a) => a.length > 2 && (r.name.toLowerCase().includes(a) || r.baseIds.some((b) => b.includes(slug(a))))));
  const scored = (allowed.length >= 2 ? allowed : pack.routes)
    .map((r) => {
      const region = regionOf(r);
      const season = month ? (GOOD[region]?.includes(month) ? 0.08 : BAD[region]?.includes(month) ? -0.12 : 0) : 0;
      const simple = r.entryAirport === r.exitAirport && r.baseIds.length <= 2 ? 0.05 : 0;
      return { r, miss: fit(r), score: tasteScore(r.traitTags, taste) + season + simple };
    })
    .sort((a, b) => a.miss - b.miss || b.score - a.score || a.r.id.localeCompare(b.r.id));
  const chosen = scored.slice(0, 3);
  const shapes: Shape[] = chosen.map(({ r }) => {
    const bases = allocate(pack, r, nights);
    const region = regionOf(r);
    const last = pack.bases.find((b) => b.id === bases[bases.length - 1]!.id);
    const trimmed = bases.length < r.baseIds.length;
    const exit = !trimmed || bases.some((b) => pack.bases.find((pb) => pb.id === b.id)?.nearestAirport === r.exitAirport) ? r.exitAirport : last?.nearestAirport ?? r.exitAirport;
    const seasonText = month ? pack.seasons.find((s) => s.month === month)?.byRegion[region] : null;
    const highlights = pack.experiences.filter((e) => bases.some((b) => b.id === e.baseId)).sort((a, b) => b.priority - a.priority).slice(0, 4).map((e) => e.name);
    const data: RouteData = {
      kind: "route", name: r.name, bases, entryAirport: r.entryAirport, exitAirport: exit,
      seasonNote: seasonText ? `${monthName(month!)}: ${seasonText}` : r.pitch,
      highlights, tradeoffs: TRADEOFFS[r.id] ?? { pros: [r.pitch], cons: [] }, traitTags: r.traitTags,
    };
    const sources = [...bases.flatMap((b) => sourcesForBase(pack, b.id, 1)), pack.sources[0]!].filter((s, i, all) => all.findIndex((x) => x.url === s.url) === i);
    return { id: `route-${r.id}`, title: `${r.name} · ${bases.map((b) => `${b.name} ${b.nights}N`).join(" + ")}`, data, sources };
  });
  const top = chosen.slice().sort((a, b) => a.miss - b.miss || b.score - a.score)[0]!;
  const rec = shapes.find((s) => s.id === `route-${top.r.id}`)!;
  const tastes: string[] = [];
  const mean = (t: Trait) => taste.traits[t]?.mean ?? 0.5;
  if (mean("beach") < 0.45 || mean("culture") > 0.55) tastes.push("old towns");
  if (mean("early_bird") < 0.45 || mean("pace") < 0.45) tastes.push("slow mornings");
  if (mean("beach") > 0.55) tastes.push("beach time");
  if (mean("food_adventure") > 0.55) tastes.push("street food");
  const lead = tastes.length ? `because you chose ${joinList(tastes.slice(0, 2))}` : `because it fits ${numberWord(nights)} nights without rushing`;
  const logistics = rec.data.entryAirport === rec.data.exitAirport && rec.data.bases.length <= 2 ? "; one airport and no internal flights" : "";
  const because = `I'd go ${rec.data.name.toLowerCase()}, ${lead}${logistics}.`;
  return { shapes, recommendedId: rec.id, because };
}

/**
 * No pack for this destination: two demo shapes built from the brief itself. One base at the destination's own
 * coordinates (a country resolves to its main city), flying into the airport a visitor would use. Nothing here is
 * borrowed from another destination, and every title says it is demo data.
 */
function genericShapes(query: string, nights: number, retrievedAt: string): { shapes: Shape[]; recommendedId: string; because: string } {
  const gaz = findGazetteer(query);
  const located = locatePlace(query) ?? (gaz?.bases[0] ? locatePlace(gaz.bases[0].name) : null);
  const name = located?.name ?? gaz?.bases[0]?.name ?? (cleanPlaceName(query) || "Your destination");
  const lat = located?.lat ?? gaz?.bases[0]?.lat ?? 0;
  const lng = located?.lng ?? gaz?.bases[0]?.lng ?? 0;
  const airport = located?.airport ?? (gaz && AIRPORTS[gaz.airport] ? gaz.airport : null) ?? (lat !== 0 || lng !== 0 ? nearestAirport({ lat, lng }, 400)?.iata ?? null : null) ?? "XXX";
  const id = slug(name) || "base";
  const sources = [demoSource(name, retrievedAt)];
  const base = (why: string): Base => ({ id, name, nights, lat, lng, why });
  const season = `${DEMO}: the season was not checked.`;
  const shapes: Shape[] = [
    {
      id: `route-${id}-base`, title: `${name} · ${nights}N in one base · ${DEMO}`,
      data: {
        kind: "route", name, bases: [base(`${DEMO}: one base for all ${numberWord(nights)} nights.`)], entryAirport: airport, exitAirport: airport, seasonNote: season,
        highlights: [`${name} at an easy pace (${DEMO.toLowerCase()})`, "Everything from one hotel"],
        tradeoffs: { pros: ["No hotel changes", "Unhurried"], cons: ["Stays within the city"] }, traitTags: { pace: 0.3, walkability: 0.7, culture: 0.6 },
      },
      sources,
    },
    {
      id: `route-${id}-around`, title: `${name} with a day trip · ${nights}N · ${DEMO}`,
      data: {
        kind: "route", name: `${name} and around`, bases: [base(`${DEMO}: the same base, with a day out of town.`)], entryAirport: airport, exitAirport: airport, seasonNote: season,
        highlights: [`${name} highlights (${DEMO.toLowerCase()})`, "One day trip out of town"],
        tradeoffs: { pros: ["Sees more of the area"], cons: ["One long day", "Less downtime"] }, traitTags: { pace: 0.7, nature: 0.5, novelty: 0.5, walkability: 0.4 },
      },
      sources,
    },
  ];
  return { shapes, recommendedId: shapes[0]!.id, because: `I'd keep it to one base in ${name}, because ${numberWord(nights)} nights go further without a travel day. This is demo data, not research.` };
}

export const mock: MockFn<"strategist"> = (input) => {
  const { brief, taste } = input;
  const nights = Math.max(1, brief.nights ?? 4);
  const month = brief.dates.start ? monthOf(brief.dates.start) : null;
  const pack = resolvePack(input.pack, brief);
  const query = brief.destination?.query ?? "your destination";
  const result = pack && pack.routes.length >= 2
    ? packShapes(pack, nights, month, taste, brief.hard.avoid.map((a) => a.toLowerCase()))
    : genericShapes(query, nights, mockNow());
  return {
    output: result,
    notes: [pack ? `reading the ${pack.destination} pack` : `sketching routes for ${query}`, `fitting bases into ${numberWord(nights)} nights`, month ? `checking ${monthName(month)} weather by region` : "comparing shapes"],
  };
};
