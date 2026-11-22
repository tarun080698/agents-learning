import { cuisineOf, headCost, matchAllMeals, mealSlotsOf, type MealSlot } from "@trip/knowledge";
import type { DayPlan, DiningCandidate, DiningPick } from "@trip/protocol";
import { defaultTravelMinutes } from "./geo";

const mealOf = (title: string): DiningPick["meal"] | null => (/^dinner\b/i.test(title) ? "dinner" : /^lunch\b/i.test(title) ? "lunch" : /^breakfast\b/i.test(title) ? "breakfast" : null);

/**
 * Names each generic meal on the day plan after the place chosen for it ("Dinner" -> "Dinner · Morning Glory"), so
 * the day reads as one plan instead of a schedule plus a separate restaurant list. The meal keeps no cost of its
 * own: dining is counted once, on the dining line. Pure; the stored day plan is never changed.
 */
export interface Rematch { pool: DiningCandidate[]; budget: "low" | "mid" | "high"; dietary: string[]; people: number; tier: "low" | "medium" | "high"; now: string; /** Places a signature dish of the trip is eaten at: when a meal is matched again, they come first, so the dish is not lost with the table. */ signature?: { dish: string; placeId: string | null }[] }

/**
 * The tables for a day plan as it stands now: the chosen ones the day still reaches, plus, for any lunch or dinner
 * left without one, the best match from the pool the Food Scout gathered (open then, within reach, in budget, right
 * for the diet, not a repeat). Chosen in code, so a day that changed never waits on a model for somewhere to eat. Pure.
 */
export function tablesFor(given: DayPlan[], picks: DiningPick[], re?: Rematch): DiningPick[] {
  const days = anchorRides(given);
  const kept = reachablePicks(days, picks);
  if (!re || re.pool.length === 0) return kept;
  const settled = named(days, kept).map((d) => ({ ...d, items: settleDay(d.items) }));
  const slots: MealSlot[] = mealSlotsOf(settled);
  if (slots.length === 0) return kept;
  const held = new Set(kept.map((p) => p.placeId ?? ""));
  const prefer = Object.fromEntries((re.signature ?? []).filter((d) => d.placeId && !held.has(d.placeId)).map((d) => [d.placeId as string, 30] as const));
  const dishAt = new Map((re.signature ?? []).filter((d) => d.placeId).map((d) => [d.placeId as string, d.dish] as const));
  const found = matchAllMeals(slots, re.pool, { budget: re.budget, dietary: re.dietary, prefer, taken: kept.map((p) => p.placeId ?? "").filter(Boolean), minutes: (km) => (km < 1.2 ? Math.max(3, Math.round((km / 5) * 60)) : Math.round((km / (km <= 8 ? 22 : 35)) * 60 + 10)) });
  const extra: DiningPick[] = found.map((m) => {
    const each = headCost(m.table.priceLevel, re.tier, re.budget);
    const level = (m.table.priceLevel ?? 2) <= 1 ? "$" as const : (m.table.priceLevel ?? 2) === 2 ? "$$" as const : "$$$" as const;
    const kind = cuisineOf(m.table);
    return {
      id: `dining-d${m.slot.dayIndex + 1}-${m.slot.meal}-${m.table.placeId.slice(-8)}`, dayIndex: m.slot.dayIndex, meal: m.slot.meal, name: m.table.name, placeId: m.table.placeId, lat: m.table.lat, lng: m.table.lng, dish: dishAt.get(m.table.placeId) ?? null,
      why: `${kind !== "other" ? `${kind[0]?.toUpperCase()}${kind.slice(1)} · ` : ""}${m.table.rating ? `rated ${m.table.rating}${m.table.reviewCount ? ` by ${m.table.reviewCount.toLocaleString("en-US")}` : ""}, ` : ""}${m.minutesFrom <= 12 ? `${Math.max(3, m.minutesFrom)} min from where you are` : "on your way"}. ≈ $${each} each.`,
      priceLevel: level, estCost: each * Math.max(1, re.people), needsBooking: m.special, rating: m.table.rating, photos: m.table.photo ? [m.table.photo] : [],
      sources: m.table.mapsUrl ? [{ url: m.table.mapsUrl, title: `${m.table.name} on Google Maps`, retrievedAt: re.now }] : [{ url: "about:trip-engine", title: "Matched from the Food Scout's list", retrievedAt: re.now }],
    };
  });
  return [...kept, ...extra];
}

export function mergeDining(given: DayPlan[], picks: DiningPick[], re?: Rematch): DayPlan[] {
  if (picks.length === 0) return given;
  const days = anchorRides(given);
  // A table chosen for an earlier shape of the day, which today's day cannot reach in the time it leaves, is not kept;
  // a meal left open is matched again from the pool.
  const kept = tablesFor(days, picks, re);
  return named(days, kept).map((d) => ({ ...d, items: labelOpenMeals(rideFirst(settleDay(d.items))) }));
}

