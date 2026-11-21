import type { AgentInput, AgentOutput, Discovery } from "@trip/protocol";
import { photoUrl } from "@trip/tools";
import { z } from "zod";
import { agentLoop, userContent, type RunCtx } from "../claude";
import { addDays, isIsoDate, monthName, monthOf, weekdayName } from "../shared/dates";
import { resolvePack } from "../shared/pack";
import { slug } from "../shared/text";
import { PlaceRegistry, placesSearchTool } from "../shared/tools";
import { SourceLedger, WireSource, WireTags, toTraitTags } from "../shared/wire";
import { SYSTEM } from "./prompt";

const Wire = z.object({
  discoveries: z.array(z.object({
    id: z.string(), title: z.string(), detail: z.string(), baseId: z.string(), suggestedDayIndex: z.number(),
    bestTime: z.enum(["sunrise", "morning", "midday", "afternoon", "sunset", "evening", "any"]), durationMin: z.number(), priceUsd: z.number(), placeId: z.string(),
    traitTags: WireTags, sources: z.array(WireSource),
  })),
});

export async function run(input: AgentInput<"discovery_scout">, ctx: RunCtx): Promise<AgentOutput<"discovery_scout">> {
  const { brief, route, taste } = input;
  const pack = resolvePack(null, brief, route);
  const baseIds = new Set(route.bases.map((b) => b.id));
  const registry = new PlaceRegistry();
  const ledger = new SourceLedger(ctx.now);
  const start = isIsoDate(brief.dates.start) ? brief.dates.start : null;
  const totalDays = route.bases.reduce((n, b) => n + b.nights, 0) + 1;
  const inRoute = (pack?.experiences ?? []).filter((e) => baseIds.has(e.baseId));
  if (pack) ledger.allow([...pack.sources, ...inRoute.flatMap((e) => e.sources)].map((s) => s.url));
  ctx.note("looking for what is on around your dates");

  // The calendar is computed here so the model never has to work out which weekday a date is.
  let cursor = 0;
  const calendar = route.bases.flatMap((b, bi) => {
    const days = Array.from({ length: b.nights + (bi === route.bases.length - 1 ? 1 : 0) }, (_, i) => {
      const index = cursor + i;
      const date = start ? addDays(start, index) : null;
      return { dayIndex: index, date, weekday: date ? weekdayName(date) : null, base: b.name, baseId: b.id };
    });
    cursor += b.nights;
    return days;
  });

  return agentLoop({
    agent: "discovery_scout", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 4, tools: [placesSearchTool(registry)], onUrls: (urls) => ledger.addWeb(urls),
    content: userContent(
      {
        route: { bases: route.bases.map((b) => ({ id: b.id, name: b.name, nights: b.nights, lat: b.lat, lng: b.lng })) }, calendar,
        travelMonth: start ? `${monthName(monthOf(start))} ${start.slice(0, 4)}` : brief.dates.hint, travelers: brief.travelers, interests: brief.interests, hard: brief.hard,
        taste: Object.fromEntries(Object.entries(taste.traits).filter(([, v]) => v.uncertainty <= 0.7).map(([k, v]) => [k, Math.round(v.mean * 100) / 100])),
      },
      pack ? {
        label: "destination_pack",
        data: {
          destination: pack.destination, events: pack.events,
          experiences: inRoute.map((e) => ({ id: e.id, baseId: e.baseId, name: e.name, blurb: e.blurb, bestTime: e.bestTime, openDays: e.openDays, openHours: e.openHours, durationMin: e.durationMin, priceUsd: e.price?.amount ?? null, lat: e.lat, lng: e.lng, sources: e.sources.map((s) => ({ url: s.url, title: s.title })) })),
          dishes: pack.dishes,
        },
      } : undefined,
    ),
    toOutput: (w) => {
      const discoveries: Discovery[] = [];
      const ids = new Set<string>();
      for (const d of w.discoveries) {
        if (!baseIds.has(d.baseId)) continue;
        const sources = ledger.stamp(d.sources, { strict: true });
        if (sources.length === 0) continue;
        const place = registry.get(d.placeId);
        const packMatch = inRoute.find((e) => slug(e.name) === slug(d.title) || d.id.includes(e.id));
        const id = (d.id.startsWith("discovery-") ? slug(d.id) : `discovery-${slug(d.id || d.title)}`) || `discovery-${slug(d.title)}`;
        if (ids.has(id)) continue;
        ids.add(id);
        discoveries.push({
          id, title: d.title.trim(), detail: d.detail.trim(), image: place?.photoRefs[0] ? photoUrl(place.photoRefs[0]) : packMatch?.photos[0] ?? null,
          baseId: d.baseId, suggestedDayIndex: Math.min(Math.max(0, Math.round(d.suggestedDayIndex)), totalDays - 1), bestTime: d.bestTime, durationMin: Math.max(10, Math.round(d.durationMin)),
          location: place ? { lat: place.lat, lng: place.lng } : packMatch ? { lat: packMatch.lat, lng: packMatch.lng } : null,
          price: d.priceUsd >= 0 ? { amount: Math.round(d.priceUsd * 100) / 100, currency: "USD", basis: "per_person", freshness: "estimate", checkedAt: ctx.now } : null,
          traitTags: toTraitTags(d.traitTags), sources,
        });
      }
      return { discoveries: discoveries.slice(0, 3) };
    },
  });
}
