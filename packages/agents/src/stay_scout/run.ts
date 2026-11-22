import { distanceKm } from "@trip/knowledge";
import type { AgentInput, AgentOutput, Source, StayData } from "@trip/protocol";
import { dedupeByName, estimateMinutes, photoUrl, places, routes } from "@trip/tools";
import { z } from "zod";
import { agentLoop, userContent, withRunTools, type RunCtx } from "../claude";
import { weekdayName } from "../shared/dates";
import { resolvePack } from "../shared/pack";
import { normalize, slug } from "../shared/text";
import { PlaceRegistry, fxRateTool, placeForModel, placesSearchTool } from "../shared/tools";
import { SourceLedger, WireSource, WireTags, toTraitTags } from "../shared/wire";
import { UNSURE, applyMusts, confirms, mustHaves } from "./musts";
import { SYSTEM } from "./prompt";

const ROOM_FOR_PARTY = mustHaves({ constraints: ["family room"], brief: { travelers: { adults: 2, children: 0 } } as AgentInput<"stay_scout">["brief"] })[0]!;

const Wire = z.object({
  areaNote: z.string(),
  candidates: z.array(z.object({
    placeId: z.string(), area: z.string(), pricePerNightUsd: z.number(), priceLowUsd: z.number(), priceHighUsd: z.number(),
    priceFrom: z.enum(["property_page", "area_typical", "price_level"]).describe("property_page: a page about this property showed a rate for this season; area_typical: typical rates for this class of property in this area and month; price_level: reasoned from Google's price level and rating only"),
    priceBasis: z.string(), facts: z.array(z.string()), traitTags: WireTags, sources: z.array(WireSource),
  })),
});
type Candidate = AgentOutput<"stay_scout">["candidates"][number];

/** True when a fact says the place has a room for a family or a group. "Confirm a family room before booking" does not say so. */
export function sleepsTheParty(facts: string[]): boolean {
  return confirms(ROOM_FOR_PARTY, facts) || facts.some((f) => /\b(suite|villa|apartment|two rooms|2 rooms)\b/i.test(f) && !UNSURE.test(f));
}

