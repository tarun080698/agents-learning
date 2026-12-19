import { Activity, type AgentInput, type AgentOutput, type Source } from "@trip/protocol";
import { MIN_WAYPOINTS, cleanWaypoints, describeStop, distanceKm, isGenericStop, isNamedThing, needsWaypoints, type Waypoint } from "@trip/knowledge";
import { photoUrl, places, summarizeOpening, type PlaceLite } from "@trip/tools";
import { z } from "zod";
import { agentLoop, userContent, withRunTools, type RunCtx } from "../claude";
import { isIsoDate, monthName, monthOf } from "../shared/dates";
import { resolvePack } from "../shared/pack";
import { slug } from "../shared/text";
import { PlaceRegistry, placeForModel, placesDetailsTool, placesSearchTool } from "../shared/tools";
import { SourceLedger, WireSource, WireTags, toTraitTags } from "../shared/wire";
import { SYSTEM } from "./prompt";

const BestTime = z.enum(["sunrise", "morning", "midday", "afternoon", "sunset", "evening", "any"]);
const Wire = z.object({
  ranked: z.array(z.object({ id: z.string(), priority: z.number() })),
  additions: z.array(z.object({
    placeId: z.string(), baseId: z.string(), blurb: z.string(),
    englishName: z.string().describe('Only when the Places name is not in Latin script: the name a visitor would search for in English ("Hiyoriyama Coast"). Otherwise "".'),
    doHere: z.string().describe('What the traveler does there: "<specific things to see, eat or try>; allow <time>. Tip: <one practical tip>." 25 to 50 words, never the name again, no praise.'),
    waypoints: z.array(z.object({ name: z.string(), note: z.string() })).describe("2 to 4 named places inside a walk, neighbourhood, beach, market, park, museum with sections or any stop over 2.5 hours, in visiting order; [] for a short single sight."),
    durationMin: z.number(), bestTime: BestTime, openDays: z.array(z.number()), openTime: z.string(), closeTime: z.string(),
    operatesOnTripDates: z.boolean().describe("false when it does not run in the travel month (seasonal cruises, ski lifts, outdoor pools, festivals outside their dates)"),
    priceUsd: z.number(), needsBooking: z.boolean(), priority: z.number(), energy: z.number(), indoor: z.boolean(), traitTags: WireTags, sources: z.array(WireSource),
  })),
});

const EATERY = new Set(["restaurant", "cafe", "coffee_shop", "bar", "bakery", "meal_takeaway", "meal_delivery", "fast_food_restaurant", "pub", "wine_bar"]);
const SIGHT = new Set(["tourist_attraction", "museum", "market", "historical_landmark", "park", "art_gallery", "cultural_landmark", "amusement_park", "aquarium", "zoo"]);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const clamp01 = (n: number) => Math.min(1, Math.max(0, Math.round(n * 100) / 100));

/**
 * A route with several bases and no pack is researched one base at a time, side by side: each answer is small enough
 * to come back well inside the time limit, and one slow base cannot take the others down with it.
 */
/** The fewest activities a base needs for its nights: about two and a half a day (the solver places two or three), 5 to 12. */
/** What a base needs so that no full day there is empty: three real stops a day, plus two for the half days (18 at most). */
export const coverTarget = (nights: number): number => Math.min(18, Math.max(5, nights * 3 + 2));

/** A listing that sells a way to get somewhere, or is the town itself, is not something to visit. */
export const NOT_A_VISIT = /\b(tickets?|tiket|fast ?(boat|cruise|ferry)|ferry|speed ?boat|transfers?|shuttle|car rental|rent a|rentals?|tour operator|travel agen(cy|t)|booking|taxi|driver|money changer)\b/i;

const NOT_A_SIGHT = new Set(["lodging", "hotel", "travel_agency", "tour_agency", "store", "shopping_mall", "transit_station", "airport", "car_rental", "real_estate_agency"]);

