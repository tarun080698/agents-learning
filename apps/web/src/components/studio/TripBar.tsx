"use client";

import type { TripView } from "@trip/protocol";
import { LayoutList } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { clock, dateRange, money, plural } from "@/lib/format";
import { AnimatedNumber } from "../ui/AnimatedNumber";
import { Logo } from "../ui/Logo";
import { ProgressRing } from "../ui/ProgressRing";
import { CrewStrip } from "./Crew";

function statusLine(view: TripView): string {
  const s = view.trip.status;
  if (view.trip.amending) return `Amending v${view.trip.version}`;
  if (s === "draft") return "Draft · autosaved";
  if (s === "planning") return "Planning · autosaved";
  if (s === "ready") return `Ready · v${view.trip.version}`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function travelers(view: TripView): string {
  const t = view.trip.brief.travelers;
  const n = t.adults + t.children;
  return n === 1 ? "Solo" : plural(n, "traveler");
}

/** Elapsed time since the trip started; frozen at the lock moment once the plan is ready. */
function useElapsed(view: TripView): number {
  const start = Date.parse(view.trip.createdAt);
  const reveal = view.feed.find((c) => c.payload.type === "reveal");
  const frozen = view.trip.status === "ready" && reveal?.shownAt ? Date.parse(reveal.shownAt) : null;
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    if (frozen != null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [frozen]);
  if (frozen != null) return Math.max(0, (frozen - start) / 1000);
  if (now == null || Number.isNaN(start)) return 0;
  return Math.max(0, (now - start) / 1000);
}

export function TripBar({ view, onOpenBoard }: { view: TripView; onOpenBoard: () => void }) {
  const elapsed = useElapsed(view);
  const { budget, progress } = view;
  const dates = dateRange(view.trip.brief.dates.start, view.trip.brief.dates.end);
  const ready = view.trip.status === "ready" && !view.trip.amending;
  const over = budget.cap != null && budget.total > budget.cap;
  const pct = budget.cap ? Math.min(1, budget.total / budget.cap) : budget.total > 0 ? 1 : 0;
  const left = progress.estSecondsLeft;
  const long = elapsed > 3 * 3600; // a resumed trip: the stopwatch stops being meaningful

  return (
    <header className="sticky top-0 z-40 flex h-[58px] shrink-0 items-center gap-3 border-b border-line bg-paper/90 px-3 backdrop-blur-md desk:h-[66px] desk:gap-5 desk:px-5" data-testid="trip-bar">
      <Logo compact className="shrink-0" />
      <div className="min-w-0 flex-1 leading-tight">
        <h1 className="truncate font-display text-[21px] leading-[1.1] desk:text-[25px]" data-testid="trip-title">{view.trip.title}</h1>
        <p className="truncate text-[11.5px] text-ink-3 desk:text-[12.5px]">
          {[dates, travelers(view), statusLine(view)].filter(Boolean).join(" · ")}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-2" title={`${progress.decided} of ${progress.required} decisions made`}>
        <ProgressRing value={progress.decided} total={progress.required} size={36}>{progress.decided}/{progress.required}</ProgressRing>
      </div>

      <div className="hidden w-[168px] shrink-0 desk:block" data-testid="budget-meter">
        <div className="flex items-baseline justify-between text-[11.5px]">
          <span className="eyebrow !text-[9.5px]">Budget</span>
          <span className="tnum text-ink-2">
            <AnimatedNumber value={budget.total} format={(n) => money(n, budget.currency)} className={cn("font-semibold", over ? "text-bad" : "text-ink")} />
            {budget.cap != null ? <span className="text-ink-3"> / {money(budget.cap, budget.currency)}</span> : null}
          </span>
        </div>
        <div className="mt-1.5 h-[5px] overflow-hidden rounded-full bg-sunken" role="meter" aria-label="Budget used" aria-valuemin={0} aria-valuemax={budget.cap ?? budget.total} aria-valuenow={budget.total}>
          <div className={cn("h-full origin-left rounded-full transition-transform duration-700 ease-out", over ? "bg-bad" : "bg-ink")} style={{ transform: `scaleX(${pct})` }} />
        </div>
      </div>

      <div className="hidden shrink-0 text-right leading-tight desk:block" data-testid="clock">
        <div className="font-mono text-[15px] font-medium tnum" suppressHydrationWarning>{long ? "—" : clock(elapsed)}</div>
        <div className="text-[11px] text-ink-3" suppressHydrationWarning>
          {ready ? (long ? "Locked" : `Done in ${clock(elapsed)}`) : left != null && left > 0 ? `~${clock(left)} left` : "autosaved"}
        </div>
      </div>

      <CrewStrip crew={view.crew} />

      <button type="button" onClick={onOpenBoard} aria-label="Open the trip board" className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-surface text-ink-2 desk:hidden" data-testid="open-board">
        <LayoutList size={16} />
      </button>
    </header>
  );
}
