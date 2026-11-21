import type { AgentInput, AgentOutput, Source, StayData } from "@trip/protocol";
import { dedupeByName, estimateMinutes, photoUrl, places, routes } from "@trip/tools";
import { z } from "zod";
import { agentLoop, userContent, withRunTools, type RunCtx } from "../claude";
import { resolvePack } from "../shared/pack";
import { normalize, slug } from "../shared/text";
import { PlaceRegistry, fxRateTool, placeForModel, placesSearchTool } from "../shared/tools";
import { SourceLedger, WireSource, WireTags, toTraitTags } from "../shared/wire";
import { SYSTEM } from "./prompt";

const Wire = z.object({
  areaNote: z.string(),
  candidates: z.array(z.object({
    placeId: z.string(), area: z.string(), pricePerNightUsd: z.number(), priceBasis: z.string(), facts: z.array(z.string()), traitTags: WireTags, sources: z.array(WireSource),
  })),
});
type Candidate = AgentOutput<"stay_scout">["candidates"][number];

export async function run(input: AgentInput<"stay_scout">, ctx: RunCtx): Promise<AgentOutput<"stay_scout">> {
  const { brief, base, budgetPerNight } = input;
  const pack = resolvePack(null, brief);
  const packBase = pack?.bases.find((b) => b.id === base.id) ?? null;
  const country = brief.destination?.country ?? pack?.country ?? "";
  const registry = new PlaceRegistry();
  const ledger = new SourceLedger(ctx.now);
  const center = { lat: base.lat, lng: base.lng };

  ctx.note(`choosing a neighbourhood in ${base.name}`);
  // First look is deterministic: what Places has around the base. The model usually needs nothing more.
  let nearby: ReturnType<typeof placeForModel>[] = [];
  try {
    const found = await withRunTools(ctx, () => places.searchText({ query: `best places to stay in ${base.name}${country ? `, ${country}` : ""}`, near: center, radiusM: 4_000, includedType: "lodging", minRating: 4, maxResults: 20 }, { signal: ctx.signal }));
    registry.add(found);
    nearby = found.filter((p) => p.businessStatus !== "CLOSED_PERMANENTLY").map(placeForModel);
  } catch {
    // The model can still search for itself.
  }

  const excluded = input.excludeNames.map(normalize).filter(Boolean);
  const toOutput = (w: z.infer<typeof Wire>): AgentOutput<"stay_scout"> => {
    const candidates: Candidate[] = [];
    const unknown: string[] = [];
    for (const c of w.candidates) {
      const place = registry.get(c.placeId);
      if (!place) {
        unknown.push(c.placeId);
        continue;
      }
      if (place.businessStatus && place.businessStatus !== "OPERATIONAL") continue;
      const name = normalize(place.name);
      if (excluded.some((x) => name.includes(x) || x.includes(name))) continue;
      if (!(c.pricePerNightUsd > 0)) continue;
      const maps: Source[] = place.googleMapsUri ? [{ url: place.googleMapsUri, title: `${place.name} on Google Maps`, retrievedAt: ctx.now }] : [];
      const sources = [...maps, ...ledger.stamp(c.sources, { strict: true })].slice(0, 4);
      if (sources.length === 0) continue;
      const data: StayData = {
        kind: "stay", baseId: base.id, placeId: place.placeId, name: place.name, area: c.area.trim() || base.name, lat: place.lat, lng: place.lng,
        rating: place.rating, reviewCount: place.reviewCount,
        price: { amount: Math.round(c.pricePerNightUsd), currency: "USD", basis: "per_night", freshness: "estimate", checkedAt: ctx.now },
        walkMinToCenter: estimateMinutes(place, center, "WALK"),
        facts: [...c.facts.map((f) => f.trim()).filter(Boolean).slice(0, 4), `Rate: ${c.priceBasis.trim() || "estimate"}`],
        photos: place.photoRefs.slice(0, 3).map((ref) => photoUrl(ref)), traitTags: toTraitTags(c.traitTags), bookingUrl: place.googleMapsUri,
      };
      candidates.push({ id: `stay-${base.id}-${slug(place.name)}`, title: place.name, data, sources });
    }
    const unique = dedupeByName(candidates.map((c) => ({ ...c, name: c.data.name }))).map(({ name: _name, ...c }) => c).slice(0, 8);
    if (unique.length === 0) {
      throw new Error(unknown.length
        ? `None of the candidates could be used. These placeIds were not returned by places_search in this run: ${unknown.slice(0, 5).join(", ")}. Use placeIds exactly as returned (see nearbyStays).`
        : "No usable candidates: each needs a placeId from Places, a positive nightly price, an operational property and a name not in excludeNames.");
    }
    return { candidates: unique, areaNote: w.areaNote.trim() };
  };

  const out = await agentLoop({
    agent: "stay_scout", run: ctx, system: SYSTEM, wire: Wire, toOutput, maxTurns: 4,
    tools: [placesSearchTool(registry), fxRateTool], web: { searches: 2, fetches: 1 }, onUrls: (urls) => ledger.addWeb(urls),
    content: userContent({
      base: { id: base.id, name: base.name, nights: base.nights, lat: base.lat, lng: base.lng, why: base.why, country },
      areas: packBase?.areas ?? null, baseCharacter: packBase?.character ?? null,
      checkIn: input.checkIn, checkOut: input.checkOut, budgetPerNightUsd: budgetPerNight,
      travelers: brief.travelers, pace: brief.pace, interests: brief.interests, hard: brief.hard,
      taste: Object.fromEntries(Object.entries(input.taste.traits).filter(([, v]) => v.uncertainty <= 0.7).map(([k, v]) => [k, Math.round(v.mean * 100) / 100])),
      constraints: input.constraints, excludeNames: input.excludeNames, nearbyStays: nearby,
    }),
  });

  // Walking time to the centre is measured, not guessed: one matrix call, with the distance estimate as fallback.
  ctx.note("measuring walk times to the centre");
  try {
    const minutes = await withRunTools(ctx, () => routes.matrix(out.candidates.map((c) => ({ lat: c.data.lat, lng: c.data.lng })), [center], "WALK", { signal: ctx.signal }));
    out.candidates.forEach((c, i) => {
      const m = minutes[i]?.[0];
      if (typeof m === "number" && Number.isFinite(m)) c.data.walkMinToCenter = m;
    });
  } catch {
    // keep the estimate
  }
  const walkCap = input.constraints.join(" ").toLowerCase().match(/(\d{1,2})\s*[- ]?min\w*\s+walk|walk\w*[^.]*?(\d{1,2})\s*[- ]?min/);
  const cap = walkCap ? Number(walkCap[1] ?? walkCap[2]) : null;
  if (cap) {
    const within = out.candidates.filter((c) => (c.data.walkMinToCenter ?? 999) <= cap);
    if (within.length > 0) out.candidates = within;
  }
  if (budgetPerNight.max > 0) {
    const affordable = out.candidates.filter((c) => c.data.price.amount <= budgetPerNight.max * 1.5);
    if (affordable.length > 0) out.candidates = affordable;
  }
  return out;
}
