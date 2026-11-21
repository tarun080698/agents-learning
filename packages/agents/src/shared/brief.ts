import { tripCostEstimate, type TripWhere } from "@trip/knowledge";

type Level = "low" | "mid" | "high";

/**
 * Default trip cap when the traveler names none: a fare allowance for the distance plus a nightly spend for the
 * destination's cost level (the model lives in the knowledge package, shared with the budget question's chips).
 */
export function defaultCap(nights: number, adults: number, level: Level, where: TripWhere = {}): number {
  return tripCostEstimate(nights, adults, level, where);
}
