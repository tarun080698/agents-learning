import { findPack } from "@trip/knowledge";
import { DestinationPack, TRAITS, type AgentInput, type AgentOutput } from "@trip/protocol";
import { z } from "zod";
import { agentLoop, userContent, type RunCtx } from "../claude";
import { slug } from "../shared/text";
import { PlaceRegistry, placesSearchTool } from "../shared/tools";
import { SourceLedger, WireSource, WireTags, toTraitTags } from "../shared/wire";
import { SYSTEM } from "./prompt";

const Point = { lat: z.number(), lng: z.number() };
const Wire = z.object({
  destination: z.string(), country: z.string(), summary: z.string(),
  airports: z.array(z.object({ iata: z.string(), city: z.string(), ...Point })),
  bases: z.array(z.object({
    id: z.string(), name: z.string(), region: z.string(), ...Point, character: z.string(), minNights: z.number(), maxNights: z.number(), nearestAirport: z.string(),
    areas: z.array(z.object({ name: z.string(), character: z.string(), ...Point })), traitTags: WireTags,
  })),
  routes: z.array(z.object({ id: z.string(), name: z.string(), baseIds: z.array(z.string()), minNights: z.number(), maxNights: z.number(), entryAirport: z.string(), exitAirport: z.string(), pitch: z.string(), traitTags: WireTags })),
  transfers: z.array(z.object({ from: z.string(), to: z.string(), mode: z.string(), minutes: z.number(), costUsd: z.number() })),
  seasons: z.array(z.object({ month: z.number(), regions: z.array(z.object({ region: z.string(), note: z.string() })) })),
  experiences: z.array(z.object({
    id: z.string(), baseId: z.string(), name: z.string(), blurb: z.string(), ...Point, durationMin: z.number(),
    bestTime: z.enum(["sunrise", "morning", "midday", "afternoon", "sunset", "evening", "any"]), openDays: z.array(z.number()), openTime: z.string(), closeTime: z.string(),
    priceUsd: z.number(), needsBooking: z.boolean(), priority: z.number(), energy: z.number(), indoor: z.boolean(), traitTags: WireTags, sources: z.array(WireSource),
  })),
  dishes: z.array(z.object({ name: z.string(), where: z.string(), note: z.string() })),
  events: z.array(z.object({ name: z.string(), when: z.string(), note: z.string() })),
  practical: z.object({ currency: z.string(), tipping: z.string(), connectivity: z.string(), transportApps: z.array(z.string()), etiquette: z.array(z.string()), scams: z.array(z.string()) }),
  duels: z.array(z.object({ trait: z.enum(TRAITS), aLabel: z.string(), aDelta: z.number(), bLabel: z.string(), bDelta: z.number() })),
  sources: z.array(WireSource),
});

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const clamp01 = (n: number) => Math.min(1, Math.max(0, Math.round(n * 100) / 100));