export async function run(input: AgentInput<"stay_scout">, ctx: RunCtx): Promise<AgentOutput<"stay_scout">> {
  const { brief, base, budgetPerNight } = input;
  const pack = resolvePack(null, brief);
  const packBase = pack?.bases.find((b) => b.id === base.id) ?? null;
  const country = brief.destination?.country ?? pack?.country ?? "";
  const registry = new PlaceRegistry();
  const ledger = new SourceLedger(ctx.now);
  let center = { lat: base.lat, lng: base.lng };
  // "Walkable to Baixa and Chiado", "near the Old Town": distances are measured to the place the traveler named,
  // not to wherever a map puts the middle of the city.
  const said = input.constraints.map((c) => c.split(" (compared with")[0] ?? c).join(". ");
  const named = /\b(?:walkable to|walking distance (?:of|to)|walk to|near|close to|closer to|next to|by|in)\s+(?:the\s+)?([A-Z][\p{L}'\u2019-]+(?:\s+[A-Z][\p{L}'\u2019-]+){0,2})/u.exec(said)?.[1];
  if (named && named.toLowerCase() !== base.name.toLowerCase()) {
    try {
      const spot = (await withRunTools(ctx, () => places.searchText({ query: `${named}, ${base.name}`, near: center, radiusM: 15_000, maxResults: 1 }, { signal: ctx.signal })))[0];
      if (spot && distanceKm(spot, center) < 15) center = { lat: spot.lat, lng: spot.lng };
    } catch {
      // the base's own centre stands
    }
  }

  ctx.note(`choosing a neighbourhood in ${base.name}`);
  // First look is deterministic: what Places has around the base. The model usually needs nothing more.
  let nearby: ReturnType<typeof placeForModel>[] = [];
  try {
    const found = await withRunTools(ctx, () => places.searchText({ query: `best places to stay in ${base.name}${country ? `, ${country}` : ""}`, near: center, radiusM: 5_000, includedType: "lodging", minRating: 4, maxResults: 20 }, { signal: ctx.signal }));
    registry.add(found);
    nearby = found.filter((p) => p.businessStatus !== "CLOSED_PERMANENTLY").map(placeForModel);
  } catch {
    // The model can still search for itself.
  }

  // Asked for somewhere closer: a second look right at the centre, so there is something closer to choose from.
  const asked = input.constraints.map((c) => c.split(" (compared with")[0] ?? c).join(". ");
  const wantsCloser = /\b(closer|nearer|more central|walkable)\b/i.test(asked);
  if (wantsCloser) {
    try {
      const tight = await withRunTools(ctx, () => places.searchText({ query: `hotel in the centre of ${base.name}${country ? `, ${country}` : ""}`, near: center, radiusM: 450, includedType: "lodging", minRating: 3.8, maxResults: 20 }, { signal: ctx.signal }));
      registry.add(tight);
      const have = new Set(nearby.map((p) => p.placeId));
      nearby = [...tight.filter((p) => p.businessStatus !== "CLOSED_PERMANENTLY" && !have.has(p.placeId)).map((p) => ({ ...placeForModel(p), walkMinFromCentre: Math.round(estimateMinutes(p, center, "WALK")) })), ...nearby];
    } catch {
      // the wider list still stands
    }
  }
  const excluded = input.excludeNames.map(normalize).filter(Boolean);
  // What this traveler's stay must have, decided in code; each candidate is checked against it after the model answers.
  const musts = mustHaves(input);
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
      const own: Source[] = place.websiteUri ? [{ url: place.websiteUri, title: `${place.name} (official site)`, retrievedAt: ctx.now }] : [];
      const nameWords = slug(place.name).split("-").filter((w) => w.length >= 4);
      const cited = ledger.stamp(c.sources, { strict: true }).map((src) => (nameWords.some((w) => src.url.toLowerCase().includes(w)) ? src : { ...src, title: `Typical rates in the area (${src.title})`.slice(0, 120) }));
      const sources = [...maps, ...own, ...cited].slice(0, 4);
      if (sources.length === 0) continue;
      // The rate is an estimate and says so in one line: where it comes from and the range it could fall in.
      const amount = Math.round(c.pricePerNightUsd);
      const low = c.priceLowUsd > 0 && c.priceLowUsd <= amount ? Math.round(c.priceLowUsd) : Math.round(amount * 0.85);
      const high = c.priceHighUsd >= amount ? Math.round(c.priceHighUsd) : Math.round(amount * 1.2);
      const method = c.priceFrom === "property_page" ? "from a rate listed for this property" : c.priceFrom === "area_typical" ? `typical for this kind of place in ${c.area.trim() || base.name} on these dates` : "worked out from its price level and rating";
      let rateFact = `Estimated $${low}-$${high} a night, ${method}; check the live rate before booking`;
      // Children, or more than two adults, do not fit a standard double. Unless the pick says it has a room for them,
      // the rate is taken as two rooms or a family room and the card says so, instead of quoting a room they cannot use.
      const bigParty = brief.travelers.children > 0 || brief.travelers.adults > 2;
      const roomy = sleepsTheParty(c.facts);
      let nightly = amount;
      if (bigParty && !roomy) {
        nightly = Math.round(amount * 1.6);
        rateFact = `Estimated $${Math.round(low * 1.6)}-$${Math.round(high * 1.6)} a night for a family room or two rooms for your party (about 1.6 times the double rate, ${method}); ask for connecting rooms and check the live rate when booking`;
      }
      const data: StayData = {
        kind: "stay", baseId: base.id, placeId: place.placeId, name: place.name, area: c.area.trim() || base.name, lat: place.lat, lng: place.lng,
        rating: place.rating, reviewCount: place.reviewCount,
        price: { amount: nightly, currency: "USD", basis: "per_night", freshness: "estimate", checkedAt: ctx.now },
        walkMinToCenter: estimateMinutes(place, center, "WALK"),
        facts: [...c.facts.map((f) => f.trim()).filter(Boolean).slice(0, 4), rateFact],
        photos: place.photoRefs.slice(0, 3).map((ref) => photoUrl(ref)), traitTags: toTraitTags(c.traitTags),
        // Book on the property's own site when Google lists one, else a hotel search for the name and dates.
        bookingUrl: place.websiteUri ?? `https://www.google.com/travel/search?q=${encodeURIComponent(`${place.name} ${base.name} ${input.checkIn} to ${input.checkOut}`)}`,
      };
      // The rate has to be believable for this destination and party: far outside the band is a misread, not a bargain.
      if (budgetPerNight.max > 0 && (nightly < budgetPerNight.min * 0.5 || nightly > budgetPerNight.max * 3)) continue;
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
    tools: [placesSearchTool(registry, { maxCalls: 1 }), fxRateTool], web: { searches: 4, fetches: 1 }, onUrls: (urls) => ledger.addWeb(urls),
    content: userContent({
      base: { id: base.id, name: base.name, nights: base.nights, lat: base.lat, lng: base.lng, why: base.why, country },
      areas: packBase?.areas ?? null, baseCharacter: packBase?.character ?? null,
      checkIn: input.checkIn, checkOut: input.checkOut, checkInWeekday: weekdayName(input.checkIn), nights: base.nights, budgetPerNightUsd: budgetPerNight, budgetLevel: brief.budget.level, request: brief.rawPrompt,
      travelers: brief.travelers, pace: brief.pace, interests: brief.interests, hard: brief.hard,
      taste: Object.fromEntries(Object.entries(input.taste.traits).filter(([, v]) => v.uncertainty <= 0.7).map(([k, v]) => [k, Math.round(v.mean * 100) / 100])),
      constraints: input.constraints, mustHaves: musts.map((m) => m.label), excludeNames: input.excludeNames, nearbyStays: nearby,
    }),
  });

  // Walking time to the centre is measured, not guessed: one matrix call, with the distance estimate as fallback.
  ctx.note("measuring walk times to the centre");
  try {
    const minutes = await withRunTools(ctx, () => routes.matrix(out.candidates.map((c) => ({ lat: c.data.lat, lng: c.data.lng })), [center], "WALK", { signal: ctx.signal }));
    out.candidates.forEach((c, i) => {
      const m = minutes[i]?.[0];
      if (typeof m === "number" && Number.isFinite(m)) c.data.walkMinToCenter = m;
      if ((c.data.walkMinToCenter ?? 0) > 180) c.data.walkMinToCenter = null;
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
  // A refine that compares ("closer", "cheaper") carries what it is compared with: only options that really beat it stay.
  const wish = input.constraints.join(" ");
  const refWalk = wish.match(/a (\d{1,3})-minute walk from the centre/);
  if (refWalk && wantsCloser) {
    const closer = out.candidates.filter((c) => (c.data.walkMinToCenter ?? 999) < Number(refWalk[1]));
    if (closer.length > 0) out.candidates = closer;
    else {
      // Nothing closer exists in what was found. Say so on every option instead of passing a sideways move off as an
      // answer: the nearest come first, and each carries the plain fact.
      out.candidates = [...out.candidates].sort((a, b) => (a.data.walkMinToCenter ?? 999) - (b.data.walkMinToCenter ?? 999)).slice(0, 4);
      for (const c of out.candidates) c.data.facts = [`Nothing closer to the centre than your earlier pick (a ${refWalk[1]}-minute walk) turned up; this is among the nearest`, ...c.data.facts].slice(0, 5);
      out.areaNote = `I looked right at the centre and found nothing closer than a ${refWalk[1]}-minute walk, which is what you already had. ${out.areaNote}`.trim();
    }
  }
  const refPrice = wish.match(/compared with [^:]+: \$([\d,]+) a night/);
  if (refPrice && /\b(cheaper|less expensive|lower price|save)\b/i.test(asked)) {
    const cheaper = out.candidates.filter((c) => c.data.price.amount < Number(refPrice[1]!.replace(/,/g, "")));
    if (cheaper.length > 0) out.candidates = cheaper;
  }
  if (budgetPerNight.max > 0) {
    const affordable = out.candidates.filter((c) => c.data.price.amount <= budgetPerNight.max * 1.5);
    if (affordable.length > 0) out.candidates = affordable;
  }
  // Must-haves are confirmed per place from its facts and its Places summary, never assumed; the places that confirm
  // all of them come first and the others say what is not confirmed.
  out.candidates = applyMusts(out.candidates, musts, (c) => { const p = registry.get(c.data.placeId); return p?.editorialSummary ? [p.editorialSummary] : []; });
  return out;
}