export const RIDE_BACK = /^Ride back to /;
export const ON_THE_WAY = /-on-the-way$/;

/**
 * Where a "Ride back to <stay>" ends is the stay. Plans made before the ride carried that position get it here (from
 * the day's own transfer to the stay, else any day's in the same base), so a meal after the ride is matched, reached
 * and checked from the stay and never from the far stop the ride left. Pure.
 */
/** Where the stay of a day is: the day's own transfer to it (or check-out from it), else any day's in the same base. */
function homeOfDay(days: DayPlan[], d: DayPlan): { lat: number; lng: number } | null {
  const isHome = (i: DayPlan["items"][number]): boolean => i.type === "transfer" && i.lat != null && i.lng != null && /^(Transfer to|Check out|Park and check in)/.test(i.title);
  const other = d.items.find(isHome) ?? days.filter((x) => x.baseId === d.baseId).flatMap((x) => x.items).find(isHome);
  return other && other.lat != null && other.lng != null ? { lat: other.lat, lng: other.lng } : null;
}

export function anchorRides(days: DayPlan[]): DayPlan[] {
  const homeOf = (d: DayPlan): { lat: number; lng: number } | null => homeOfDay(days, d);
  if (!days.some((d) => d.items.some((i) => RIDE_BACK.test(i.title) && (i.lat == null || i.lng == null)))) return days;
  return days.map((d) => {
    if (!d.items.some((i) => RIDE_BACK.test(i.title) && (i.lat == null || i.lng == null))) return d;
    const home = homeOf(d);
    return home ? { ...d, items: d.items.map((i) => (RIDE_BACK.test(i.title) && (i.lat == null || i.lng == null) ? { ...i, lat: home.lat, lng: home.lng } : i)) } : d;
  });
}

/**
 * Where the traveler is when each item starts: the last place of the day before it (a stop, a table, the stay after
 * a transfer or a ride back). Used to check that every meal can be reached from where the traveler really is. Pure.
 */
export function unreachableMeals(given: DayPlan[]): { dayIndex: number; title: string; from: string; needs: number; gap: number }[] {
  const out: { dayIndex: number; title: string; from: string; needs: number; gap: number }[] = [];
  for (const d of anchorRides(given)) {
    let at: { lat: number; lng: number; end: number; title: string } | null = null;
    for (const it of d.items) {
      if (ON_THE_WAY.test(it.id)) continue;
      if (it.lat == null || it.lng == null) { if (it.type === "transfer") at = null; continue; }
      if (it.type === "meal" && at) {
        const needs = defaultTravelMinutes(at, { lat: it.lat, lng: it.lng });
        const gap = toMin(it.start) - at.end;
        if (needs > gap + 10 && kmBetween(at, { lat: it.lat, lng: it.lng }) > 1.5) out.push({ dayIndex: d.index, title: it.title, from: at.title, needs, gap });
      }
      if (it.type !== "arrival") at = { lat: it.lat, lng: it.lng, end: toMin(it.end), title: it.title };
    }
  }
  return out;
}

