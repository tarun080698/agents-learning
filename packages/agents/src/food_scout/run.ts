import type { AgentInput, AgentOutput, DiningCandidate, DiningPick, Source } from "@trip/protocol";
import { AIRPORTS, costTier } from "@trip/knowledge";
import { isOpenAt, photoUrl, places, type PlaceLite } from "@trip/tools";
import { z } from "zod";
import { agentLoop, userContent, withRunTools, type RunCtx } from "../claude";
import { AGENT_META } from "../meta";
import { isIsoDate, weekday } from "../shared/dates";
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

/** What the model needs to choose a table: no address, types or status (closed places are filtered before it sees them). */
function placeForFood(p: Parameters<typeof placeForModel>[0]): Record<string, unknown> {
  const full = placeForModel(p);
  return { placeId: full.placeId, name: full.name, lat: full.lat, lng: full.lng, rating: full.rating, reviewCount: full.reviewCount, priceLevel: full.priceLevel, ...(full.hours ? { hours: full.hours } : {}), ...(full.summary ? { summary: full.summary } : {}) };
}

const countedSummary = (picks: DiningPick[], remark: string): string => {
  const booking = picks.filter((p) => p.needsBooking).length;
  const counted = `${picks.length} place${picks.length === 1 ? "" : "s"} woven into your days, all on your route. ${booking === 0 ? "None need booking ahead." : `${booking} need${booking === 1 ? "s" : ""} booking ahead.`}`;
  return remark && remark.length <= 140 && !/\d/.test(remark) ? `${counted} ${remark}` : counted;
};

/**
 * A long route is matched to food one base at a time, side by side: two dozen meals in one answer does not come back
 * inside the time limit, and a slow base must not cost the others their tables.
 */
/** At most this many days of meals in one call (about eight tables): small enough to answer well inside the time limit. */
export const DAYS_PER_CALL = 4;

/** The reason for a table with what the bill comes to a head ("≈ $12 each"), so a party's total is not read as one person's. */
export function eachNote(why: string, total: number, people: number): string {
  if (people < 2 || /each\b/i.test(why)) return why;
  return `${why.trim()}${why.trim() && !/[.!?]$/.test(why.trim()) ? "." : ""} ≈ $${Math.max(1, Math.round(total / people))} each.`.trim();
}

/**
 * A believable bill for the whole party: what the model estimated, held under what a meal at that price level costs
 * a head where the trip is (a "$$$" dinner in Goa is not $70 each), and under a mid-priced meal on a budget trip.
 */
export function mealCost(estimate: number, level: "$" | "$$" | "$$$", people: number, entryAirport: string, budget: "low" | "mid" | "high"): number {
  const tier = costTier(AIRPORTS[entryAirport.trim().toUpperCase()]?.country ?? null);
  const factor = tier === "low" ? 0.45 : tier === "high" ? 1.4 : 1;
  const head = (level === "$" ? 18 : level === "$$" ? 45 : 110) * factor;
  const cap = Math.min(head, budget === "low" ? 45 * factor : Number.POSITIVE_INFINITY) * Math.max(1, people);
  return Math.max(1, Math.round(Math.min(estimate, cap)));
}

/**
 * How far a table may be for the minutes the plan leaves, by the way people move (the same model the day plan uses):
 * a walk at 5 km/h up to 1.2 km, otherwise a ride at 22 km/h in town (35 km/h on longer legs) after 10 minutes to get going.
 */
export function reachKm(minutes: number): number {
  const walk = Math.min(1.2, (Math.max(0, minutes) / 60) * 5);
  const town = ((minutes - 10) / 60) * 22;
  const road = ((minutes - 10) / 60) * 35;
  return Math.max(walk, town <= 8 ? town : Math.max(8, road), 0.4);
}

/**
 * Dinner after a day's last stop out of town (more than 3 km from the stay) is eaten back near the stay when the plan
 * leaves the minutes for the ride (30 km/h, as everywhere here); otherwise near that stop.
 */
