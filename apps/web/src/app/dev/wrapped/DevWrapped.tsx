"use client";

import type { Wrapped } from "@trip/social";
import { useMemo, useState } from "react";
import { WrappedView, type WrappedState } from "@/components/wrapped";
import { BIG_WRAPPED, EMPTY_WRAPPED, RICH_WRAPPED, ROAD_WRAPPED, SMALL_WRAPPED } from "./fixture";

export type DevWrappedCase = "rich" | "big" | "road" | "empty" | "lonely" | "stars";

/**
 * The fixture years for each case. rich: 2026 full, 2025 small. big: everything overflowing. road: a US road trip.
 * empty: nothing in 2026, 2025 small (the empty state offers 2025). lonely: nothing at all. stars: no trips in 2026,
 * but copies and stars from earlier trips.
 */
function yearsFor(which: DevWrappedCase): Record<number, Wrapped> {
  const small = SMALL_WRAPPED;
  switch (which) {
    case "big": return { 2026: BIG_WRAPPED, [small.year]: small };
    case "road": return { 2026: ROAD_WRAPPED };
    case "empty": return { 2026: EMPTY_WRAPPED, [small.year]: small };
    case "lonely": return { 2026: EMPTY_WRAPPED };
    case "stars": return { 2026: { ...EMPTY_WRAPPED, stars: 7, copies: 2, bookedCopies: 1 }, [small.year]: small };
    default: return { 2026: RICH_WRAPPED, [small.year]: small };
  }
}

export function DevWrapped({ which, startYear, handle, state }: { which: DevWrappedCase; startYear: number | null; handle: string | null; state: "loading" | "error" | null }) {
  const data = useMemo(() => yearsFor(which), [which]);
  const withTrips = Object.values(data).filter((w) => w.trips > 0).map((w) => w.year).sort((a, b) => b - a);
  const [year, setYear] = useState(startYear && data[startYear] ? startYear : 2026);
  const wrapped = data[year] ?? EMPTY_WRAPPED;
  const view: WrappedState = state ? { kind: state } : { kind: "ready", wrapped };
  return <WrappedView state={view} year={year} years={withTrips} handle={handle} onYear={setYear} onRetry={() => {}} closeHref="/dev/wrapped" />;
}
