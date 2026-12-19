import type { AgentInput, AgentOutput, DiningCandidate, DiningPick, Source } from "@trip/protocol";
import { AIRPORTS, costTier, coverSignatures, cuisineOf, headCost, matchAllMeals, mealSlotsOf, reasonAgrees, suitsDiet, type Match, type SignatureDish } from "@trip/knowledge";
import { photoUrl, places, type PlaceLite } from "@trip/tools";
import { z } from "zod";
import { structuredCall, userContent, withRunTools, type RunCtx } from "../claude";
import { resolvePack } from "../shared/pack";
import { slug } from "../shared/text";
import { PlaceRegistry } from "../shared/tools";
import { PROPOSE_SYSTEM, WRITE_SYSTEM } from "./prompt";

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

/**
 * Google Places searches one run may make. Each is billed ($0.04 at list price) and they are nearly all of this
 * agent's cost; without a limit a trip with six bases could make 28. Two trips (two and three bases) replayed at 10
 * kept a table for every meal, at the same ratings.
 */
export const MAX_LOOKUPS = 10;

/**
 * How many of the four searches each base gets: one each, then one more at a time, the base with the most meals first,
 * until two of the run's lookups are left for meals far from everything found.
 */
export function searchPlan(bases: { id: string; meals: number }[], max = MAX_LOOKUPS): Map<string, number> {
  const plan = new Map(bases.map((b) => [b.id, 1]));
  const order = [...bases].sort((a, b) => b.meals - a.meals);
  let left = max - 2 - bases.length;
  for (let round = 2; round <= 4; round++) for (const b of order) if (left > 0) { plan.set(b.id, round); left -= 1; }
  return plan;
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

const ProposeWire = z.object({
  signature: z.array(z.object({ dish: z.string(), placeIds: z.array(z.string()), note: z.string() })),
  mustTry: z.array(z.object({ placeId: z.string(), why: z.string() })),
});
const WriteWire = z.object({ tables: z.array(z.object({ key: z.string(), dish: z.string(), reason: z.string() })) });

/** A reason that talks about the list it was written from, or about what is not known, is not a reason to eat somewhere. */
const ABOUT_THE_DATA = /\b(listing|shortlist|the data|not (listed|specified|say|known)|does not say|doesn'?t say|no (specific|particular) dish|unknown what|unclear what)\b/i;
const MEATY_DISH = /\b(beef|pork|chicken|lamb|duck|bacon|ham|steak|fish|shrimp|prawn|crab|squid|clam|oyster|scallop|tuna|salmon|sausage|meat)\b/i;

/** The code-built reason for a table: what it serves, how it is rated, how far it is. Always true to the data. */
export function plainReason(t: DiningCandidate, minutesFrom: number): string {
  const kind = cuisineOf(t);
  return `${kind !== "other" ? `${kind[0]?.toUpperCase()}${kind.slice(1)} · ` : ""}${t.rating ? `rated ${t.rating}${t.reviewCount ? ` by ${t.reviewCount.toLocaleString("en-US")}` : ""}, ` : ""}${minutesFrom <= 12 ? `${Math.max(3, minutesFrom)} min from where you are` : "on your way"}.`.replace(/^r/, "R");
}

/**
 * Dining, matcher first. The Food Scout gathers a wide pool of real restaurants around the route (no model), proposes
 * the destination's signature dishes and a few must-try places (one small call), code assigns every lunch and dinner
 * on the day plan from the pool (open then, within reach, in budget, right for the diet, each signature dish at least
 * once), and one more small call writes the dish and a one-line reason for each assigned table. Whatever it writes is
 * checked against the data; a line that contradicts it is replaced by one built from the data.
 */
export async function run(input: AgentInput<"food_scout">, ctx: RunCtx): Promise<AgentOutput<"food_scout">> {
  const { brief, route, days } = input;
  const pack = resolvePack(null, brief, route);
  const registry = new PlaceRegistry();
  const country = brief.destination?.country ?? pack?.country ?? "";
  const baseOf = (id: string) => route.bases.find((b) => b.id === id) ?? route.bases[0]!;
  const diet = brief.hard.dietary.join(" ");
  const people = Math.max(1, brief.travelers.adults + brief.travelers.children);
  const tier = costTier(AIRPORTS[route.entryAirport.trim().toUpperCase()]?.country ?? null);
  const scheduledNames = new Set(days.flatMap((d) => d.items.filter((i) => i.type === "activity" || i.type === "anchor").map((i) => slug(i.title))));
  const slots = mealSlotsOf(days);
  ctx.note("gathering restaurants around each day's route");

  // 1. The pool: up to four searches per base, then a closer look around meals that fall far from what those found.
  const usedBases = [...new Map(days.map((d) => [d.baseId, baseOf(d.baseId)])).values()].slice(0, 6);
  const mealsAt = (id: string): number => slots.filter((m) => baseOf(days.find((d) => d.index === m.dayIndex)?.baseId ?? "").id === id).length;
  const plan = searchPlan(usedBases.map((b) => ({ id: b.id, meals: mealsAt(b.id) })));
  const known: { lat: number; lng: number }[] = [];
  const byBase = new Map<string, PlaceLite[]>();
  await withRunTools(ctx, () => Promise.all(usedBases.map(async (base) => {
    const where = `${base.name}${country ? `, ${country}` : ""}`;
    // The most useful first: a trip with several bases runs only the first few for each (see `searchPlan`).
    const queries: [string, number, boolean][] = [
      [`best ${diet ? `${diet} ` : ""}local restaurants in ${where}`, 6_000, true], [`cafes and bakeries for breakfast and lunch in ${where}`, 8_000, false],
      [`casual places to eat and street food in ${where}`, 8_000, false], [`${diet ? `${diet} ` : ""}dinner restaurants in ${where}`, 8_000, false],
    ];
    const lists = await Promise.all(queries.slice(0, plan.get(base.id) ?? 1).map(([query, radiusM, strict]) =>
      places.searchText({ query, near: { lat: base.lat, lng: base.lng }, radiusM, minRating: strict ? 4.2 : 4, maxResults: 20, ...(strict ? { includedType: "restaurant" } : {}) }, { signal: ctx.signal }).catch(() => [] as PlaceLite[])));
    const all = lists.flat();
    registry.add(all);
    known.push(...all);
    byBase.set(base.id, all);
  })));
  const points = new Map<string, { lat: number; lng: number }>();
  for (const m of slots) for (const pt of [m.from, m.to]) if (pt) points.set(`${pt.lat.toFixed(2)},${pt.lng.toFixed(2)}`, pt);
  const looksLeft = Math.min(4, MAX_LOOKUPS - [...plan.values()].reduce((n, k) => n + k, 0));
  await withRunTools(ctx, () => Promise.all(needsLook([...points.values()], known, looksLeft).map(async (pt) => {
    const list = await places.searchText({ query: `${diet ? `${diet} ` : ""}restaurants`, near: pt, radiusM: 1_200, includedType: "restaurant", minRating: 4.2, maxResults: 12 }, { signal: ctx.signal }).catch(() => [] as PlaceLite[]);
    registry.add(list);
  })));
  const tables = registry.all().filter((p) => !scheduledNames.has(slug(p.name))).map(toCandidate).filter((c): c is DiningCandidate => c !== null);
  if (tables.length === 0) throw new Error("No restaurants could be found near this route.");
  const byId = new Map(tables.map((t) => [t.placeId, t] as const));

  // 2. Signature dishes and must-try places: the one judgment call made before the tables are assigned.
  const score = (t: DiningCandidate): number => (t.rating ?? 0) * Math.log10((t.reviewCount ?? 0) + 10);
  const shortlist = usedBases.map((base) => ({
    baseId: base.id, base: base.name,
    restaurants: [...new Map((byBase.get(base.id) ?? []).map((p) => [p.placeId, byId.get(p.placeId)] as const)).values()].filter((t): t is DiningCandidate => !!t)
      .sort((x, y) => score(y) - score(x) || x.placeId.localeCompare(y.placeId)).slice(0, 28)
      .map((t) => ({ placeId: t.placeId, name: t.name, serves: t.tags, rating: t.rating, reviews: t.reviewCount, priceLevel: t.priceLevel, ...(registry.get(t.placeId)?.editorialSummary ? { summary: registry.get(t.placeId)?.editorialSummary } : {}) })),
  }));
  ctx.note("choosing the dishes this place is known for");
  let proposal: z.infer<typeof ProposeWire> = { signature: [], mustTry: [] };
  try {
    proposal = await structuredCall({
      agent: "food_scout", run: ctx, system: PROPOSE_SYSTEM, wire: ProposeWire, maxTokens: 2_500,
      content: userContent({ destination: brief.destination?.query ?? null, country, dietary: brief.hard.dietary, avoid: brief.hard.avoid, interests: brief.interests, budgetLevel: brief.budget.level, travelers: brief.travelers, knownDishes: pack?.dishes ?? null, mealsOnThePlan: slots.length, shortlist, ...(input.travelerNotes?.length ? { travelerNotes: input.travelerNotes } : {}) }),
      toOutput: (w) => w, partial: true,
    }) as unknown as z.infer<typeof ProposeWire>;
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    ctx.note(`no dish list this time (${error instanceof Error ? error.message.slice(0, 80) : "error"}); matching tables by rating and distance`);
  }
  const vegOnly = /\b(vegan|vegetarian)\b/i.test(diet);
  const signature: SignatureDish[] = [];
  for (const d of proposal.signature) {
    const dish = d.dish.trim().replace(/\s+/g, " ");
    if (FILLER.test(dish) || dish.length > 60 || (vegOnly && MEATY_DISH.test(dish)) || signature.some((x) => x.dish.toLowerCase() === dish.toLowerCase())) continue;
    signature.push({ dish, placeIds: [...new Set(d.placeIds)].filter((id) => { const t = byId.get(id); return !!t && suitsDiet(t, brief.hard.dietary); }).slice(0, 3), note: FILLER.test(d.note.trim()) ? "" : d.note.trim().slice(0, 160) });
    if (signature.length >= Math.max(2, Math.min(6, slots.length))) break;
  }
  const mustTry = new Map(proposal.mustTry.filter((m) => byId.has(m.placeId)).slice(0, 5).map((m) => [m.placeId, m.why.trim()] as const));

  // 3. Every meal slot gets its table in code.
  const prefer: Record<string, number> = {};
  for (const d of signature) for (const id of d.placeIds) prefer[id] = Math.max(prefer[id] ?? 0, 6);
  for (const id of mustTry.keys()) prefer[id] = Math.max(prefer[id] ?? 0, 10);
  const options = { budget: brief.budget.level, dietary: brief.hard.dietary, prefer };
  // A dish the model tied to no place is looked for by name among the tables themselves ("Mì Quảng Bà Mua" serves mi Quang).
  const plainName = (t: string): string => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  for (const d of signature) {
    const want = plainName(d.dish.split(" (")[0] ?? d.dish).split(" ").filter((w) => w.length >= 2);
    if (d.placeIds.length >= 3 || want.length === 0) continue;
    const named = tables.filter((t) => !d.placeIds.includes(t.placeId) && suitsDiet(t, brief.hard.dietary) && want.every((w) => ` ${plainName(t.name)} `.includes(` ${w} `))).sort((x, y) => score(y) - score(x)).slice(0, 3 - d.placeIds.length);
    d.placeIds.push(...named.map((t) => t.placeId));
  }
  for (const d of signature) for (const id of d.placeIds) prefer[id] = Math.max(prefer[id] ?? 0, 6);
  const covered = coverSignatures(matchAllMeals(slots, tables, options), tables, signature, options);
  const matches = covered.matches;
  if (matches.length === 0) throw new Error("No restaurant in reach of the day plan is open at its meal times.");
  ctx.note(`matched ${matches.length} of ${slots.length} meals to tables on your route`);

  // 4. The dish and a one-line reason for each assigned table, written once for the whole trip and checked.
  const keyOf = (m: Match): string => `d${m.slot.dayIndex + 1}-${m.slot.meal}`;
  const nearOf = (m: Match): string | null => {
    const day = days.find((d) => d.index === m.slot.dayIndex);
    const meal = day?.items.find((i) => i.type === "meal" && new RegExp(`^${m.slot.meal}$`, "i").test(i.title.trim()));
    const before = day && meal ? day.items.slice(0, day.items.indexOf(meal)).reverse().find((i) => i.type === "activity" || i.type === "anchor") : undefined;
    return before?.title ?? null;
  };
  let written: z.infer<typeof WriteWire> = { tables: [] };
  try {
    written = await structuredCall({
      agent: "food_scout", run: ctx, system: WRITE_SYSTEM, wire: WriteWire, maxTokens: 3_000,
      content: userContent({
        destination: brief.destination?.query ?? null, dietary: brief.hard.dietary, travelers: brief.travelers,
        tables: matches.map((m) => ({
          key: keyOf(m), meal: m.slot.meal, name: m.table.name, serves: m.table.tags, rating: m.table.rating, reviews: m.table.reviewCount, priceLevel: m.table.priceLevel, minutesFromPreviousStop: m.minutesFrom, after: nearOf(m),
          ...(covered.dishOf[m.table.placeId] ? { signatureDish: covered.dishOf[m.table.placeId] } : {}), ...(mustTry.get(m.table.placeId) ? { whyMustTry: mustTry.get(m.table.placeId) } : {}),
          ...(registry.get(m.table.placeId)?.editorialSummary ? { summary: registry.get(m.table.placeId)?.editorialSummary } : {}),
        })),
      }),
      toOutput: (w) => w, partial: true,
    }) as unknown as z.infer<typeof WriteWire>;
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    ctx.note(`writing the reasons from the listings (${error instanceof Error ? error.message.slice(0, 80) : "error"})`);
  }
  const lines = new Map(written.tables.map((t) => [t.key, t] as const));
  const otherNames = tables.map((t) => t.name);
  const picks: DiningPick[] = matches.map((m) => {
    const t = m.table;
    const line = lines.get(keyOf(m));
    const each = headCost(t.priceLevel, tier, brief.budget.level);
    const total = each * people;
    const level = (t.priceLevel ?? 2) <= 1 ? "$" as const : (t.priceLevel ?? 2) === 2 ? "$$" as const : "$$$" as const;
    const said = (line?.reason ?? "").trim().replace(/\s+/g, " ");
    const reason = !FILLER.test(said) && !ABOUT_THE_DATA.test(said) && reasonAgrees(said, t, { minutesFrom: m.minutesFrom, otherNames }) ? said : plainReason(t, m.minutesFrom);
    const wroteDish = (line?.dish ?? "").trim().replace(/\s+/g, " ");
    const dish = covered.dishOf[t.placeId] ?? (!FILLER.test(wroteDish) && wroteDish.length <= 80 && !(vegOnly && MEATY_DISH.test(wroteDish)) ? wroteDish : null);
    return {
      id: `dining-d${m.slot.dayIndex + 1}-${m.slot.meal}-${slug(t.name)}`.slice(0, 80), dayIndex: m.slot.dayIndex, meal: m.slot.meal, name: t.name, placeId: t.placeId, lat: t.lat, lng: t.lng, dish,
      why: eachNote(reason, total, people) || reason, priceLevel: level, estCost: total, needsBooking: m.special || (t.priceLevel ?? 0) >= 3, rating: t.rating,
      photos: t.photo ? [t.photo] : [], sources: [{ url: t.mapsUrl ?? `https://www.google.com/maps/place/?q=place_id:${t.placeId}`, title: `${t.name} on Google Maps`, retrievedAt: ctx.now } satisfies Source],
    };
  }).sort((a, b) => a.dayIndex - b.dayIndex);
  const signatureDishes = signature.map((d) => ({ dish: d.dish, placeId: Object.entries(covered.dishOf).find(([, dish]) => dish === d.dish)?.[0] ?? null, note: d.note }));
  const eaten = signatureDishes.filter((d) => d.placeId).map((d) => d.dish);
  const remark = eaten.length > 0 ? `On the list: ${eaten.slice(0, 3).join(", ")}.` : "";
  return { picks, summary: countedSummary(picks, remark), pool: tables, ...(signatureDishes.length > 0 ? { signatureDishes } : {}) };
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