export function backToTheStay(rideHomeKm: number | null, minutesSinceLastStop: number | null): boolean {
  if (rideHomeKm === null || minutesSinceLastStop === null || rideHomeKm <= 3) return false;
  return rideHomeKm <= reachKm(minutesSinceLastStop + 10);
}
/** Words a model leaves in a field it had nothing to say in: never shown to a traveler. */
export const FILLER = /^(placeholder|n\/?a|tbd|tba|none|null|unknown|todo|-+|\.+)?$/i;

export interface OpenSlot { dayIndex: number; meal: "breakfast" | "lunch" | "dinner"; near: { name: string; lat: number | null; lng: number | null } | null; limits: { from: string; lat: number; lng: number; km: number }[] }

/**
 * The best table for a meal the model left empty, chosen in code from the restaurants this run already found: a
 * kitchen that is running, not used for another meal, open then (when Google says), inside the distance the plan's
 * own times allow, the best rated of those within reach, nearer first. Null when nothing qualifies.
 */
export function tableFor<P extends { placeId: string; name: string; lat: number; lng: number; rating: number | null; businessStatus?: string | null; types: string[] }>(
  slot: OpenSlot, places: P[], taken: ReadonlySet<string>, ok: (p: P) => boolean = () => true,
): P | null {
  const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180));
  const at = slot.near && slot.near.lat != null && slot.near.lng != null ? { lat: slot.near.lat, lng: slot.near.lng } : null;
  let best: { p: P; score: number } | null = null;
  for (const p of places) {
    if (taken.has(p.placeId) || (p.businessStatus && p.businessStatus !== "OPERATIONAL")) continue;
    if (!p.types.some((t) => /restaurant|food|cafe|meal|bakery|bar/.test(t)) || !ok(p)) continue;
    if (slot.limits.some((l) => km(p, l) > l.km)) continue;
    const away = at ? km(p, at) : 0;
    if (at && away > 4) continue;
    const score = (p.rating ?? 4) - 0.5 * away;
    if (best === null || score > best.score + 1e-9 || (Math.abs(score - best.score) <= 1e-9 && p.placeId < best.p.placeId)) best = { p, score };
  }
  return best?.p ?? null;
}

/**
 * The meal locations worth a search of their own: those with fewer than four known restaurants within about a
 * kilometre (the base's own list already covers the rest), four lookups at most per call.
 */
export function needsLook<P extends { lat: number; lng: number }>(points: P[], known: { lat: number; lng: number }[], limit = 4): P[] {
  const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180));
  return points.filter((p) => known.filter((k) => km(p, k) <= 1.2).length < 4).slice(0, limit);
}

/** Days grouped by base, then cut into runs of `DAYS_PER_CALL`: each group is one call. */
export function mealGroups<D extends { baseId: string }>(days: D[], size = DAYS_PER_CALL): D[][] {
  const byBase = new Map<string, D[]>();
  for (const d of days) byBase.set(d.baseId, [...(byBase.get(d.baseId) ?? []), d]);
  const groups: D[][] = [];
  for (const list of byBase.values()) {
    // Even pieces rather than a full one and a stub: 5 days become 3 + 2.
    const parts = Math.ceil(list.length / size);
    const per = Math.ceil(list.length / parts);
    for (let i = 0; i < list.length; i += per) groups.push(list.slice(i, i + per));
  }
  return groups;
}

