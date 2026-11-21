import type { DayPlan, DiningPick } from "@trip/protocol";
import { defaultTravelMinutes } from "./geo";

const mealOf = (title: string): DiningPick["meal"] | null => (/^dinner\b/i.test(title) ? "dinner" : /^lunch\b/i.test(title) ? "lunch" : /^breakfast\b/i.test(title) ? "breakfast" : null);

/**
 * Names each generic meal on the day plan after the place chosen for it ("Dinner" -> "Dinner · Morning Glory"), so
 * the day reads as one plan instead of a schedule plus a separate restaurant list. The meal keeps no cost of its
 * own: dining is counted once, on the dining line. Pure; the stored day plan is never changed.
 */
export function mergeDining(days: DayPlan[], picks: DiningPick[]): DayPlan[] {
  if (picks.length === 0) return days;
  return named(days, picks).map((d) => ({ ...d, items: settleDay(d.items) }));
}

const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fmt = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** The latest a meal may be pushed to start so that the traveler can actually get to it. */
const MAX_STOP_SHIFT = 30;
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