export async function run(input: AgentInput<"pack_builder">, ctx: RunCtx): Promise<AgentOutput<"pack_builder">> {
  // A bundled pack is already verified; there is nothing to research.
  const bundled = findPack(input.destination);
  if (bundled) {
    ctx.note(`loading the ${bundled.destination} pack`);
    return bundled;
  }
  const registry = new PlaceRegistry();
  const ledger = new SourceLedger(ctx.now);
  ctx.note(`researching ${input.destination}`);

  return agentLoop({
    agent: "pack_builder", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 8, maxTokens: 32_000, softDeadlineMs: 110_000,
    tools: [placesSearchTool(registry)], onUrls: (urls) => ledger.addWeb(urls), content: userContent({ destination: input.destination, today: ctx.now.slice(0, 10) }),
    toOutput: (w) => {
      const baseIds = new Set<string>();
      const bases = w.bases.map((b) => {
        const id = slug(b.id || b.name);
        baseIds.add(id);
        return {
          id, name: b.name.trim(), region: b.region.trim().toLowerCase(), lat: b.lat, lng: b.lng, character: b.character.trim(),
          idealNights: { min: Math.max(1, Math.round(b.minNights)), max: Math.max(Math.round(b.minNights), Math.round(b.maxNights)) }, nearestAirport: b.nearestAirport.trim().toUpperCase(),
          areas: b.areas.map((a) => ({ name: a.name.trim(), character: a.character.trim(), lat: a.lat, lng: a.lng })), traitTags: toTraitTags(b.traitTags),
        };
      });
      const experiences = w.experiences.flatMap((e) => {
        const baseId = slug(e.baseId);
        const sources = ledger.stamp(e.sources, { strict: ledger.sawWebResults });
        if (!baseIds.has(baseId) || sources.length === 0) return [];
        const openDays = [...new Set(e.openDays.map((d) => Math.round(d)).filter((d) => d >= 0 && d <= 6))];
        return [{
          id: slug(e.id || e.name), baseId, placeId: null, name: e.name.trim(), blurb: e.blurb.trim(), lat: e.lat, lng: e.lng, durationMin: Math.max(15, Math.round(e.durationMin)), bestTime: e.bestTime,
          openDays: openDays.length > 0 && openDays.length < 7 ? openDays : null, openHours: HHMM.test(e.openTime) && HHMM.test(e.closeTime) ? { open: e.openTime, close: e.closeTime } : null,
          price: e.priceUsd >= 0 ? { amount: Math.round(e.priceUsd * 100) / 100, currency: "USD", basis: "per_person" as const, freshness: "estimate" as const, checkedAt: ctx.now } : null,
          needsBooking: e.needsBooking, priority: clamp01(e.priority), energy: clamp01(e.energy), indoor: e.indoor, photos: [], traitTags: toTraitTags(e.traitTags), sources,
        }];
      });
      const sources = ledger.stamp(w.sources, { strict: ledger.sawWebResults });
      const problems: string[] = [];
      if (bases.length < 2) problems.push("at least 2 bases are required");
      if (experiences.length < 6) problems.push(`only ${experiences.length} experiences have a valid baseId and a source returned by web_search in this run; at least 6 are required`);
      if (sources.length === 0) problems.push("the pack needs at least one source returned by web_search or web_fetch in this run");
      if (new Set(w.seasons.map((s) => Math.round(s.month))).size < 12) problems.push("seasons must cover all 12 months");
      if (problems.length) throw new Error(problems.join("\n"));
      const pack = {
        id: slug(w.destination || input.destination), destination: w.destination.trim() || input.destination, country: w.country.trim() || w.destination.trim(), version: 1, builtAt: ctx.now,
        summary: w.summary.trim(), airports: w.airports.map((a) => ({ iata: a.iata.trim().toUpperCase(), city: a.city.trim(), lat: a.lat, lng: a.lng })).filter((a) => /^[A-Z]{3}$/.test(a.iata)),
        bases,
        routes: w.routes.map((r) => ({ id: slug(r.id || r.name), name: r.name.trim(), baseIds: r.baseIds.map(slug).filter((id) => baseIds.has(id)), minNights: Math.round(r.minNights), maxNights: Math.round(r.maxNights), entryAirport: r.entryAirport.trim().toUpperCase(), exitAirport: r.exitAirport.trim().toUpperCase(), pitch: r.pitch.trim(), traitTags: toTraitTags(r.traitTags) })).filter((r) => r.baseIds.length > 0),
        transfers: w.transfers.map((t) => ({ from: slug(t.from), to: slug(t.to), mode: t.mode.trim(), minutes: Math.round(t.minutes), costUsd: t.costUsd >= 0 ? t.costUsd : null })).filter((t) => baseIds.has(t.from) && baseIds.has(t.to) && t.minutes > 0),
        seasons: w.seasons.map((s) => ({ month: Math.round(s.month), byRegion: Object.fromEntries(s.regions.map((r) => [r.region.trim().toLowerCase(), r.note.trim()])) })).filter((s) => s.month >= 1 && s.month <= 12).sort((a, b) => a.month - b.month),
        experiences, dishes: w.dishes, events: w.events, practical: w.practical,
        duels: w.duels.map((d) => ({ trait: d.trait, a: { label: d.aLabel.trim(), image: null, delta: Math.max(-0.5, Math.min(0.5, d.aDelta)) }, b: { label: d.bLabel.trim(), image: null, delta: Math.max(-0.5, Math.min(0.5, d.bDelta)) } })),
        sources,
      };
      return DestinationPack.parse(pack);
    },
  });
}
