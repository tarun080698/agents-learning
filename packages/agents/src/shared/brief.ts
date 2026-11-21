/** Default trip cap when the traveler names none: a long-haul fare allowance plus a nightly spend, rounded to $500. */
export function defaultCap(nights: number, adults: number, level: "low" | "mid" | "high"): number {
  const perNight = level === "low" ? 110 : level === "high" ? 450 : 200;
  const fare = level === "low" ? 900 : level === "high" ? 2400 : 1200;
  return Math.max(500, Math.round(((fare + nights * perNight) * Math.max(adults, 1)) / 500) * 500);
}
