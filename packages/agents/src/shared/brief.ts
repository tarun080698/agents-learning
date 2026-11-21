import { costTier, type CostTier } from "@trip/knowledge";

type Level = "low" | "mid" | "high";

/** A believable round-trip economy fare per person for the distance flown, by budget level (USD). */
function fareAllowance(km: number | null, level: Level): number {
  const base = km === null ? 1200 : km < 1_500 ? 260 : km < 4_500 ? 520 : km < 9_000 ? 900 : km < 12_000 ? 1_250 : 1_600;
  return Math.round(base * (level === "low" ? 0.75 : level === "high" ? 2 : 1));
}

/** A room for two per night, and what one traveler spends in a day on food, getting around and things to do. */
const ROOM: Record<CostTier, Record<Level, number>> = {
  low: { low: 25, mid: 60, high: 170 },
  medium: { low: 70, mid: 130, high: 300 },
  high: { low: 110, mid: 220, high: 450 },
};
const DAILY: Record<CostTier, Record<Level, number>> = {
  low: { low: 25, mid: 45, high: 100 },
  medium: { low: 45, mid: 80, high: 170 },
  high: { low: 70, mid: 140, high: 280 },
};

/**
 * Default trip cap when the traveler names none: a fare allowance for the distance plus a nightly spend for the
 * destination's cost level, per traveler (children at 60%), rounded to $100 under $2,000 and to $500 above.
 * Without the distance or the country it falls back to the old long-haul, mid-cost assumption.
 */
export function defaultCap(nights: number, adults: number, level: Level, where: { km?: number | null; country?: string | null; children?: number } = {}): number {
  const people = Math.max(adults, 1) + Math.max(0, where.children ?? 0) * 0.6;
  let raw: number;
  if (where.country) {
    const tier = costTier(where.country);
    const kids = Math.max(0, where.children ?? 0);
    // One room per two adults; children share it, at a family-room premium.
    const rooms = Math.max(1, Math.ceil(Math.max(adults, 1) / 2)) * (kids > 0 ? 1.4 : 1);
    raw = fareAllowance(where.km ?? null, level) * people + nights * (ROOM[tier][level] * rooms + DAILY[tier][level] * people);
  } else {
    const perNight = level === "low" ? 110 : level === "high" ? 450 : 200;
    raw = (fareAllowance(null, level) + nights * perNight) * people;
  }
  const step = raw < 2_000 ? 100 : 500;
  return Math.max(300, Math.round(raw / step) * step);
}
