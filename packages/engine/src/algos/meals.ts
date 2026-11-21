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
