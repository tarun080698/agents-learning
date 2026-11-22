import type { DayPlan, DiningPick } from "@trip/protocol";
import { mockNow } from "../shared/mock";
import { resolvePack, sourcesForBase } from "../shared/pack";
import { DEMO, demoSource } from "../shared/demo";
import type { MockFn } from "../shared/types";

interface Spot { key: string; baseId: string; name: string; lat: number; lng: number; dish: string; why: string; meal: DiningPick["meal"]; level: DiningPick["priceLevel"]; cost: number; booking: boolean; rating: number; veg: boolean }

/** Long-standing, widely documented places in central Vietnam (coordinates approximate; no place ids in mock mode). */
const SPOTS: Spot[] = [
  { key: "banh-mi-phuong", baseId: "hoi-an", name: "Banh Mi Phuong", lat: 15.8785, lng: 108.332, dish: "Banh mi thap cam", why: "The town's best-known banh mi, two minutes from the Old Town gate; fast and filling after a long flight.", meal: "lunch", level: "$", cost: 3, booking: false, rating: 4.4, veg: false },
  { key: "morning-glory", baseId: "hoi-an", name: "Morning Glory Original", lat: 15.8768, lng: 108.3268, dish: "Cao lau and white rose dumplings", why: "A reliable first dinner of Hoi An's signature dishes, steps from the lantern boats.", meal: "dinner", level: "$$", cost: 18, booking: true, rating: 4.5, veg: false },
  { key: "com-ga-ba-buoi", baseId: "hoi-an", name: "Com Ga Ba Buoi", lat: 15.878, lng: 108.329, dish: "Com ga Hoi An", why: "Turmeric chicken rice from a family that has made it since the 1950s; sells out by early evening.", meal: "lunch", level: "$", cost: 4, booking: false, rating: 4.3, veg: false },
  { key: "cao-lau-thanh", baseId: "hoi-an", name: "Cao Lau Thanh", lat: 15.881, lng: 108.327, dish: "Cao lau", why: "A one-dish stall locals rate for the noodles Hoi An is known for.", meal: "breakfast", level: "$", cost: 2, booking: false, rating: 4.6, veg: false },
  { key: "baby-mustard", baseId: "hoi-an", name: "Baby Mustard, Tra Que", lat: 15.9015, lng: 108.3395, dish: "Herb-garden set lunch", why: "Open-sided restaurant in the herb gardens, on the way to An Bang; vegetarian dishes done properly.", meal: "lunch", level: "$$", cost: 12, booking: false, rating: 4.7, veg: true },
  { key: "mango-mango", baseId: "hoi-an", name: "Mango Mango", lat: 15.8758, lng: 108.3262, dish: "Modern Vietnamese tasting plates", why: "A river-view table on An Hoi for one dressier dinner; ask for the terrace.", meal: "dinner", level: "$$$", cost: 45, booking: true, rating: 4.4, veg: false },
  { key: "minh-hien", baseId: "hoi-an", name: "Minh Hien Vegetarian", lat: 15.8812, lng: 108.3285, dish: "Vegetarian cao lau", why: "A fully vegetarian kitchen cooking the local classics.", meal: "dinner", level: "$", cost: 7, booking: false, rating: 4.6, veg: true },
  { key: "reaching-out-teahouse", baseId: "hoi-an", name: "Reaching Out Tea House", lat: 15.8772, lng: 108.3272, dish: "Vietnamese tea and coffee tasting", why: "A silent teahouse run by hearing-impaired staff in an old merchant house; the calmest hour in the Old Town.", meal: "snack", level: "$", cost: 5, booking: false, rating: 4.8, veg: true },
  { key: "mi-quang-ba-mua", baseId: "da-nang", name: "Mi Quang Ba Mua", lat: 16.064, lng: 108.219, dish: "Mi Quang with shrimp and pork", why: "The city's reference bowl of turmeric noodles, between the Marble Mountains and the river.", meal: "lunch", level: "$", cost: 3, booking: false, rating: 4.3, veg: false },
  { key: "be-man-seafood", baseId: "da-nang", name: "Be Man Seafood", lat: 16.072, lng: 108.246, dish: "Grilled scallops and steamed clams", why: "Pick-from-the-tank seafood on the beach road, a short ride from the bridges for the evening.", meal: "dinner", level: "$$", cost: 20, booking: false, rating: 4.2, veg: false },
  { key: "banh-xeo-ba-duong", baseId: "da-nang", name: "Banh Xeo Ba Duong", lat: 16.057, lng: 108.216, dish: "Banh xeo and nem lui", why: "Crisp central-style pancakes at the end of an alley; busy and quick.", meal: "dinner", level: "$", cost: 6, booking: false, rating: 4.4, veg: false },
  { key: "han-market-food-court", baseId: "da-nang", name: "Han Market food stalls", lat: 16.0685, lng: 108.2243, dish: "Bun cha ca (fish-cake noodle soup)", why: "Breakfast inside the market you are already visiting, before the airport.", meal: "breakfast", level: "$", cost: 2, booking: false, rating: 4.1, veg: false },
];

