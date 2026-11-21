import type { Trait } from "@trip/protocol";

/** Same shape as `DuelSpec` in the engine contracts (kept structural so this package does not depend on the engine). */
export interface DuelSpec {
  trait: Trait;
  a: { label: string; image: string | null; delta: number };
  b: { label: string; image: string | null; delta: number };
}

const duel = (trait: Trait, a: string, aDelta: number, b: string, bDelta: number): DuelSpec => ({
  trait,
  a: { label: a, image: null, delta: aDelta },
  b: { label: b, image: null, delta: bDelta },
});

/**
 * Generic this-or-that questions usable for any destination. Every trait in TRAITS is covered at least once.
 * `delta` is applied to the trait mean when that side is picked (positive = towards the trait's high end).
 */
export const DUEL_BANK: DuelSpec[] = [
  duel("pace", "One place, properly", -0.3, "See as much as possible", 0.3),
  duel("budget", "Spend less, travel longer", -0.3, "Splurge on the best bits", 0.3),
  duel("comfort", "Simple room, great location", -0.25, "Plush hotel with a pool", 0.3),
  duel("food_adventure", "Street-food crawl", 0.3, "Chef's tasting menu", -0.3),
  duel("culture", "Temples and museums", 0.3, "Cafes and people-watching", -0.25),
  duel("nature", "Big-city energy", -0.3, "Mountains and open air", 0.3),
  duel("beach", "Lantern-lit old town", -0.3, "Beach bungalow", 0.3),
  duel("nightlife", "Rooftop bar until late", 0.3, "Early night, quiet street", -0.3),
  duel("crowds", "The famous sight, crowds and all", 0.3, "A quieter second-best", -0.3),
  duel("early_bird", "Sunrise hikes", 0.3, "Slow mornings", -0.3),
  duel("walkability", "Everything on foot", 0.3, "Happy to taxi around", -0.3),
  duel("novelty", "The classics, done well", -0.3, "Somewhere guidebooks skip", 0.3),
  duel("pace", "Free afternoons", -0.25, "Every hour planned", 0.25),
  duel("comfort", "Homestay with a local family", -0.3, "Full-service resort", 0.3),
];
