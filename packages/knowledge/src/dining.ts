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
  /** Let a meal with nothing after it start later than planned to reach its table (the day plan moves it). */
  slide?: boolean;
  /** placeId -> minutes of preference: places worth going a little out of the way for (must-tries, the home of a signature dish). */
  prefer?: Record<string, number>;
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
      // The last meal of a day can simply be eaten a little later: with nothing after it, the minutes before it are not a limit.
      const free = o.slide === true && slot.to === null;
      if ((!free && slot.gapBefore != null && slot.from && fromMin > slot.gapBefore + 5) || (slot.gapAfter != null && slot.to && toMin > slot.gapAfter + 5)) continue;
      const direct = slot.from && slot.to ? minutes(km(slot.from, slot.to)) : 0;
      const detour = Math.max(0, fromMin + toMin - direct);
      const level = t.priceLevel ?? ideal;
      const special: boolean = slot.meal === "dinner" && !hadSpecial && o.budget !== "low" && level === ideal + 1 && (t.rating ?? 0) >= 4.5;
      const priceGap: number = special ? 0 : Math.abs(level - ideal) + (o.budget === "low" && level >= 3 ? 3 : 0);
      const cost: number = detour + (slot.from ? fromMin * 0.5 : toMin * 0.5) - ((t.rating ?? 4) - 4) * 12 - Math.min(4, Math.log10((t.reviewCount ?? 0) + 10)) + priceGap * 6 + (cuisineOf(t) === lastCuisine && lastCuisine !== "other" ? 8 : 0) - (special ? 4 : 0) - (o.prefer?.[t.placeId] ?? 0);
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

/* ------------------------------------------------------------------ */
/* Meal slots of a day plan                                             */
/* ------------------------------------------------------------------ */

interface PlanItem { type: string; title: string; start: string; end: string; lat: number | null; lng: number | null; placeId?: string | null }
interface PlanDay { index: number; date: string; items: PlanItem[] }
const clock = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Every lunch and dinner on a day plan that has no table yet, as a slot to match: when it is, where the traveler is
 * coming from and going to, and the minutes the plan leaves on each side. With nothing located before it, the
 * traveler comes from the stay (the first transfer of the trip that has a place).
 */
export function mealSlotsOf(days: PlanDay[]): MealSlot[] {
  const at = (x: PlanItem | undefined): { lat: number; lng: number } | null => (x && x.lat != null && x.lng != null ? { lat: x.lat, lng: x.lng } : null);
  const anyHome = days.flatMap((x) => x.items).find((x) => x.type === "transfer" && at(x) !== null);
  const slots: MealSlot[] = [];
  for (const d of days) {
    d.items.forEach((it, k) => {
      if (it.type !== "meal" || it.placeId || it.title.includes("·") || !/^(lunch|dinner)$/i.test(it.title.trim())) return;
      const prev = d.items.slice(0, k).reverse().find((x) => at(x) !== null && x.type !== "arrival");
      const next = d.items.slice(k + 1).find((x) => at(x) !== null && x.type !== "departure");
      const home = d.items.find((x) => x.type === "transfer" && at(x) !== null) ?? anyHome;
      slots.push({
        dayIndex: d.index, meal: /^dinner/i.test(it.title) ? "dinner" : "lunch", weekday: new Date(`${d.date}T12:00:00Z`).getUTCDay(), startMin: clock(it.start),
        from: at(prev) ?? at(home), to: at(next), gapBefore: prev ? Math.max(20, clock(it.start) - clock(prev.end)) : null, gapAfter: next ? Math.max(20, clock(next.start) - clock(it.end)) : null,
      });
    });
  }
  return slots;
}

/* ------------------------------------------------------------------ */
/* Signature dishes                                                     */
/* ------------------------------------------------------------------ */

export interface SignatureDish { dish: string; placeIds: string[]; note: string }

/**
 * Makes sure each signature dish is eaten at least once, as far as there are meals for them: a dish none of the
 * matched tables serves takes the slot where one of its places fits best (open then, within reach, in the diet), in
 * place of a table that was nobody's must-try. Returns the matches and which dish each table is there for. Pure.
 */
export function coverSignatures(matches: Match[], pool: Table[], dishes: SignatureDish[], o: MatchOptions): { matches: Match[]; dishOf: Record<string, string> } {
  const minutes = o.minutes ?? hop;
  const limit = (o.maxMinutes ?? 20) + 10;
  const out = matches.map((m) => ({ ...m }));
  const dishOf: Record<string, string> = {};
  const byId = new Map(pool.map((t) => [t.placeId, t] as const));
  const held = new Set<number>(); // slots already given to a signature dish
  for (const d of dishes) {
    const here = out.findIndex((m, i) => d.placeIds.includes(m.table.placeId) && !dishOf[m.table.placeId] && !held.has(i));
    if (here >= 0) { dishOf[(out[here] as Match).table.placeId] = d.dish; held.add(here); continue; }
    let best: { i: number; table: Table; fromMin: number; toMin: number; cost: number } | null = null;
    for (const id of d.placeIds) {
      const t = byId.get(id);
      if (!t || out.some((m) => m.table.placeId === id) || (o.taken ?? []).includes(id) || !suitsDiet(t, o.dietary)) continue;
      out.forEach((m, i) => {
        if (held.has(i) || shutAt(t, m.slot.weekday, m.slot.startMin)) return;
        if (m.slot.meal === "dinner" && (t.tags.includes("cafe") || t.tags.includes("bakery"))) return;
        const fromMin = m.slot.from ? minutes(km(m.slot.from, t)) : 0;
        const toMin = m.slot.to ? minutes(km(t, m.slot.to)) : 0;
        if (fromMin > limit && !(m.slot.to && toMin <= limit)) return;
        if ((m.slot.gapBefore != null && m.slot.from && fromMin > m.slot.gapBefore + 5) || (m.slot.gapAfter != null && m.slot.to && toMin > m.slot.gapAfter + 5)) return;
        const cost = fromMin + toMin - (o.prefer?.[m.table.placeId] ? -30 : 0);
        if (best === null || cost < best.cost - 1e-9) best = { i, table: t, fromMin, toMin, cost };
      });
    }
    const b = best as { i: number; table: Table; fromMin: number; toMin: number; cost: number } | null;
    if (!b) continue;
    const slot = (out[b.i] as Match).slot;
    out[b.i] = { slot, table: b.table, minutesFrom: b.fromMin, minutesTo: b.toMin, special: false };
    dishOf[b.table.placeId] = d.dish;
    held.add(b.i);
  }
  return { matches: out, dishOf };
}

