import type { AgentInput, AgentOutput, DiningPick, Source } from "@trip/protocol";
import { isOpenAt, photoUrl, places } from "@trip/tools";
import { z } from "zod";
import { agentLoop, userContent, withRunTools, type RunCtx } from "../claude";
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
export async function run(input: AgentInput<"food_scout">, ctx: RunCtx): Promise<AgentOutput<"food_scout">> {
  const baseIds = [...new Set(input.days.map((d) => d.baseId))];
  if (baseIds.length < 2 || input.days.length <= 6) return runFor(input, ctx);
  const parts = await Promise.all(baseIds.map((id) => runFor({ ...input, days: input.days.filter((d) => d.baseId === id) }, ctx).catch((error: unknown) => {
    if (ctx.signal.aborted) throw error;
    return null;
  })));
  const picks = parts.flatMap((p) => p?.picks ?? []).sort((a, b) => a.dayIndex - b.dayIndex);
  if (picks.length === 0) throw new Error("No dining picks could be researched for this route.");
  return { picks, summary: countedSummary(picks, "") };
}

async function runFor(input: AgentInput<"food_scout">, ctx: RunCtx): Promise<AgentOutput<"food_scout">> {
  const { brief, route, days, taste } = input;
  const pack = resolvePack(null, brief, route);
  const registry = new PlaceRegistry();
  const ledger = new SourceLedger(ctx.now);
  const country = brief.destination?.country ?? pack?.country ?? "";
  const baseOf = (id: string) => route.bases.find((b) => b.id === id) ?? route.bases[0]!;
  const dayIndexes = new Set(days.map((d) => d.index));
  // Every lunch and dinner the day plan holds is a slot to fill: exactly one pick each.
  const toMin = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  // The stay of each base is where its arrival transfer ends.
  const homeOf = (baseId: string): { title: string; lat: number | null; lng: number | null; type: string; start: string; end: string } | null => {
    for (const d of days) {
      if (d.baseId !== baseId) continue;
      const t = d.items.find((x) => x.type === "transfer" && x.lat != null && x.lng != null);
      if (t) return { title: t.title.replace(/^Transfer to /, ""), lat: t.lat, lng: t.lng, type: "stay", start: t.start, end: t.end };
    }
    return null;
  };
  const mealSlots = days.flatMap((d) => d.items.filter((i) => i.type === "meal").map((i) => {
    const meal = /dinner/i.test(i.title) ? "dinner" as const : /breakfast/i.test(i.title) ? "breakfast" as const : "lunch" as const;
    const stops = d.items.filter((x) => x.lat != null && x.lng != null && x.type !== "meal" && x.type !== "transfer");
    const prev = stops.filter((x) => toMin(x.end) <= toMin(i.start) + 5).pop() ?? null;
    const next = stops.find((x) => toMin(x.start) >= toMin(i.end) - 5) ?? null;
    // Where to eat: straight after a stop, near that stop; when there is time to travel first, near what comes next;
    // with nothing after it (the last evening, a free afternoon), back near the stay.
    const sincePrev = prev ? toMin(i.start) - toMin(prev.end) : null;
    const home = homeOf(d.baseId);
    const at = prev && sincePrev !== null && sincePrev <= 30 ? prev : next && next.type !== "departure" ? next : (sincePrev !== null && sincePrev > 120 && home) ? home : prev ?? home ?? stops[0] ?? null;
    return {
      dayIndex: d.index, date: d.date, meal, start: i.start, end: i.end, near: at ? { name: at.title, lat: at.lat, lng: at.lng } : null,
      comingFrom: prev ? prev.title : null, goingTo: next ? next.title : null, minutesBeforeNextStop: next ? toMin(next.start) - toMin(i.end) : null,
    };
  }));
  const scheduledNames = new Set(days.flatMap((d) => d.items.filter((i) => i.type === "activity" || i.type === "anchor").map((i) => slug(i.title))));
  const people = Math.max(1, brief.travelers.adults + brief.travelers.children);
  let coverageAsked = false;
  ctx.note("matching dishes to each day's route");

  // First look is one Places search per base the days use; the model searches further only for stops far from the centre.
  const usedBases = [...new Map(days.map((d) => [d.baseId, baseOf(d.baseId)])).values()].slice(0, 6);
  const diet = brief.hard.dietary.join(" ");
  const found = await withRunTools(ctx, () => Promise.all(usedBases.map(async (base): Promise<[string, Record<string, unknown>[]]> => {
    try {
      const list = await places.searchText({ query: `best ${diet ? `${diet} ` : ""}local restaurants in ${base.name}${country ? `, ${country}` : ""}`, near: { lat: base.lat, lng: base.lng }, radiusM: 6_000, includedType: "restaurant", minRating: 4.2, maxResults: 20 }, { signal: ctx.signal });
      registry.add(list);
      return [base.id, list.filter((x) => x.businessStatus !== "CLOSED_PERMANENTLY").slice(0, 15).map(placeForFood)];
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
  const aroundMeals = await withRunTools(ctx, () => Promise.all([...points.values()].slice(0, 8).map(async (p) => {
    try {
      const list = await places.searchText({ query: `${diet ? `${diet} ` : ""}restaurants near ${p.name}`, near: { lat: p.lat, lng: p.lng }, radiusM: 1_200, includedType: "restaurant", minRating: 4.2, maxResults: 12 }, { signal: ctx.signal });
      registry.add(list);
      return { near: p.name, for: p.slots, restaurants: list.filter((x) => x.businessStatus !== "CLOSED_PERMANENTLY").slice(0, 10).map(placeForFood) };
    } catch {
      return { near: p.name, for: p.slots, restaurants: [] };
    }
  })));
  if (pack) ledger.allow(pack.sources.map((s) => s.url));

  return agentLoop({
    agent: "food_scout", run: ctx, system: SYSTEM, wire: Wire, maxTurns: 3, tools: [placesSearchTool(registry)], web: { searches: brief.hard.dietary.length > 0 ? 2 : 0, fetches: 0 }, onUrls: (urls) => ledger.addWeb(urls),
    content: userContent({
      travelers: brief.travelers, budgetLevel: brief.budget.level, dietary: brief.hard.dietary, avoid: brief.hard.avoid, interests: brief.interests, rawPrompt: brief.rawPrompt,
      taste: Object.fromEntries(Object.entries(taste.traits).filter(([, v]) => v.uncertainty <= 0.7).map(([k, v]) => [k, Math.round(v.mean * 100) / 100])),
      signatureDishes: pack?.dishes ?? null,
      days: days.map((d) => ({
        index: d.index, date: d.date, baseId: d.baseId, base: baseOf(d.baseId).name, title: d.title,
        items: d.items.map((i) => ({ type: i.type, title: i.title, start: i.start, end: i.end, lat: i.lat, lng: i.lng })),
      })),
      mealSlots, aroundMeals, nearbyRestaurants,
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
        const maps: Source[] = place.googleMapsUri ? [{ url: place.googleMapsUri, title: `${place.name} on Google Maps`, retrievedAt: ctx.now }] : [];
        const sources = [...maps, ...ledger.stamp(p.sources, { strict: true })].slice(0, 3);
        if (sources.length === 0) continue;
        used.add(place.placeId);
        filled.add(slotKey);
        // An honest estimate for the whole party when the model gave none: by price level, per person.
        const perHead = p.priceLevel === "$" ? 12 : p.priceLevel === "$$" ? 30 : 70;
        picks.push({
          id: `dining-d${dayIndex + 1}-${p.meal}-${slug(place.name)}`.slice(0, 80), dayIndex, meal: p.meal, name: place.name, placeId: place.placeId, lat: place.lat, lng: place.lng, dish: p.dish.trim() || null, why: p.why.trim(),
          priceLevel: p.priceLevel, estCost: p.estCostUsd >= 0 ? Math.round(p.estCostUsd) : perHead * people, needsBooking: p.needsBooking, rating: place.rating,
          photos: place.photoRefs.slice(0, 1).map((ref) => photoUrl(ref)), sources,
        });
      }
      if (picks.length === 0) throw new Error("No usable picks: each needs a placeId that appears in nearbyRestaurants or in a places_search result from this run, and a dayIndex from the input.");
      const missing = mealSlots.filter((m) => m.meal !== "breakfast" && !filled.has(`${m.dayIndex}:${m.meal}`));
      if ((missing.length > 0 || problems.length > 0) && !coverageAsked) {
        coverageAsked = true;
        throw new Error(`${problems.length ? `${problems.join("; ")}. ` : ""}${missing.length ? `These meals on the day plan have no pick: ${missing.map((m) => `day ${m.dayIndex + 1} ${m.meal} at ${m.start}${m.near ? ` near ${m.near.name}` : ""}`).join("; ")}. ` : ""}Return the complete list again with exactly one pick for every lunch and dinner in mealSlots, each a different place from nearbyRestaurants or your places_search results.`);
      }
      picks.sort((a, b) => a.dayIndex - b.dayIndex);
      // The card states counts, so that sentence is always written in code; the model adds at most one short remark.
      return { picks, summary: countedSummary(picks, w.summary.trim().split(/(?<=[.!?])\s+/)[0] ?? "") };
    },
  });
}