export async function run(input: AgentInput<"food_scout">, ctx: RunCtx): Promise<AgentOutput<"food_scout">> {
  const groups = mealGroups(input.days);
  if (groups.length < 2) return runFor(input, ctx, homesOf(input.days));
  // Each call gets the time it would have alone, less a margin, so a slow one is cut loose and the others still deliver.
  const budgetMs = AGENT_META.food_scout.timeoutMs - 12_000;
  // Calls for the same base draw from separate halves of the same restaurant lists, so two of them cannot both
  // send the traveler to the same table.
  const perBase = new Map<string, number>();
  for (const g of groups) perBase.set(g[0]?.baseId ?? "", (perBase.get(g[0]?.baseId ?? "") ?? 0) + 1);
  const seenBase = new Map<string, number>();
  const shares = groups.map((g) => {
    const id = g[0]?.baseId ?? "";
    const k = seenBase.get(id) ?? 0;
    seenBase.set(id, k + 1);
    return { k, n: perBase.get(id) ?? 1 };
  });
  const parts = await Promise.all(groups.map((days, gi) => {
    const own = new AbortController();
    const onAbort = (): void => own.abort();
    ctx.signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => own.abort(), budgetMs);
    return runFor({ ...input, days }, { ...ctx, signal: own.signal }, homesOf(input.days), shares[gi])
      .catch((error: unknown) => {
        if (ctx.signal.aborted) throw error;
        return null;
      })
      .finally(() => {
        clearTimeout(timer);
        ctx.signal.removeEventListener("abort", onAbort);
      });
  }));
  const picks = parts.flatMap((p) => p?.picks ?? []).sort((a, b) => a.dayIndex - b.dayIndex);
  if (picks.length === 0) throw new Error("No dining picks could be researched for this route.");
  const missed = groups.filter((_, i) => parts[i] === null).flatMap((g) => g.map((d) => (d as { index: number }).index + 1));
  if (missed.length > 0) ctx.note(`no tables found yet for day ${missed.join(", ")}; delivering the rest`);
  // Ids are unique across the whole trip, whatever each call named its picks.
  const seen = new Set<string>();
  for (const p of picks) {
    let id = p.id;
    for (let n = 2; seen.has(id); n++) id = `${p.id}-${n}`;
    seen.add(id);
    p.id = id;
  }
  // One pool for the whole trip: every restaurant any call saw, so the engine can match a meal again in code.
  const pool = new Map<string, DiningCandidate>();
  for (const part of parts) for (const c of part?.pool ?? []) pool.set(c.placeId, c);
  return { picks, summary: countedSummary(picks, ""), ...(pool.size > 0 ? { pool: [...pool.values()] } : {}) };
}

const FOOD_TYPE = /restaurant|food|cafe|coffee|bakery|bar$|pub|meal|bistro|diner|deli|brasserie|steak|pizza|sushi|ramen|noodle/;
const TAG_WORDS = /\b(vietnamese|japanese|sushi|ramen|italian|pizza|indian|goan|seafood|portuguese|french|thai|chinese|korean|mexican|american|burger|steak|indonesian|balinese|spanish|tapas|mediterranean|cafe|bakery|vegetarian|vegan|bbq|noodle|street|grill|fish)\b/g;

