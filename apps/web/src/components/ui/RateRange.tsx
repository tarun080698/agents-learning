"use client";

import type { RateRange as Range } from "@/lib/cards";
import { cn } from "@/lib/cn";
import { useMoney } from "./Money";

/** "Usually A$180–A$270 a night (≈ $120–$180) · typical for this kind of place…": how firm a nightly estimate is. */
export function RateRangeLine({ range, currency, className }: { range: Range; currency: string; className?: string }) {
  const m = useMoney();
  const low = m.dual(range.low, currency);
  const high = m.dual(range.high, currency);
  return (
    <p className={cn("text-[12px] leading-snug text-ink-3", className)} data-testid="rate-range">
      <span className="whitespace-nowrap font-medium text-ink-2 tnum">Usually {low.primary}–{high.primary} a night</span>
      {low.secondary ? <>{" "}<span className="whitespace-nowrap tnum">({low.secondary}–{high.secondary?.replace("≈ ", "")})</span></> : null}
      {range.basis ? <> · {range.basis}</> : null}
    </p>
  );
}