const kmBetween = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => {
  const rad = (x: number): number => (x * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
};

/**
 * The picks that still belong to their day: a table is dropped when the stop before it or after it is now so far
 * that even with the meal pushed to its latest hour the traveler could not get there and on (a lunch at the safari
 * park's restaurant on a day that no longer goes to the safari park). Pure.
 */
export function reachablePicks(given: DayPlan[], picks: DiningPick[]): DiningPick[] {
  const days = anchorRides(given);
  const gone = new Set<string>();
  const homes = new Map(days.map((d) => [d.index, homeOfDay(days, d)] as const));
  for (const d of named(days, picks)) {
    const settled = settleDay(d.items);
    // (A "Ride back to the stay" is a place the traveler is at: what follows it is reached from the stay.)
    const located = settled.filter((i) => i.lat != null && i.lng != null && (i.type !== "transfer" || RIDE_BACK.test(i.title)));
    located.forEach((it, k) => {
      if (it.type !== "meal") return;
      const prev = located[k - 1];
      const next = located[k + 1];
      const short = (a: typeof it, b: typeof it): boolean => toMin(b.start) - toMin(a.end) + 5 < defaultTravelMinutes({ lat: a.lat as number, lng: a.lng as number }, { lat: b.lat as number, lng: b.lng as number });
      // A table out by the next far stop is fine (the ride moves in front of it); one that is far from everything is not.
      const byNext = next && kmBetween({ lat: it.lat as number, lng: it.lng as number }, { lat: next.lat as number, lng: next.lng as number }) <= 1.5;
      const byPrev = prev && kmBetween({ lat: it.lat as number, lng: it.lng as number }, { lat: prev.lat as number, lng: prev.lng as number }) <= 1.5;
      // And a table that is a long way off the line between what comes before and after is not on the day's route,
      // even where the clock would just allow it.
      const here = { lat: it.lat as number, lng: it.lng as number };
      // (The last meal of a day is followed by the way back to the stay, and the first is reached from it: a table far
      // from both the stop beside it and the stay is a trip of its own that the plan does not show.)
      const home = homes.get(d.index) ?? null;
      const a = prev && prev.type !== "arrival" ? { lat: prev.lat as number, lng: prev.lng as number } : home;
      const b = next && next.type !== "departure" ? { lat: next.lat as number, lng: next.lng as number } : home;
      const detour = a && b ? kmBetween(a, here) + kmBetween(here, b) - kmBetween(a, b) : 0;
      // Between two stops a table adds six kilometres at most; going out to dinner from the stay and back may be a
      // ride across town (eight kilometres each way), never a trip to another place.
      const viaHome = !(prev && prev.type !== "arrival") || !(next && next.type !== "departure");
      const limit = viaHome ? MAX_OUTING_KM * 2 : MAX_DETOUR_KM;
      if (detour > limit || (prev && prev.type !== "arrival" && !byNext && short(prev, it)) || (next && next.type !== "departure" && !byPrev && short(it, next))) {
        const pick = picks.find((x) => x.dayIndex === d.index && x.placeId === it.placeId) ?? picks.find((x) => x.dayIndex === d.index && it.title.endsWith(x.name));
        if (pick) gone.add(pick.id);
      }
    });
  }
  return gone.size ? picks.filter((p) => !gone.has(p.id)) : picks;
}

/**
 * A meal eaten out by the day's far stop comes after the ride there, not before it: "Lunch at the beach cafe" then
 * "Ride to the beach" becomes the ride, then lunch, then the beach. The ride keeps its minutes and its price. Pure.
 */
export function rideFirst(items: DayPlan["items"]): DayPlan["items"] {
  const out = items.map((x) => ({ ...x }));
  for (let k = 0; k + 2 < out.length; k++) {
    const meal = out[k] as DayPlan["items"][number];
    const ride = out[k + 1] as DayPlan["items"][number];
    const stop = out[k + 2] as DayPlan["items"][number];
    if (meal.type !== "meal" || meal.lat == null || meal.lng == null || ride.type !== "transfer" || !/^Ride to /.test(ride.title) || stop.lat == null || stop.lng == null) continue;
    if (kmBetween({ lat: meal.lat, lng: meal.lng }, { lat: stop.lat, lng: stop.lng }) > 1.5) continue;
    const length = toMin(ride.end) - toMin(ride.start);
    const mealLength = toMin(meal.end) - toMin(meal.start);
    const earliest = k > 0 ? toMin((out[k - 1] as DayPlan["items"][number]).end) : 7 * 60;
    // The ride goes where the meal was (or as early as the day allows); the meal follows it; the stop keeps its hour
    // unless the meal now runs into it, in which case it starts when the meal ends.
    const rideStart = Math.max(earliest, toMin(meal.start) - length);
    const mealStart = rideStart + length;
    const stopLength = toMin(stop.end) - toMin(stop.start);
    const stopStart = Math.max(toMin(stop.start), mealStart + mealLength + 5);
    out[k] = { ...ride, start: fmt(rideStart), end: fmt(mealStart) };
    out[k + 1] = { ...meal, start: fmt(mealStart), end: fmt(mealStart + mealLength), travelMinFromPrev: 0 };
    out[k + 2] = { ...stop, start: fmt(stopStart), end: fmt(stopStart + stopLength), travelMinFromPrev: defaultTravelMinutes({ lat: meal.lat, lng: meal.lng }, { lat: stop.lat, lng: stop.lng }) };
    k += 2;
  }
  return out;
}

/** The words a meal carries when no table could be found for it: never a bare "Dinner" in a finished plan. */
export const OPEN_MEAL = "your pick";

/**
 * Once tables have been chosen, a lunch or dinner that still has none says so in its own name ("Dinner near the
 * riverfront: your pick") with a note, so it is a known gap and not a silent one. Breakfasts and airport meals are
 * left as they are. Pure.
 */
export function labelOpenMeals(items: DayPlan["items"]): DayPlan["items"] {
  return items.map((it, k) => {
    if (it.type !== "meal" || it.placeId || it.title.includes("·") || !/^(lunch|dinner)$/i.test(it.title.trim())) return it;
    const before = items.slice(0, k).reverse().find((x) => x.type === "activity" || x.type === "anchor" || (x.type === "transfer" && x.lat != null));
    const where = before ? (before.type === "transfer" ? "your stay" : before.title) : "your stay";
    return { ...it, title: `${it.title.trim()} near ${where}: ${OPEN_MEAL}`, note: "No table was found for this meal within reach: choose one on the day, or ask for dining to be looked at again." };
  });
}

const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fmt = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** The latest a meal may be pushed to start so that the traveler can actually get to it. */
const MAX_STOP_SHIFT = 30;
/** A table may add this much to the way between the stops around it, no more. */
const MAX_DETOUR_KM = 6;
/** How far from the stay (and the stop beside it) the first or last table of a day may be. */
const MAX_OUTING_KM = 8;
export const LATEST_MEAL_START: Record<string, number> = { breakfast: 10 * 60, lunch: 15 * 60 + 30, dinner: 21 * 60 + 30 };

/**
 * Once the day's stops and tables are known: every item that follows another place carries the minutes it takes to
 * get there (walk under 1.2 km, otherwise a ride), and a meal the traveler could not reach in the gap the plan left
 * starts later, as late as 21:30 for dinner, provided what follows it can still be reached. A ride that is a line of
 * its own already is the travel, so the item after it follows directly. Pure.
 */
export function settleDay(items: DayPlan["items"]): DayPlan["items"] {
  const out = items.map((x) => ({ ...x }));
  let from: { lat: number; lng: number; end: number } | null = null;
  for (let k = 0; k < out.length; k++) {
    const it = out[k] as DayPlan["items"][number];
    if (it.lat == null || it.lng == null) {
      // A ride line carries its own minutes: whatever comes after it starts from where the ride ends.
      if (it.type === "transfer") from = null;
      continue;
    }
    const here = { lat: it.lat, lng: it.lng };
    if (from && it.type !== "arrival" && it.type !== "transfer") {
      const travel = defaultTravelMinutes(from, here);
      it.travelMinFromPrev = travel;
      const start = toMin(it.start);
      if (it.type === "meal" && start < from.end + travel) {
        const length = toMin(it.end) - start;
        const meal = mealOf(it.title) ?? "lunch";
        const later = Math.ceil((from.end + travel) / 5) * 5;
        const next = out.slice(k + 1).find((x) => x.type !== "free");
        const room = next ? toMin(next.start) - (next.lat != null && next.lng != null ? defaultTravelMinutes(here, { lat: next.lat, lng: next.lng }) : 0) : 24 * 60 - 1;
        if (later <= (LATEST_MEAL_START[meal] ?? 24 * 60) && later + length <= room) {
          it.start = fmt(later);
          it.end = fmt(later + length);
        }
      } else if (it.type === "activity" && start < from.end + travel && from.end + travel - start <= MAX_STOP_SHIFT) {
        // A stop that follows a table further away than the solver assumed slips by the missing minutes (half an hour
        // at most, so it stays inside any opening hours it was placed by), when what follows still fits.
        const length = toMin(it.end) - start;
        const later = Math.ceil((from.end + travel) / 5) * 5;
        const next = out.slice(k + 1).find((x) => x.type !== "free");
        if (later + length <= (next ? toMin(next.start) : 23 * 60)) {
          it.start = fmt(later);
          it.end = fmt(later + length);
        }
      }
    }
    from = { ...here, end: toMin(it.end) };
  }
  return out;
}

function named(days: DayPlan[], picks: DiningPick[]): DayPlan[] {
  return days.map((d) => {
    const mine = picks.filter((p) => p.dayIndex === d.index);
    if (mine.length === 0) return d;
    const taken = new Set<string>();
    let table: { lat: number; lng: number } | null = null;
    return {
      ...d,
      items: d.items.map((it) => {
        // The stop after a named meal is reached from the table, not from wherever the morning ended.
        if (it.type !== "meal" && table && it.lat != null && it.lng != null && it.travelMinFromPrev != null) {
          const from = table;
          table = null;
          return { ...it, travelMinFromPrev: Math.min(it.travelMinFromPrev, defaultTravelMinutes(from, { lat: it.lat, lng: it.lng })) };
        }
        if (it.type !== "meal") table = null;
        if (it.type !== "meal") return it;
        const meal = mealOf(it.title);
        const pick = mine.find((p) => p.meal === meal && !taken.has(p.id));
        if (!pick) return it;
        taken.add(pick.id);
        table = pick.lat != null && pick.lng != null ? { lat: pick.lat, lng: pick.lng } : null;
        const label = it.title.split("·")[0]?.trim() || it.title;
        return {
          ...it, title: `${label} · ${pick.name}`, placeId: pick.placeId, lat: pick.lat, lng: pick.lng, cost: null,
          note: [pick.dish ? `Order: ${pick.dish}.` : null, pick.needsBooking ? "Book ahead." : null].filter((x) => x !== null).join(" ") || it.note,
        };
      }),
    };
  });
}