/** Demo meal prices per adult, by budget level. */
const DEMO_MEAL_USD: Record<"low" | "mid" | "high", Record<DiningPick["meal"], number>> = {
  low: { breakfast: 8, lunch: 12, dinner: 20, snack: 6 },
  mid: { breakfast: 14, lunch: 22, dinner: 40, snack: 9 },
  high: { breakfast: 28, lunch: 45, dinner: 95, snack: 15 },
};

const MEALS_BY_POSITION: DiningPick["meal"][][] = [["lunch", "dinner"], ["lunch", "dinner"], ["lunch"], ["lunch", "dinner"], ["breakfast"]];

function distance2(a: { lat: number; lng: number }, b: { lat: number | null; lng: number | null }): number {
  if (b.lat === null || b.lng === null) return Number.POSITIVE_INFINITY;
  return (a.lat - b.lat) ** 2 + (a.lng - b.lng) ** 2;
}

function mealsFor(day: DayPlan, i: number, total: number): DiningPick["meal"][] {
  const usual: DiningPick["meal"][] = total === 5 ? MEALS_BY_POSITION[i] ?? ["dinner"] : i === 0 ? ["dinner"] : i === total - 1 ? ["breakfast"] : i % 2 === 1 ? ["lunch", "dinner"] : ["lunch"];
  // Every sit-down lunch and dinner the day plan holds gets a table: a demo plan never leaves a meal as "your pick".
  const onPlan = day.items.filter((it) => it.type === "meal" && !/on the way|at the (airport|station)/i.test(it.title)).map((it) => (/^dinner\b/i.test(it.title) ? "dinner" : /^lunch\b/i.test(it.title) ? "lunch" : null)).filter((m): m is "lunch" | "dinner" => m !== null);
  return [...new Set<DiningPick["meal"]>([...usual, ...onPlan])];
}