/* ------------------------------------------------------------------ */
/* A written reason must agree with the data                            */
/* ------------------------------------------------------------------ */

/**
 * Whether a one-line reason for a table agrees with what is known about it. A reason is thrown out (and the one built
 * from the data used instead) when it quotes a rating the place does not have, calls a dear place cheap or a cheap one
 * fine dining, promises a walk the plan does not have, names a cuisine the listing contradicts, claims a diet the
 * listing does not show, or talks about a different restaurant from the pool.
 */
export function reasonAgrees(reason: string, table: Table, facts: { minutesFrom?: number | null; otherNames?: string[] } = {}): boolean {
  const r = reason.trim();
  if (r.length < 12 || r.length > 220) return false;
  const low = r.toLowerCase();
  for (const m of low.matchAll(/\b([1-5]\.\d)\b(?!\s*(km|mi|h|hours?|min))/g)) {
    if (table.rating == null || Math.abs(Number(m[1]) - table.rating) > 0.051) return false;
  }
  for (const m of low.matchAll(/\b(\d[\d,.]*)\s*(k\b)?\+?\s*(reviews?|ratings?|diners|visitors)\b/g)) {
    const n = Number((m[1] ?? "").replace(/,/g, "")) * (m[2] ? 1000 : 1);
    if (table.reviewCount == null || n > table.reviewCount * 1.2 || n < table.reviewCount * 0.5) return false;
  }
  const level = table.priceLevel;
  if (level != null && level >= 3 && /\b(cheap|budget|inexpensive|bargain|wallet-friendly|low[- ]cost)\b/.test(low)) return false;
  if (level != null && level <= 1 && /\b(fine dining|upscale|splurge|high[- ]end|michelin|white[- ]tablecloth|tasting menu)\b/.test(low)) return false;
  const walk = /\b(\d{1,3})[- ]?min(ute)?s?\b/.exec(low);
  if (walk && facts.minutesFrom != null && Math.abs(Number(walk[1]) - facts.minutesFrom) > Math.max(4, facts.minutesFrom * 0.5)) return false;
  if (/\b(next door|steps from|right by|around the corner)\b/.test(low) && facts.minutesFrom != null && facts.minutesFrom > 8) return false;
  const kinds = table.tags.filter((t) => CUISINES.includes(t) && !["cafe", "bakery", "street", "vegetarian", "vegan"].includes(t));
  const named = CUISINES.filter((c) => !["cafe", "bakery", "street", "vegetarian", "vegan", "noodle", "seafood", "bbq", "burger", "pizza", "sushi", "ramen", "steak", "tapas"].includes(c) && new RegExp(`\\b${c}\\b`).test(low));
  if (kinds.length > 0 && named.length > 0 && !named.some((c) => kinds.includes(c)) && !kinds.every((k) => ["noodle", "seafood", "bbq", "burger", "pizza", "sushi", "ramen", "steak", "tapas"].includes(k))) return false;
  if (/\b(vegan|vegetarian)\b/.test(low) && !VEG.test(`${table.name} ${table.tags.join(" ")}`.toLowerCase()) && !/\b(options?|dishes|choices|friendly)\b/.test(low)) return false;
  const own = table.name.toLowerCase();
  for (const other of facts.otherNames ?? []) {
    const o = other.trim().toLowerCase();
    if (o.length >= 5 && o !== own && !own.includes(o) && !o.includes(own) && low.includes(o)) return false;
  }
  return true;
}

/**
 * Every slot matched, in two passes: the ordinary one (a table within twenty minutes, inside the time the plan
 * leaves), then, for a meal still without one, the best table within forty minutes, letting the day's last meal
 * start later to reach it. A meal keeps no table only when nothing suitable is open within that.
 */
export function matchAllMeals(slots: MealSlot[], pool: Table[], o: MatchOptions): Match[] {
  const first = matchMeals(slots, pool, o);
  const open = slots.filter((sl) => !first.some((m) => m.slot === sl));
  if (open.length === 0) return first;
  const wider = matchMeals(open, pool, { ...o, maxMinutes: Math.max(40, o.maxMinutes ?? 0), slide: true, taken: [...(o.taken ?? []), ...first.map((m) => m.table.placeId)] });
  return [...first, ...wider].sort((a, b) => a.slot.dayIndex - b.slot.dayIndex || a.slot.startMin - b.slot.startMin);
}
