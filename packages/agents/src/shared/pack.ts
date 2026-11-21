import { findPack, getPack } from "@trip/knowledge";
import { DestinationPack, type Brief, type RouteData, type Source } from "@trip/protocol";

/** Resolves the destination pack for a task: the one the engine passed in, else a bundled one matching the brief. */
export function resolvePack(passed: unknown, brief: Brief | null, route?: RouteData | null): DestinationPack | null {
  if (passed && typeof passed === "object") {
    const parsed = DestinationPack.safeParse(passed);
    if (parsed.success) return parsed.data;
  }
  const packId = brief?.destination?.packId;
  if (packId) {
    const byId = getPack(packId);
    if (byId) return byId;
  }
  const query = [brief?.destination?.query, brief?.destination?.country].filter(Boolean).join(" ");
  const byQuery = query ? findPack(query) : null;
  if (byQuery) return byQuery;
  if (route) {
    for (const base of route.bases) {
      const hit = findPack(base.name);
      if (hit && hit.bases.some((b) => b.id === base.id)) return hit;
    }
  }
  return null;
}

/** Pack-level sources that are about a given base (falls back to the first general sources). */
export function sourcesForBase(pack: DestinationPack, baseId: string, limit = 2): Source[] {
  const fromExperiences = pack.experiences.filter((e) => e.baseId === baseId).flatMap((e) => e.sources);
  const guide = fromExperiences.filter((s) => /wikivoyage|official/i.test(s.title));
  const seen = new Set<string>();
  const out: Source[] = [];
  for (const s of [...guide, ...fromExperiences, ...pack.sources]) {
    if (seen.has(s.url)) continue;
    seen.add(s.url);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

/** A compact pack excerpt for prompts: only what a planner needs, without long experience blurbs for other regions. */
export function packExcerpt(pack: DestinationPack, opts: { baseIds?: string[]; month?: number | null; withExperiences?: boolean } = {}): Record<string, unknown> {
  const baseIds = opts.baseIds ? new Set(opts.baseIds) : null;
  const bases = pack.bases.filter((b) => !baseIds || baseIds.has(b.id));
  return {
    id: pack.id,
    destination: pack.destination,
    summary: pack.summary,
    airports: pack.airports,
    bases: bases.map((b) => ({ id: b.id, name: b.name, region: b.region, lat: b.lat, lng: b.lng, character: b.character, idealNights: b.idealNights, nearestAirport: b.nearestAirport, areas: b.areas, traitTags: b.traitTags })),
    routes: baseIds ? undefined : pack.routes,
    transfers: pack.transfers.filter((t) => !baseIds || (baseIds.has(t.from) && baseIds.has(t.to))),
    seasons: opts.month ? pack.seasons.filter((s) => s.month === opts.month) : pack.seasons,
    experiences: opts.withExperiences === false ? undefined : pack.experiences
      .filter((e) => !baseIds || baseIds.has(e.baseId))
      .map((e) => ({ id: e.id, baseId: e.baseId, name: e.name, blurb: e.blurb, lat: e.lat, lng: e.lng, durationMin: e.durationMin, bestTime: e.bestTime, openDays: e.openDays, openHours: e.openHours, priceUsd: e.price?.amount ?? null, needsBooking: e.needsBooking, priority: e.priority, energy: e.energy, indoor: e.indoor, traitTags: e.traitTags, sources: e.sources.map((s) => s.url) })),
    dishes: pack.dishes,
    events: pack.events,
    practical: pack.practical,
    sources: pack.sources.map((s) => ({ url: s.url, title: s.title })),
  };
}