export const mock: MockFn<"food_scout"> = (input) => {
  const { brief, route, days } = input;
  const pack = resolvePack(null, brief, route);
  const retrievedAt = mockNow();
  const diet = brief.hard.dietary.join(" ").toLowerCase();
  const vegOnly = /vegan|vegetarian/.test(diet);
  const pool = SPOTS.filter((s) => !vegOnly || s.veg);
  const party = Math.max(1, brief.travelers.adults + brief.travelers.children * 0.6);
  const used = new Set<string>();
  const picks: DiningPick[] = [];
  const plan: DayPlan[] = days.length > 0 ? days : route.bases.map((b, i) => ({ index: i, date: brief.dates.start ?? "1970-01-01", baseId: b.id, title: b.name, summary: "", items: [] }));

  plan.forEach((day, i) => {
    const anchor = day.items.find((it) => it.lat !== null && it.lng !== null && (it.type === "activity" || it.type === "anchor")) ?? null;
    const base = route.bases.find((b) => b.id === day.baseId) ?? route.bases[0]!;
    const here = anchor && anchor.lat !== null && anchor.lng !== null ? { lat: anchor.lat, lng: anchor.lng } : { lat: base.lat, lng: base.lng };
    for (const meal of mealsFor(day, i, plan.length)) {
      const candidates = pool
        .filter((s) => s.baseId === day.baseId && !used.has(s.key))
        .sort((a, b) => Number(b.meal === meal) - Number(a.meal === meal) || distance2(here, a) - distance2(here, b));
      // When the base's demo spots are used up, one of them is visited again (on another day) rather than leaving a
      // meal with no table: no finished plan has a bare "Dinner".
      const again = candidates[0] ? null : pool.filter((s) => s.baseId === day.baseId && !picks.some((p) => p.dayIndex === day.index && p.name === s.name)).sort((a, b) => Number(b.meal === meal) - Number(a.meal === meal) || distance2(here, a) - distance2(here, b))[0] ?? null;
      const spot = candidates[0] ?? again;
      if (spot) {
        used.add(spot.key);
        picks.push({
          id: again ? `dining-${spot.key}-d${day.index + 1}` : `dining-${spot.key}`, dayIndex: day.index, meal, name: spot.name, placeId: null, lat: spot.lat, lng: spot.lng, dish: spot.dish, why: spot.why,
          priceLevel: spot.level, estCost: Math.round(spot.cost * Math.max(1, brief.travelers.adults + brief.travelers.children * 0.6)), needsBooking: spot.booking, rating: spot.rating, photos: [],
          sources: pack ? sourcesForBase(pack, spot.baseId, 1) : [demoSource(base.name, retrievedAt)],
        });
      } else if (!SPOTS.some((s) => s.baseId === day.baseId)) {
        const dish = pack?.dishes.find((d) => d.where.toLowerCase().includes(base.name.toLowerCase().split(" ")[0]!)) ?? null;
        // The placeholder table is where that meal is eaten: by the place the traveler is at just before it (the stay
        // after a ride back, the stop before lunch), never across town by the day's first stop.
        const at = day.items.findIndex((it) => it.type === "meal" && it.title.toLowerCase().startsWith(meal));
        const prior = (at >= 0 ? day.items.slice(0, at).reverse() : []).find((it) => it.lat !== null && it.lng !== null && it.type !== "arrival") ?? null;
        const spotAt = prior && prior.lat !== null && prior.lng !== null ? { lat: prior.lat + 0.0006, lng: prior.lng + 0.0006 } : here;
        const near = ((prior && (prior.type === "activity" || prior.type === "anchor") ? prior.title : null) ?? anchor?.title ?? base.name).replace(/^Demo:\s*/i, "");
        picks.push({
          id: `dining-day-${day.index + 1}-${meal}`, dayIndex: day.index, meal, name: `Demo ${meal} spot near ${near}`, placeId: null, lat: spotAt.lat, lng: spotAt.lng,
          dish: dish?.name ?? null, why: `${DEMO}: a placeholder for ${meal} close to that day's route. No venue was looked up.${dish ? ` ${dish.note}` : ""}`,
          priceLevel: brief.budget.level === "high" ? "$$$" : brief.budget.level === "low" ? "$" : "$$", estCost: Math.round(DEMO_MEAL_USD[brief.budget.level][meal] * party), needsBooking: false, rating: null, photos: [],
          sources: pack ? sourcesForBase(pack, day.baseId, 1) : [demoSource(base.name, retrievedAt)],
        });
      }
    }
  });

  if (picks.length === 0) {
    const base = route.bases[0]!;
    picks.push({
      id: "dining-first-night", dayIndex: 0, meal: "dinner", name: `Demo first-night dinner in ${base.name}`, placeId: null, lat: base.lat, lng: base.lng, dish: null,
      why: `${DEMO}: ${vegOnly ? "no vegetarian venue is on file for this base" : "a placeholder"}. No venue was looked up.`,
      priceLevel: "$", estCost: null, needsBooking: false, rating: null, photos: [],
      sources: [demoSource(base.name, retrievedAt)],
    });
  }

  const booking = picks.filter((p) => p.needsBooking).length;
  const summary = `${picks.length} place${picks.length === 1 ? "" : "s"} woven into your days, all on your route. ${booking === 0 ? "None need booking ahead." : `${booking} need${booking === 1 ? "s" : ""} booking ahead.`}${vegOnly ? " All vegetarian-friendly." : ""}`;
  // The pack's own dishes for the bases this trip visits, each with the pick it is eaten at (null when none serves it).
  const baseNames = route.bases.map((b) => b.name.toLowerCase().split(" (")[0]!);
  const signatureDishes = (pack?.dishes ?? []).filter((d) => baseNames.some((n) => d.where.toLowerCase().includes(n))).slice(0, 6).map((d) => {
    const word = d.name.toLowerCase().split(" (")[0]!.split(" and ")[0]!;
    return { dish: d.name, placeId: picks.find((p) => (p.dish ?? "").toLowerCase().includes(word))?.id ?? null, note: d.note };
  });
  return { output: { picks, summary, ...(signatureDishes.length > 0 ? { signatureDishes } : {}) }, notes: ["matching dishes to each day's route", "checking which tables need booking"] };
};