/** Google's results for a base, best first: well rated by many people, and a place one visits (not a hotel, an agency or a restaurant). */
export function rankSights(found: PlaceLite[]): PlaceLite[] {
  const score = (p: PlaceLite): number => (p.rating ?? 0) * Math.log10((p.reviewCount ?? 0) + 10);
  return found
    .filter((p) => (!p.businessStatus || p.businessStatus === "OPERATIONAL") && !!p.googleMapsUri && (p.rating ?? 0) >= 4)
    .filter((p) => !NOT_A_VISIT.test(p.name) && !p.types.some((t) => NOT_A_SIGHT.has(t)) && !(p.types.some((t) => EATERY.has(t)) && !p.types.some((t) => SIGHT.has(t))))
    .sort((a, b) => score(b) - score(a) || a.placeId.localeCompare(b.placeId));
}

/**
 * A sight from Google's list as an activity, described only by what Google says about it: its hours as listed, no
 * price (shown as "not confirmed"), a modest priority so the model's own picks are scheduled first.
 */
/**
 * A name the traveler can read and an id that is never empty. Google returns some places in the local script only
 * ("日和山海岸"): with an English name from the model the plan shows both; the id then comes from that name, else from the placeId.
 */
export function identOf(baseId: string, place: Pick<PlaceLite, "name" | "placeId">, english = ""): { id: string; name: string; readable: boolean } {
  const latin = /[A-Za-z]{2}/.test(place.name);
  const given = english.trim();
  const name = latin || !given ? place.name : `${given} (${place.name})`;
  const key = slug(latin ? place.name : given) || `place-${slug(place.placeId).slice(-12).replace(/^-+/, "")}`;
  return { id: `${baseId}-${key}`.slice(0, 80), name, readable: latin || !!given };
}

