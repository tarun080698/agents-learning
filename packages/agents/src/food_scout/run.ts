import type { AgentInput, AgentOutput, DiningPick, Source } from "@trip/protocol";
import { photoUrl, places } from "@trip/tools";
import { z } from "zod";
import { agentLoop, userContent, withRunTools, type RunCtx } from "../claude";
import { resolvePack } from "../shared/pack";
import { slug } from "../shared/text";
import { PlaceRegistry, placeForModel, placesSearchTool } from "../shared/tools";
import { SourceLedger, WireSource } from "../shared/wire";
import { SYSTEM } from "./prompt";

const Wire = z.object({
  picks: z.array(z.object({
    placeId: z.string(), dayIndex: z.number(), meal: z.enum(["breakfast", "lunch", "dinner", "snack"]), dish: z.string(), why: z.string(),
    priceLevel: z.enum(["$", "$$", "$$$"]), estCostUsd: z.number(), needsBooking: z.boolean(), sources: z.array(WireSource),
  })),
  summary: z.string(),
});

export async function run(input: AgentInput<"food_scout">, ctx: RunCtx): Promise<AgentOutput<"food_scout">> {
  const { brief, route, days, taste } = input;
  const pack = resolvePack(null, brief, route);
  const registry = new PlaceRegistry();
  const ledger = new SourceLedger(ctx.now);
  const country = brief.destination?.country ?? pack?.country ?? "";
  const baseOf = (id: string) => route.bases.find((b) => b.id === id) ?? route.bases[0]!;
  const dayIndexes = new Set(days.map((d) => d.index));
  ctx.note("matching dishes to each day's route");

  // First look is one Places search per base the days use; the model searches further only for stops far from the centre.
  const usedBases = [...new Map(days.map((d) => [d.baseId, baseOf(d.baseId)])).values()].slice(0, 6);
  const diet = brief.hard.dietary.join(" ");
  const found = await withRunTools(ctx, () => Promise.all(usedBases.map(async (base): Promise<[string, Record<string, unknown>[]]> => {
    try {
      const list = await places.searchText({ query: `best ${diet ? `${diet} ` : ""}local restaurants in ${base.name}${country ? `, ${country}` : ""}`, near: { lat: base.lat, lng: base.lng }, radiusM: 6_000, includedType: "restaurant", minRating: 4.2, maxResults: 20 }, { signal: ctx.signal });
      registry.add(list);
      return [base.id, list.map(placeForModel)];
    } catch {
      return [base.id, []];
    }
  })));
  const nearbyRestaurants = Object.fromEntries(found);
  if (pack) ledger.allow(pack.sources.map((s) => s.url));

  return agentLoop({
    agent: "food_scout", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 4, tools: [placesSearchTool(registry)], web: { searches: 2, fetches: 1 }, onUrls: (urls) => ledger.addWeb(urls),
    content: userContent({
      travelers: brief.travelers, budgetLevel: brief.budget.level, dietary: brief.hard.dietary, avoid: brief.hard.avoid, interests: brief.interests, rawPrompt: brief.rawPrompt,
      taste: Object.fromEntries(Object.entries(taste.traits).filter(([, v]) => v.uncertainty <= 0.7).map(([k, v]) => [k, Math.round(v.mean * 100) / 100])),
      signatureDishes: pack?.dishes ?? null,
      days: days.map((d) => ({
        index: d.index, date: d.date, baseId: d.baseId, base: baseOf(d.baseId).name, title: d.title,
        items: d.items.map((i) => ({ type: i.type, title: i.title, start: i.start, end: i.end, lat: i.lat, lng: i.lng })),
      })),
      nearbyRestaurants,
    }),
    toOutput: (w) => {
      const picks: DiningPick[] = [];
      const used = new Set<string>();
      for (const p of w.picks) {
        const place = registry.get(p.placeId);
        const dayIndex = Math.round(p.dayIndex);
        if (!place || used.has(place.placeId) || !dayIndexes.has(dayIndex)) continue;
        if (place.businessStatus && place.businessStatus !== "OPERATIONAL") continue;
        const maps: Source[] = place.googleMapsUri ? [{ url: place.googleMapsUri, title: `${place.name} on Google Maps`, retrievedAt: ctx.now }] : [];
        const sources = [...maps, ...ledger.stamp(p.sources, { strict: true })].slice(0, 3);
        if (sources.length === 0) continue;
        used.add(place.placeId);
        picks.push({
          id: `dining-${slug(place.name)}`.slice(0, 80), dayIndex, meal: p.meal, name: place.name, placeId: place.placeId, lat: place.lat, lng: place.lng, dish: p.dish.trim() || null, why: p.why.trim(),
          priceLevel: p.priceLevel, estCost: p.estCostUsd >= 0 ? Math.round(p.estCostUsd) : null, needsBooking: p.needsBooking, rating: place.rating,
          photos: place.photoRefs.slice(0, 1).map((ref) => photoUrl(ref)), sources,
        });
      }
      if (picks.length === 0) throw new Error("No usable picks: each needs a placeId that appears in nearbyRestaurants or in a places_search result from this run, and a dayIndex from the input.");
      picks.sort((a, b) => a.dayIndex - b.dayIndex);
      const booking = picks.filter((p) => p.needsBooking).length;
      const counted = `${picks.length} place${picks.length === 1 ? "" : "s"} woven into your days, all on your route. ${booking === 0 ? "None need booking ahead." : `${booking} need${booking === 1 ? "s" : ""} booking ahead.`}`;
      // The card states counts, so that sentence is always written in code; the model adds at most one short remark.
      const remark = w.summary.trim().split(/(?<=[.!?])\s+/)[0] ?? "";
      return { picks, summary: remark && remark.length <= 140 && !/\d/.test(remark) ? `${counted} ${remark}` : counted };
    },
  });
}
