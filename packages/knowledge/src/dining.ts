/**
 * Matching meals to restaurants in code. The Food Scout gathers a large pool of real places for each base; this
 * assigns every meal the best one that is open, within reach of where the traveler is, right for the budget and the
 * diet, and not a repeat. Pure and deterministic: the same pool and the same day give the same tables.
 */

export interface Table {
  placeId: string;
  name: string;
  lat: number;
  lng: number;
  rating: number | null;
  reviewCount: number | null;
  /** Google's 0..4, null when unknown. */
  priceLevel: number | null;
  /** Lower-case words that say what it serves ("vietnamese", "seafood", "cafe", "vegetarian"). */
  tags: string[];
  /** Opening periods by weekday (0 = Sunday), minutes from midnight; null when Google lists none. */
  hours: { day: number; open: number; close: number }[] | null;
  mapsUrl: string | null;
  photo: string | null;
}

export interface MealSlot {
  dayIndex: number;
  meal: "breakfast" | "lunch" | "dinner";
  /** Weekday of that date, 0 = Sunday. */
  weekday: number;
  startMin: number;
  /** Where the traveler is coming from and going to (either may be unknown). */
  from: { lat: number; lng: number } | null;
  to: { lat: number; lng: number } | null;
  /** Minutes the plan leaves before and after the meal for getting there and on (null = no limit on that side). */
  gapBefore: number | null;
  gapAfter: number | null;
}

export interface MatchOptions {
  budget: "low" | "mid" | "high";
  /** Words the place must not contradict ("vegetarian", "vegan", "halal"...). */
  dietary: string[];
  /** placeIds already used on the trip (kept tables), never offered twice. */
  taken?: string[];
  /** Minutes for a hop of this many kilometres (the day plan's own travel model). */
  minutes?: (km: number) => number;
  /** A table further than this many minutes from the traveler is not offered at all. */
  maxMinutes?: number;
}

const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => {
  const rad = (x: number): number => (x * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
};
const hop = (d: number): number => (d < 1.2 ? Math.max(3, Math.round((d / 5) * 60)) : Math.round((d / (d <= 8 ? 22 : 35)) * 60 + 10));

const MEATY = /\b(steak|bbq|barbecue|grill|burger|seafood|fish|sushi|churrasc|kebab|chicken|meat|butcher|oyster|ramen|tonkatsu|yakitori)\b/;
const VEG = /\b(vegetarian|vegan|plant|veg)\b/;
const CUISINES = ["vietnamese", "japanese", "sushi", "ramen", "italian", "pizza", "indian", "goan", "seafood", "portuguese", "french", "thai", "chinese", "korean", "mexican", "american", "burger", "steak", "indonesian", "balinese", "spanish", "tapas", "mediterranean", "cafe", "bakery", "vegetarian", "vegan", "bbq", "noodle", "street"];

/** The cuisine a table counts as for variety: its first recognisable tag, else "other". */
export const cuisineOf = (t: Table): string => t.tags.find((x) => CUISINES.includes(x)) ?? "other";

/** True when Google's hours say it is shut for that hour on that weekday; unknown hours never rule a place out. */
export function shutAt(t: Table, weekday: number, startMin: number): boolean {
  if (!t.hours || t.hours.length === 0) return false;
  return !t.hours.some((p) => p.day === weekday && p.open <= startMin && (p.close >= startMin + 45 || p.close <= p.open));
}

/** Whether a table suits the diet: a vegetarian or vegan traveler is not sent to a grill or a fish restaurant. */
export function suitsDiet(t: Table, dietary: string[]): boolean {
  const need = dietary.join(" ").toLowerCase();
  if (!VEG.test(need)) return true;
  const said = `${t.name} ${t.tags.join(" ")}`.toLowerCase();
  return VEG.test(said) || !MEATY.test(said);
}

export interface Match { slot: MealSlot; table: Table; minutesFrom: number; minutesTo: number; special: boolean }

/**
 * One table per slot, in day order. Cost of a candidate: the minutes it adds to the way between the stops around the
 * meal, less its rating, plus a penalty for repeating the previous meal's cuisine and for a price level that does not
 * fit the budget. Cafes and bakeries are for breakfast and lunch; one dinner on the trip may be a step up in price
 * when the budget is not low. A slot keeps no table only when nothing open and suitable is within `maxMinutes`.
 */
export function matchMeals(slots: MealSlot[], pool: Table[], o: MatchOptions): Match[] {
  const minutes = o.minutes ?? hop;
  const limit = o.maxMinutes ?? 20;
  const used = new Set(o.taken ?? []);
  const out: Match[] = [];
  let lastCuisine = "";
  let hadSpecial = false;
  const ideal = o.budget === "low" ? 1 : o.budget === "mid" ? 2 : 3;
  for (const slot of [...slots].sort((a, b) => a.dayIndex - b.dayIndex || a.startMin - b.startMin)) {
    let best: { m: Match; cost: number } | null = null;
    for (const t of pool) {
      if (used.has(t.placeId) || shutAt(t, slot.weekday, slot.startMin) || !suitsDiet(t, o.dietary)) continue;
      const cafe = t.tags.includes("cafe") || t.tags.includes("bakery");
      if (slot.meal === "dinner" && cafe) continue;
      const fromMin = slot.from ? minutes(km(slot.from, t)) : 0;
      const toMin = slot.to ? minutes(km(t, slot.to)) : 0;
      if ((slot.from && fromMin > limit && !(slot.to && toMin <= limit)) || (!slot.from && slot.to && toMin > limit)) continue;
      if ((slot.gapBefore != null && slot.from && fromMin > slot.gapBefore + 5) || (slot.gapAfter != null && slot.to && toMin > slot.gapAfter + 5)) continue;
      const direct = slot.from && slot.to ? minutes(km(slot.from, slot.to)) : 0;
      const detour = Math.max(0, fromMin + toMin - direct);
      const level = t.priceLevel ?? ideal;
      const special: boolean = slot.meal === "dinner" && !hadSpecial && o.budget !== "low" && level === ideal + 1 && (t.rating ?? 0) >= 4.5;
      const priceGap: number = special ? 0 : Math.abs(level - ideal) + (o.budget === "low" && level >= 3 ? 3 : 0);
      const cost: number = detour + (slot.from ? fromMin * 0.5 : toMin * 0.5) - ((t.rating ?? 4) - 4) * 12 - Math.min(4, Math.log10((t.reviewCount ?? 0) + 10)) + priceGap * 6 + (cuisineOf(t) === lastCuisine && lastCuisine !== "other" ? 8 : 0) - (special ? 4 : 0);
      if (best === null || cost < best.cost - 1e-9 || (Math.abs(cost - best.cost) <= 1e-9 && t.placeId < best.m.table.placeId)) best = { m: { slot, table: t, minutesFrom: fromMin, minutesTo: toMin, special }, cost };
    }
    if (!best) continue;
    used.add(best.m.table.placeId);
    lastCuisine = cuisineOf(best.m.table);
    hadSpecial = hadSpecial || best.m.special;
    out.push(best.m);
  }
  return out;
}

/** What a table of that price level costs a head, by the country's cost level ("low" | "medium" | "high"). */
export function headCost(priceLevel: number | null, tier: "low" | "medium" | "high", budget: "low" | "mid" | "high"): number {
  const level = priceLevel ?? (budget === "low" ? 1 : budget === "mid" ? 2 : 3);
  const base = level <= 1 ? 12 : level === 2 ? 28 : level === 3 ? 60 : 110;
  return Math.max(2, Math.round(base * (tier === "low" ? 0.45 : tier === "high" ? 1.4 : 1)));
}