/** A place from Google as a candidate table: what it serves read from its types and name, its hours in minutes. */
export function toCandidate(place: PlaceLite): DiningCandidate | null {
  if (!place.placeId || (place.businessStatus && place.businessStatus !== "OPERATIONAL") || !place.types.some((t) => FOOD_TYPE.test(t))) return null;
  const said = `${place.types.join(" ").replace(/_/g, " ")} ${place.name} ${place.editorialSummary ?? ""}`.toLowerCase().replace(/coffee shop/g, "cafe");
  const tags = [...new Set(said.match(TAG_WORDS) ?? [])];
  const mins = (t: string | null): number | null => (t && /^\d{2}:\d{2}$/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
  const periods = place.regularOpeningHours?.periods ?? [];
  const hours = periods.length === 0 ? null : periods.flatMap((x) => {
    const open = mins(x.open);
    if (open === null) return [];
    const close = mins(x.close);
    return [{ day: x.day, open, close: close === null || close <= open ? 24 * 60 : close }];
  });
  return {
    placeId: place.placeId, name: place.name, lat: place.lat, lng: place.lng, rating: place.rating, reviewCount: place.reviewCount, priceLevel: place.priceLevel, tags, hours,
    mapsUrl: place.googleMapsUri ?? null, photo: place.photoRefs[0] ? photoUrl(place.photoRefs[0]) : null,
  };
}

type Spot = { title: string; lat: number | null; lng: number | null; type: string; start: string; end: string };

/** The stay of each base: where the transfer into that base ends. */
export function homesOf(days: AgentInput<"food_scout">["days"]): Map<string, Spot> {
  const homes = new Map<string, Spot>();
  for (const d of days) {
    if (homes.has(d.baseId)) continue;
    const t = d.items.find((x) => x.type === "transfer" && x.lat != null && x.lng != null);
    if (t) homes.set(d.baseId, { title: t.title.replace(/^Transfer to /, ""), lat: t.lat, lng: t.lng, type: "stay", start: t.start, end: t.end });
  }
  return homes;
}

const kmBetween = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => {
  const rad = (x: number): number => (x * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
};

async function runFor(input: AgentInput<"food_scout">, ctx: RunCtx, homes: Map<string, Spot> = homesOf(input.days), share: { k: number; n: number } = { k: 0, n: 1 }): Promise<AgentOutput<"food_scout">> {
  const mine = <T>(list: T[]): T[] => (share.n <= 1 ? list : list.filter((_, i) => i % share.n === share.k));
  const { brief, route, days, taste } = input;
  const pack = resolvePack(null, brief, route);
  const registry = new PlaceRegistry();
  const ledger = new SourceLedger(ctx.now);
  const country = brief.destination?.country ?? pack?.country ?? "";
  const baseOf = (id: string) => route.bases.find((b) => b.id === id) ?? route.bases[0]!;
  const dayIndexes = new Set(days.map((d) => d.index));
  // Every lunch and dinner the day plan holds is a slot to fill: exactly one pick each.
  const toMin = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const homeOf = (baseId: string): Spot | null => homes.get(baseId) ?? null;
  const mealSlots = days.flatMap((d) => d.items.filter((i) => i.type === "meal").map((i) => {
    const meal = /dinner/i.test(i.title) ? "dinner" as const : /breakfast/i.test(i.title) ? "breakfast" as const : "lunch" as const;
    const stops = d.items.filter((x) => x.lat != null && x.lng != null && x.type !== "meal" && x.type !== "transfer");
    const prev = stops.filter((x) => toMin(x.end) <= toMin(i.start) + 5).pop() ?? null;
    const next = stops.find((x) => toMin(x.start) >= toMin(i.end) - 5) ?? null;
    // Where to eat: straight after a stop, near that stop; when there is time to travel first, near what comes next;
    // with nothing after it (the last evening, a free afternoon), back near the stay.
    const sincePrev = prev ? toMin(i.start) - toMin(prev.end) : null;
    const home = homeOf(d.baseId);
    // How far the table may be: the minutes the plan leaves on each side, at city speed (30 km/h), less a little slack.
    const reach = (minutes: number): number => reachKm(minutes);
    const nothingAfter = !next || next.type === "departure";
    const rideHome = prev && home && prev.lat != null && prev.lng != null && home.lat != null && home.lng != null ? kmBetween({ lat: prev.lat, lng: prev.lng }, { lat: home.lat, lng: home.lng }) : null;
    const at = meal === "dinner" && nothingAfter && home && backToTheStay(rideHome, sincePrev) ? home
      : prev && sincePrev !== null && sincePrev <= 30 ? prev : next && next.type !== "departure" ? next : (sincePrev !== null && sincePrev > 120 && home) ? home : prev ?? home ?? stops[0] ?? null;
    const limits = [
      prev && prev.lat != null && prev.lng != null && sincePrev !== null && sincePrev <= 60 ? { from: prev.title, lat: prev.lat, lng: prev.lng, km: reach(sincePrev) } : null,
      next && next.lat != null && next.lng != null && next.type !== "departure" ? { from: next.title, lat: next.lat, lng: next.lng, km: reach(toMin(next.start) - toMin(i.end)) } : null,
    ].filter((x): x is { from: string; lat: number; lng: number; km: number } => x !== null);
    return {
      dayIndex: d.index, date: d.date, meal, start: i.start, end: i.end, near: at ? { name: at.title, lat: at.lat, lng: at.lng } : null,
      comingFrom: prev ? prev.title : null, goingTo: next ? next.title : null, minutesBeforeNextStop: next ? toMin(next.start) - toMin(i.end) : null,
      withinKmOf: limits.map((l) => ({ place: l.from, km: Math.round(l.km * 10) / 10 })), limits,
    };
  }));
  const scheduledNames = new Set(days.flatMap((d) => d.items.filter((i) => i.type === "activity" || i.type === "anchor").map((i) => slug(i.title))));
  const people = Math.max(1, brief.travelers.adults + brief.travelers.children);
  let coverageAsked = false;
  ctx.note("matching dishes to each day's route");

  // First look is one Places search per base the days use; the model searches further only for stops far from the centre.
  const usedBases = [...new Map(days.map((d) => [d.baseId, baseOf(d.baseId)])).values()].slice(0, 6);
  const diet = brief.hard.dietary.join(" ");
  const known: { lat: number; lng: number }[] = [];
  const found = await withRunTools(ctx, () => Promise.all(usedBases.map(async (base): Promise<[string, Record<string, unknown>[]]> => {
    try {
      const list = await places.searchText({ query: `best ${diet ? `${diet} ` : ""}local restaurants in ${base.name}${country ? `, ${country}` : ""}`, near: { lat: base.lat, lng: base.lng }, radiusM: 6_000, includedType: "restaurant", minRating: 4.2, maxResults: 20 }, { signal: ctx.signal });
      registry.add(list);
      // The pool for matching in code is wider than what the model reads: casual places and cafes too, a little further out.
      const more = await Promise.all([`casual places to eat and street food in ${base.name}${country ? `, ${country}` : ""}`, `cafes and bakeries for breakfast and lunch in ${base.name}${country ? `, ${country}` : ""}`, `${diet ? `${diet} ` : ""}dinner restaurants in ${base.name}${country ? `, ${country}` : ""}`].map((query) =>
        places.searchText({ query, near: { lat: base.lat, lng: base.lng }, radiusM: 8_000, minRating: 4, maxResults: 20 }, { signal: ctx.signal }).catch(() => [])));
      for (const extra of more) registry.add(extra);
      known.push(...list.filter((x) => x.businessStatus !== "CLOSED_PERMANENTLY"));
      return [base.id, mine(list.filter((x) => x.businessStatus !== "CLOSED_PERMANENTLY")).slice(0, 15).map(placeForFood)];
    } catch {
      return [base.id, []];
    }
  })));
  const nearbyRestaurants = Object.fromEntries(found);
  // And a closer look around each place a meal falls (grouped to about a kilometre, eight lookups at most), so the model
  // can choose from real kitchens next to the day's route without searching for them itself.
  const points = new Map<string, { name: string; lat: number; lng: number; slots: string[] }>();
  for (const m of mealSlots) {
    if (!m.near || m.near.lat == null || m.near.lng == null) continue;
    const key = `${m.near.lat.toFixed(2)},${m.near.lng.toFixed(2)}`;
    const p = points.get(key) ?? { name: m.near.name, lat: m.near.lat, lng: m.near.lng, slots: [] };
    p.slots.push(`day ${m.dayIndex + 1} ${m.meal}`);
    points.set(key, p);
  }
  const aroundMeals = await withRunTools(ctx, () => Promise.all(needsLook([...points.values()], known).map(async (p) => {
    try {
      const list = await places.searchText({ query: `${diet ? `${diet} ` : ""}restaurants near ${p.name}`, near: { lat: p.lat, lng: p.lng }, radiusM: 1_200, includedType: "restaurant", minRating: 4.2, maxResults: 12 }, { signal: ctx.signal });
      registry.add(list);
      return { near: p.name, for: p.slots, restaurants: mine(list.filter((x) => x.businessStatus !== "CLOSED_PERMANENTLY")).slice(0, 10).map(placeForFood) };
    } catch {
      return { near: p.name, for: p.slots, restaurants: [] };
    }
  })));
  if (pack) ledger.allow(pack.sources.map((s) => s.url));

  return agentLoop({
    agent: "food_scout", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 3, tools: [placesSearchTool(registry, { maxCalls: 1 })], web: { searches: brief.hard.dietary.length > 0 ? 2 : 0, fetches: 0 }, onUrls: (urls) => ledger.addWeb(urls),
    content: userContent({
      travelers: brief.travelers, budgetLevel: brief.budget.level, dietary: brief.hard.dietary, avoid: brief.hard.avoid, interests: brief.interests, rawPrompt: brief.rawPrompt,
      taste: Object.fromEntries(Object.entries(taste.traits).filter(([, v]) => v.uncertainty <= 0.7).map(([k, v]) => [k, Math.round(v.mean * 100) / 100])),
      signatureDishes: pack?.dishes ?? null,
      days: days.map((d) => ({
        index: d.index, date: d.date, baseId: d.baseId, base: baseOf(d.baseId).name, title: d.title,
        items: d.items.map((i) => ({ type: i.type, title: i.title, start: i.start, end: i.end, lat: i.lat, lng: i.lng })),
      })),
      mealSlots: mealSlots.map(({ limits: _limits, ...slot }) => slot), aroundMeals, nearbyRestaurants,
    }),
    toOutput: (w) => {
      const picks: DiningPick[] = [];
      const used = new Set<string>();
      const filled = new Set<string>();
      const problems: string[] = [];
      for (const p of w.picks) {
        const place = registry.get(p.placeId);
        const dayIndex = Math.round(p.dayIndex);
        if (!place || used.has(place.placeId) || !dayIndexes.has(dayIndex)) continue;
        if (place.businessStatus && place.businessStatus !== "OPERATIONAL") continue;
        // A place already on the day plan as a stop is not also a meal pick.
        if (scheduledNames.has(slug(place.name))) continue;
        const slotKey = `${dayIndex}:${p.meal}`;
        const slot = mealSlots.find((m) => m.dayIndex === dayIndex && m.meal === p.meal);
        if ((p.meal === "lunch" || p.meal === "dinner") && (filled.has(slotKey) || !slot)) continue;
        // Google's hours decide whether it is open for that meal on that weekday.
        if (slot && isIsoDate(slot.date) && isOpenAt(place, weekday(slot.date), toMin(slot.start), Math.min(toMin(slot.start) + 60, 24 * 60 - 1)) === false) {
          problems.push(`${place.name} is closed for ${p.meal} on day ${dayIndex + 1} (${slot.date}, ${slot.start}); pick a place that is open then`);
          continue;
        }
        const tooFar = !coverageAsked && slot ? slot.limits.find((l) => kmBetween(place, l) > l.km) : undefined;
        if (tooFar) {
          problems.push(`${place.name} is ${kmBetween(place, tooFar).toFixed(1)} km from ${tooFar.from}, too far for the time the plan leaves around the day ${dayIndex + 1} ${p.meal} (within ${tooFar.km.toFixed(1)} km); pick a table nearer, searching around that stop if you need to`);
          continue;
        }
        const maps: Source[] = place.googleMapsUri ? [{ url: place.googleMapsUri, title: `${place.name} on Google Maps`, retrievedAt: ctx.now }] : [];
        const sources = [...maps, ...ledger.stamp(p.sources, { strict: true })].slice(0, 3);
        if (sources.length === 0) continue;
        used.add(place.placeId);
        filled.add(slotKey);
        // An honest estimate for the whole party when the model gave none: by price level, per person.
        const perHead = p.priceLevel === "$" ? 12 : p.priceLevel === "$$" ? 30 : 70;
        picks.push({
          id: `dining-d${dayIndex + 1}-${p.meal}-${slug(place.name)}`.slice(0, 80), dayIndex, meal: p.meal, name: place.name, placeId: place.placeId, lat: place.lat, lng: place.lng, dish: FILLER.test(p.dish.trim()) ? null : p.dish.trim(), why: FILLER.test(p.why.trim()) ? `${place.rating ? `Rated ${place.rating}, ` : ""}${slot?.near ? `close to ${slot.near.name}` : "close to where you will be"}.`.replace(/^c/, "C") : p.why.trim(),
          priceLevel: p.priceLevel, estCost: mealCost(p.estCostUsd > 0 ? p.estCostUsd : perHead * people, p.priceLevel, people, route.entryAirport, brief.budget.level), needsBooking: p.needsBooking, rating: place.rating,
          ...(people > 1 ? { why: eachNote(FILLER.test(p.why.trim()) ? "" : p.why.trim(), mealCost(p.estCostUsd > 0 ? p.estCostUsd : perHead * people, p.priceLevel, people, route.entryAirport, brief.budget.level), people) || undefined } : {}),
          photos: place.photoRefs.slice(0, 1).map((ref) => photoUrl(ref)), sources,
        });
      }
      if (picks.length === 0) throw new Error("No usable picks: each needs a placeId that appears in nearbyRestaurants or in a places_search result from this run, and a dayIndex from the input.");
      // A table that was closed or out of reach goes back to the model once. A meal simply left without one is not
      // worth another round: it is given the best table within reach from what this run already found.
      if (problems.length > 0 && !coverageAsked) {
        coverageAsked = true;
        throw new Error(`${problems.join("; ")}. Return the complete list again with those fixed, keeping the picks that were fine.`);
      }
      for (const m of mealSlots) {
        if (m.meal === "breakfast" || filled.has(`${m.dayIndex}:${m.meal}`)) continue;
        const place = tableFor(m, registry.all(), used, (p) => !!p.googleMapsUri && !scheduledNames.has(slug(p.name))
          && !(isIsoDate(m.date) && isOpenAt(p, weekday(m.date), toMin(m.start), Math.min(toMin(m.start) + 60, 24 * 60 - 1)) === false));
        if (!place) continue;
        used.add(place.placeId);
        filled.add(`${m.dayIndex}:${m.meal}`);
        const level = place.priceLevel == null ? "$$" as const : place.priceLevel <= 1 ? "$" as const : place.priceLevel === 2 ? "$$" as const : "$$$" as const;
        picks.push({
          id: `dining-d${m.dayIndex + 1}-${m.meal}-${slug(place.name)}`.slice(0, 80), dayIndex: m.dayIndex, meal: m.meal, name: place.name, placeId: place.placeId, lat: place.lat, lng: place.lng, dish: null,
          why: `${place.rating ? `Rated ${place.rating}${place.reviewCount ? ` by ${place.reviewCount.toLocaleString("en-US")} diners` : ""}, and ` : ""}${m.near ? `close to ${m.near.name}` : "close to where you will be"}.`.replace(/^c/, "C"),
          priceLevel: level, estCost: (level === "$" ? 12 : level === "$$" ? 30 : 70) * people, needsBooking: false, rating: place.rating,
          photos: place.photoRefs.slice(0, 1).map((ref) => photoUrl(ref)), sources: [{ url: place.googleMapsUri as string, title: `${place.name} on Google Maps`, retrievedAt: ctx.now }],
        });
      }
      const missing = mealSlots.filter((m) => m.meal !== "breakfast" && !filled.has(`${m.dayIndex}:${m.meal}`));
      if (missing.length > 0 && !coverageAsked) {
        coverageAsked = true;
        throw new Error(`${problems.length ? `${problems.join("; ")}. ` : ""}${missing.length ? `These meals on the day plan have no pick: ${missing.map((m) => `day ${m.dayIndex + 1} ${m.meal} at ${m.start}${m.near ? ` near ${m.near.name}` : ""}`).join("; ")}. ` : ""}Return the complete list again with exactly one pick for every lunch and dinner in mealSlots, each a different place from nearbyRestaurants or your places_search results.`);
      }
      picks.sort((a, b) => a.dayIndex - b.dayIndex);
      // The card states counts, so that sentence is always written in code; the model adds at most one short remark.
      const pool = registry.all().map(toCandidate).filter((c): c is DiningCandidate => c !== null);
      return { picks, summary: countedSummary(picks, w.summary.trim().split(/(?<=[.!?])\s+/)[0] ?? ""), ...(pool.length > 0 ? { pool } : {}) };
    },
  });
}