export function sightActivity(place: PlaceLite, base: { id: string; lat: number; lng: number }, now: string): Activity | null {
  if (distanceKm(base, place) > 60 || !place.googleMapsUri) return null;
  // Added in code with no one to give it a readable name: a stop the traveler cannot read is not offered.
  if (!identOf(base.id, place).readable) return null;
  const is = (re: RegExp): boolean => place.types.some((t) => re.test(t));
  const listed = summarizeOpening(place);
  const days = listed?.openDays ?? [];
  const parsed = Activity.safeParse({
    id: `${base.id}-${slug(place.name)}`.slice(0, 80), baseId: base.id, placeId: place.placeId, name: place.name,
    blurb: (place.editorialSummary ?? "").trim() || `Rated ${place.rating ?? "well"} by ${(place.reviewCount ?? 0).toLocaleString("en-US")} visitors.`,
    lat: place.lat, lng: place.lng, durationMin: is(/museum|zoo|aquarium|amusement/) ? 120 : is(/park|garden|beach|market/) ? 75 : 60, bestTime: "any",
    openDays: days.length > 0 && days.length < 7 ? days : null, openHours: listed?.openHours ?? null, price: null, needsBooking: false,
    priority: Math.max(0.4, Math.min(0.7, 0.45 + ((place.rating ?? 4) - 4) * 0.3 + Math.log10((place.reviewCount ?? 0) + 10) / 40)), energy: is(/park|garden|beach|hiking/) ? 0.35 : 0.3,
    indoor: is(/museum|gallery|aquarium|church|temple|shrine|mosque|synagogue|theater|library/),
    photos: place.photoRefs.slice(0, 2).map((ref) => photoUrl(ref)), traitTags: {},
    sources: [{ url: place.googleMapsUri, title: `${place.name} on Google Maps`, retrievedAt: now }],
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Named places close to a stop, taken from what this run's Places searches returned: the fallback when the model gave
 * a walk, a market or a long stop no waypoints of its own. Sights first, nearest first; each with a line from its
 * own listing. Empty when fewer than two qualify.
 */
export function nearbyWaypoints(stop: { name: string; lat: number; lng: number; placeId?: string | null }, found: PlaceLite[], radiusKm = 0.8): Waypoint[] {
  const label = (p: PlaceLite): string => {
    const first = (p.editorialSummary ?? "").trim().match(/^(.+?[.!?])(\s|$)/)?.[1] ?? (p.editorialSummary ?? "").trim();
    if (first.length >= 12 && first.length <= 140) return first;
    const kind = p.types.find((t) => SIGHT.has(t) || /temple|church|shrine|mosque|bridge|garden|gallery|market|beach|viewpoint|monument|square|plaza/.test(t))?.replace(/_/g, " ");
    return `${kind ? `${kind[0]?.toUpperCase()}${kind.slice(1)}` : "A stop on the way"}${p.rating ? `, rated ${p.rating}` : ""}: a few minutes is enough.`;
  };
  const usable = found
    .filter((p) => p.placeId !== stop.placeId && (!p.businessStatus || p.businessStatus === "OPERATIONAL") && (p.rating ?? 0) >= 4 && !NOT_A_VISIT.test(p.name) && !p.types.some((t) => NOT_A_SIGHT.has(t)))
    .filter((p) => isNamedThing(p.name, stop.name) && distanceKm(stop, p) <= radiusKm)
    .sort((a, b) => Number(b.types.some((t) => SIGHT.has(t))) - Number(a.types.some((t) => SIGHT.has(t))) || distanceKm(stop, a) - distanceKm(stop, b) || a.placeId.localeCompare(b.placeId));
  const picked = cleanWaypoints(usable.slice(0, 6).map((p) => ({ name: p.name, note: label(p) })), stop.name).slice(0, 3);
  return picked.length >= MIN_WAYPOINTS ? picked : [];
}

/**
 * Every activity leaves with a description that says what you do there (the written one when it passes the checks,
 * else one built from the listing) and, where the stop is a walk or a long one, named waypoints (the model's own when
 * they are real names, else the nearest named places this run found). A generic walk that still names nothing is dropped.
 */
export function polish(activities: Activity[], found: PlaceLite[], written: Map<string, { doHere: string; waypoints: Waypoint[] }> = new Map()): Activity[] {
  const byId = new Map(found.map((p) => [p.placeId, p] as const));
  const out: Activity[] = [];
  for (const a of activities) {
    const place = a.placeId ? byId.get(a.placeId) : undefined;
    const w = written.get(a.id);
    const description = describeStop({ name: a.name, description: w?.doHere ?? a.description ?? null, blurb: a.blurb, summary: place?.editorialSummary ?? null, types: place?.types ?? [], durationMin: a.durationMin, needsBooking: a.needsBooking });
    let waypoints = cleanWaypoints(w?.waypoints ?? a.waypoints ?? [], a.name);
    if (waypoints.length < MIN_WAYPOINTS) waypoints = needsWaypoints(a) && !(a.lat === 0 && a.lng === 0) ? nearbyWaypoints(a, found, isGenericStop(a.name) ? 1 : 0.8) : [];
    if (waypoints.length < MIN_WAYPOINTS && isGenericStop(a.name)) continue;
    const { waypoints: _old, ...rest } = a;
    out.push({ ...rest, description, ...(waypoints.length >= MIN_WAYPOINTS ? { waypoints } : {}) });
  }
  // One entry per thing: a short stop that is already a waypoint of a bigger one in the same place is not also a stop of its own.
  const inside = (x: Activity): boolean => x.durationMin <= 45 && out.some((y) => y.id !== x.id && y.baseId === x.baseId && y.priority >= x.priority && (y.waypoints ?? []).some((w) => slug(w.name) === slug(x.name)));
  return out.filter((x) => !inside(x));
}

export const poolTarget = (nights: number): number => Math.min(12, Math.max(5, Math.ceil((nights + 1) * 2.5)));

/**
 * One thing the traveler asked for by name, looked up for one base: a single Places search, no model call. Returns
 * the activities already known there plus the one found (described from its listing), or just the known ones when
 * nothing that is a place to visit matches.
 */
async function findOne(input: AgentInput<"experience_curator">, find: NonNullable<AgentInput<"experience_curator">["find"]>, ctx: RunCtx): Promise<AgentOutput<"experience_curator">> {
  const base = input.route.bases.find((b) => b.id === find.baseId) ?? input.route.bases[0]!;
  const country = input.brief.destination?.country ?? "";
  ctx.note(`looking up ${find.name} in ${base.name}`);
  const found = await withRunTools(ctx, () => places.searchText({ query: `${find.name}, ${base.name}${country ? `, ${country}` : ""}`, near: { lat: base.lat, lng: base.lng }, radiusM: 40_000, maxResults: 8 }, { signal: ctx.signal }).catch(() => [] as PlaceLite[]));
  const wanted = new Set(slug(find.name).split("-").filter((w) => w.length > 2));
  const overlap = (p: PlaceLite): number => slug(p.name).split("-").filter((w) => wanted.has(w)).length;
  const usable = found
    .filter((p) => (!p.businessStatus || p.businessStatus === "OPERATIONAL") && !!p.googleMapsUri && !NOT_A_VISIT.test(p.name) && !p.types.some((t) => NOT_A_SIGHT.has(t)) && !(p.types.some((t) => EATERY.has(t)) && !p.types.some((t) => SIGHT.has(t))))
    .sort((a, b) => overlap(b) - overlap(a) || (b.reviewCount ?? 0) - (a.reviewCount ?? 0) || a.placeId.localeCompare(b.placeId));
  const made = usable.map((p) => sightActivity(p, base, ctx.now)).find((a): a is Activity => a !== null && !find.known.some((k) => k.id === a.id || (k.placeId && k.placeId === a.placeId)));
  const fresh = made ? polish([{ ...made, priority: 0.9 }], found) : [];
  return { activities: [...find.known, ...fresh] };
}

export async function run(input: AgentInput<"experience_curator">, ctx: RunCtx): Promise<AgentOutput<"experience_curator">> {
  if (input.find) return findOne(input, input.find, ctx);
  const { route } = input;
  const pack = resolvePack(input.pack, input.brief, route);
  const covered = (pack?.experiences ?? []).filter((e) => route.bases.some((b) => b.id === e.baseId)).length;
  if (route.bases.length < 2 || covered >= 3 * route.bases.length) return runFor(input, ctx);
  const parts = await Promise.all(route.bases.map((b) => runFor({ ...input, route: { ...route, bases: [b] } }, ctx).catch((error: unknown) => {
    if (ctx.signal.aborted) throw error;
    return null;
  })));
  const activities = parts.flatMap((p) => p?.activities ?? []);
  const missing = route.bases.filter((_, i) => parts[i] === null).map((b) => b.name);
  if (activities.length < 3 || missing.length === route.bases.length) throw new Error(`No activities could be researched for ${missing.join(", ") || "this route"}.`);
  if (missing.length > 0) ctx.note(`could not research ${missing.join(", ")}; planning with the rest`);
  return { activities: activities.sort((x, y) => y.priority - x.priority) };
}

async function runFor(input: AgentInput<"experience_curator">, ctx: RunCtx): Promise<AgentOutput<"experience_curator">> {
  const { brief, route, taste } = input;
  const pack = resolvePack(input.pack, brief, route);
  const baseIds = new Set(route.bases.map((b) => b.id));
  const fromPack = (pack?.experiences ?? []).filter((e) => baseIds.has(e.baseId));
  const registry = new PlaceRegistry();
  const ledger = new SourceLedger(ctx.now);
  const month = isIsoDate(brief.dates.start) ? monthOf(brief.dates.start) : null;
  const country = brief.destination?.country ?? pack?.country ?? "";
  // Roughly 2.5 things per day in each base, so the solver has something to choose from on every day.
  const wantedFor = (nights: number): number => poolTarget(nights);
  let topUpAsked = false;
  ctx.note(`collecting what is worth doing in ${route.bases.map((b) => b.name).join(" and ")}`);

  // Without a pack the first look is a Places search per base, so the model starts from real venues.
  let candidateSights: Record<string, unknown> | null = null;
  const rawByBase = new Map<string, PlaceLite[]>();
  const uncovered = route.bases.filter((b) => fromPack.filter((e) => e.baseId === b.id).length < coverTarget(b.nights));
  if (uncovered.length > 0) {
    const lists = await withRunTools(ctx, () => Promise.all(uncovered.map(async (b) => {
      try {
        // "The Loop" alone finds little: the search names the city the traveler asked for as well.
        const q = brief.destination?.query ?? "";
        const city = q && !/ and |,|&/.test(q) && !b.name.toLowerCase().includes(q.toLowerCase()) && q.toLowerCase() !== country.toLowerCase() && route.bases.length === 1 ? `, ${q}` : "";
        const found = await places.searchText({ query: `top sights and things to do in ${b.name}${city}${country ? `, ${country}` : ""}`, near: { lat: b.lat, lng: b.lng }, radiusM: 15_000, maxResults: 20, minRating: 4 }, { signal: ctx.signal });
        registry.add(found);
        rawByBase.set(b.id, found);
        return [b.id, found.map(placeForModel)] as const;
      } catch {
        return [b.id, []] as const;
      }
    })));
    candidateSights = Object.fromEntries(lists);
  }
  if (pack) ledger.allow([...pack.sources, ...fromPack.flatMap((e) => e.sources)].map((s) => s.url));

  return agentLoop({
    agent: "experience_curator", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 4,
    tools: [placesSearchTool(registry, { maxCalls: 3 }), placesDetailsTool(registry)], web: { searches: fromPack.length >= 6 ? 2 : 4, fetches: 1 }, onUrls: (urls) => ledger.addWeb(urls),
    content: userContent(
      {
        route: { name: route.name, bases: route.bases.map((b) => ({ id: b.id, name: b.name, nights: b.nights, lat: b.lat, lng: b.lng, why: b.why })) },
        promisedHighlights: route.highlights, destination: brief.destination?.query ?? null,
        tripStart: brief.dates.start, tripEnd: brief.dates.end, travelMonth: month ? monthName(month) : null, travelers: brief.travelers, pace: brief.pace, interests: brief.interests,
        hard: brief.hard, rawPrompt: brief.rawPrompt, budgetLevel: brief.budget.level,
        taste: Object.fromEntries(Object.entries(taste.traits).filter(([, v]) => v.uncertainty <= 0.7).map(([k, v]) => [k, Math.round(v.mean * 100) / 100])),
        candidateSights, poolTarget: candidateSights ? Object.fromEntries(route.bases.map((b) => [b.id, wantedFor(b.nights)])) : null,
        ...(input.travelerNotes?.length ? { travelerNotes: input.travelerNotes } : {}),
      },
      fromPack.length ? {
        label: "destination_pack",
        data: {
          destination: pack!.destination,
          experiences: fromPack.map((e) => ({ id: e.id, baseId: e.baseId, name: e.name, blurb: e.blurb, durationMin: e.durationMin, bestTime: e.bestTime, openDays: e.openDays, openHours: e.openHours, priceUsd: e.price?.amount ?? null, priority: e.priority, energy: e.energy, indoor: e.indoor, traitTags: e.traitTags })),
          seasons: month ? pack!.seasons.filter((s) => s.month === month) : pack!.seasons, events: pack!.events,
        },
      } : undefined,
    ),
    toOutput: (w) => {
      let activities: Activity[] = [];
      const written = new Map<string, { doHere: string; waypoints: Waypoint[] }>();
      const seen = new Set<string>();
      for (const r of w.ranked) {
        const e = fromPack.find((x) => x.id === r.id);
        if (!e || seen.has(e.id)) continue;
        seen.add(e.id);
        activities.push({ ...e, priority: clamp01(r.priority), sources: e.sources.map((s) => ({ ...s, retrievedAt: ctx.now })) });
      }
      for (const a of [...w.additions].sort((x, y) => y.priority - x.priority)) {
        const place = registry.get(a.placeId);
        if (!place || !baseIds.has(a.baseId)) continue;
        if (place.businessStatus && place.businessStatus !== "OPERATIONAL") continue;
        if (!a.operatesOnTripDates) continue;
        // A boat-ticket counter, a transfer desk or the town's own pin on the map is not an activity.
        if (NOT_A_VISIT.test(place.name) || route.bases.some((b) => slug(b.name) === slug(place.name))) continue;
        // Meals are the Food Scout's job: a restaurant is never also an activity (it would be planned and paid for twice).
        if (place.types.some((t) => EATERY.has(t)) && !place.types.some((t) => SIGHT.has(t))) continue;
        // An activity belongs to its base: something hours away is not a stop on that day.
        const base = route.bases.find((b) => b.id === a.baseId);
        if (base && distanceKm(base, place) > 60) continue;
        // Two entries for one spot (a viewpoint and the beach below it) would send the traveler to the same place twice.
        if (activities.some((x) => x.baseId === a.baseId && distanceKm(x, place) < 0.15)) continue;
        const { id, name: shownName } = identOf(a.baseId, place, a.englishName);
        if (seen.has(id) || fromPack.some((e) => slug(e.name) === slug(place.name))) continue;
        const maps: Source[] = place.googleMapsUri ? [{ url: place.googleMapsUri, title: `${place.name} on Google Maps`, retrievedAt: ctx.now }] : [];
        const sources = [...maps, ...ledger.stamp(a.sources, { strict: true })].slice(0, 4);
        if (sources.length === 0) continue;
        const stated = [...new Set(a.openDays.map((d) => Math.round(d)).filter((d) => d >= 0 && d <= 6))];
        // Google's own opening periods are the truth when it lists them; the model's reading is the fallback (shows, tours, markets).
        const listed = summarizeOpening(place);
        const openDays = listed ? listed.openDays ?? [] : stated;
        const openHours = listed ? listed.openHours : HHMM.test(a.openTime) && HHMM.test(a.closeTime) ? { open: a.openTime, close: a.closeTime } : null;
        const parsed = Activity.safeParse({
          id, baseId: a.baseId, placeId: place.placeId, name: shownName, blurb: a.blurb.trim(), lat: place.lat, lng: place.lng, durationMin: Math.max(15, Math.round(a.durationMin)),
          bestTime: a.bestTime, openDays: openDays.length > 0 && openDays.length < 7 ? openDays : null,
          openHours,
          price: a.priceUsd >= 0 ? { amount: Math.round(a.priceUsd * 100) / 100, currency: "USD", basis: "per_person", freshness: "estimate", checkedAt: ctx.now } : null,
          needsBooking: a.needsBooking, priority: clamp01(a.priority), energy: clamp01(a.energy), indoor: a.indoor,
          photos: place.photoRefs.slice(0, 2).map((ref) => photoUrl(ref)), traitTags: toTraitTags(a.traitTags), sources,
        });
        if (!parsed.success) continue;
        seen.add(id);
        activities.push(parsed.data);
        written.set(id, { doHere: a.doHere, waypoints: a.waypoints });
      }
      // If the model returned too little, the pack's own top experiences fill the pool rather than failing the slot.
      if (activities.length < 3) {
        for (const e of [...fromPack].sort((x, y) => y.priority - x.priority)) {
          if (activities.length >= 6) break;
          if (!seen.has(e.id)) {
            seen.add(e.id);
            activities.push({ ...e, sources: e.sources.map((s) => ({ ...s, retrievedAt: ctx.now })) });
          }
        }
      }
      // Every base gets enough for its nights (three real stops a full day): a base the model passed over is filled in
      // code, from the pack's own experiences first, then from the best-rated sights Google returned for it. No extra call.
      for (const b of route.bases) {
        const have = (): number => activities.filter((x) => x.baseId === b.id).length;
        for (const e of fromPack.filter((x) => x.baseId === b.id).sort((x, y) => y.priority - x.priority)) {
          if (have() >= coverTarget(b.nights)) break;
          if (seen.has(e.id)) continue;
          seen.add(e.id);
          activities.push({ ...e, sources: e.sources.map((src) => ({ ...src, retrievedAt: ctx.now })) });
        }
        for (const place of rankSights(rawByBase.get(b.id) ?? [])) {
          if (have() >= coverTarget(b.nights)) break;
          const made = sightActivity(place, b, ctx.now);
          if (!made || seen.has(made.id) || slug(place.name) === slug(b.name) || activities.some((x) => x.baseId === b.id && (distanceKm(x, place) < 0.15 || slug(x.name) === slug(place.name)))) continue;
          seen.add(made.id);
          activities.push(made);
        }
      }
      // Descriptions and waypoints are checked (and filled from the listings where the model's were no good) in code.
      activities = polish(activities, registry.all(), written);
      if (activities.length < 3) throw new Error("Fewer than 3 usable activities. Additions need a placeId that places_search returned in this run and a baseId from the route; ranked ids must be pack experience ids.");
      // The solver can only build good days from a real pool: too few candidates leaves afternoons empty.
      const thin = candidateSights === null ? [] : route.bases.filter((b) => activities.filter((x) => x.baseId === b.id).length < wantedFor(b.nights));
      if (thin.length > 0 && !topUpAsked) {
        topUpAsked = true;
        throw new Error(`Too few activities: ${thin.map((b) => `${b.name} has ${activities.filter((x) => x.baseId === b.id).length}, needs at least ${wantedFor(b.nights)}`).join("; ")}. Add more from candidateSights and your earlier places_search results (placeId copied exactly), covering mornings, afternoons and evenings, and return the complete list again.`);
      }
      return { activities: activities.sort((x, y) => y.priority - x.priority) };
    },
  });
}
