"use client";

import type { KooleeTrip } from "@trip/protocol";
import { ArrowUpRight, Check, Luggage, Minus, RefreshCw } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pill } from "@/components/ui/Bits";
import { cn } from "@/lib/cn";
import { fetchKooleeTrip } from "@/lib/social/commerceTrip";
import { useVisiblePoll } from "./hooks";
import { kooleeProgress, kooleeTime, type KooleeProgress, type KooleeStep } from "./logic";

/** How often to look again while a pickup is under way, and after a failed look. */
const POLL_MS = 30_000;
const POLL_SLOW_MS = 90_000;

export interface KooleeTripState {
  data: KooleeTrip | null;
  /** First load in flight. */
  loading: boolean;
  /** The last look failed (the previous answer, if any, is still in `data`). */
  failed: boolean;
  refreshing: boolean;
  progress: KooleeProgress | null;
  refresh: () => void;
}

/**
 * The trip's Koolee offer, status and timeline. While a pickup is under way it looks again every 30 seconds, only in a
 * visible tab, and stops when the bags are dropped or the pickup is cancelled. Before Koolee reports anything it only
 * looks when the tab comes back to the front (the traveler may have just booked on Koolee's page).
 */
export function useKooleeTrip(tripId: string, enabled: boolean): KooleeTripState {
  const [data, setData] = useState<KooleeTrip | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async (manual = false) => {
    if (!enabled) return;
    const n = ++seq.current;
    if (manual) setRefreshing(true);
    const r = await fetchKooleeTrip(tripId);
    if (n !== seq.current) return;
    setRefreshing(false);
    setLoading(false);
    if (r.ok) { setData(r.data); setFailed(false); } else setFailed(true);
  }, [tripId, enabled]);

  useEffect(() => { void load(); }, [load]);

  const progress = useMemo(() => (data ? kooleeProgress(data.timeline, data.airport) : null), [data]);
  const live = progress?.live ?? false;
  useVisiblePoll(load, enabled && live, failed ? POLL_SLOW_MS : POLL_MS);
  useVisiblePoll(load, enabled && !live, POLL_MS, false);
  const refresh = useCallback(() => { void load(true); }, [load]);
  return { data, loading, failed, refreshing, progress, refresh };
}

function Dot({ state }: { state: KooleeStep["state"] }) {
  if (state === "done") return <span className="relative z-10 grid size-6 shrink-0 place-items-center rounded-full bg-ok text-white"><Check size={13} strokeWidth={3} aria-hidden /></span>;
  if (state === "current") return <span className="pulse-ring relative z-10 size-6 shrink-0 rounded-full border-[2.5px] border-accent bg-surface" aria-hidden />;
  if (state === "stopped") return <span className="relative z-10 grid size-6 shrink-0 place-items-center rounded-full bg-sunken text-ink-3"><Minus size={13} strokeWidth={3} aria-hidden /></span>;
  return <span className="relative z-10 size-6 shrink-0 rounded-full border border-line-strong bg-paper" aria-hidden />;
}

const STATE_WORD: Record<KooleeStep["state"], string> = { done: "done", current: "next", upcoming: "not yet", stopped: "stopped" };

/**
 * Door to gate, live: booked, picked up, at the airport, dropped at the airline counter, each with the time Koolee
 * reported it. A cancelled or refunded pickup stops the line and says so. Renders nothing until Koolee has reported an
 * event (the offer card is what shows before that).
 */
export function KooleeStatus({ state, bookHref, className }: { state: KooleeTripState; bookHref?: string | null; className?: string }) {
  const reduce = useReducedMotion();
  const { data, progress, failed, refreshing, refresh, loading } = state;

  if (loading && !data) return <div className={cn("skeleton h-56 rounded-[24px]", className)} role="status" aria-label="Loading bag pickup status" />;
  if (!data || !progress) {
    return failed ? (
      <div className={cn("flex items-center justify-between gap-3 rounded-[24px] border border-dashed border-line-strong px-4 py-3.5 text-[14px] text-ink-2", className)} role="alert" data-testid="koolee-status-error">
        <span>The bag pickup status did not load.</span>
        <button type="button" onClick={refresh} className="inline-flex h-11 items-center rounded-full border border-line-strong px-4 text-[13.5px] font-semibold hover:bg-sunken desk:h-10">Try again</button>
      </div>
    ) : null;
  }
  if (progress.phase === "none") return null;

  const stopped = progress.phase === "cancelled" || progress.phase === "refunded";
  const done = progress.phase === "done";
  const when = kooleeTime(progress.updatedAt);

  return (
    <section
      className={cn("relative overflow-hidden rounded-[24px] border border-line bg-surface shadow-card", className)}
      aria-labelledby="koolee-status-h" data-testid="koolee-status" data-phase={progress.phase}
    >
      <div className="flex items-start gap-3 p-4 desk:p-5">
        <span className={cn("grid size-11 shrink-0 place-items-center rounded-full", stopped ? "bg-bad-soft text-bad" : done ? "bg-ok-soft text-ok" : "bg-accent-soft text-accent-deep")}><Luggage size={20} aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="eyebrow">Door to gate · Koolee</p>
            {progress.simulated ? <Pill tone="warn" className="!px-2 !py-0.5 !text-[10.5px] uppercase tracking-wider" >Simulated</Pill> : null}
          </div>
          <AnimatePresence mode="wait" initial={false}>
            <motion.h2
              key={progress.headline} id="koolee-status-h" className="font-display text-[26px] leading-tight"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              {progress.headline}
            </motion.h2>
          </AnimatePresence>
          {/* The one place a change is announced: the latest line from Koolee. */}
          <p className="mt-0.5 text-[13.5px] leading-snug text-ink-2" aria-live="polite" data-testid="koolee-status-text">{progress.detail}</p>
        </div>
        <button
          type="button" onClick={refresh} disabled={refreshing} aria-label="Refresh bag pickup status"
          className="tap grid size-11 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-60 desk:size-10"
        >
          <RefreshCw size={16} className={cn(refreshing && !reduce && "animate-spin")} aria-hidden />
        </button>
      </div>

      <ol className="border-t border-dashed border-line px-4 py-4 desk:px-5" aria-label="Bag pickup steps" data-testid="koolee-steps">
        {progress.steps.map((s, i) => {
          const last = i === progress.steps.length - 1;
          const next = progress.steps[i + 1];
          const at = kooleeTime(s.at);
          return (
            <li key={s.key} className={cn("relative flex gap-3", !last && "pb-4")} data-step={s.key} data-state={s.state}>
              {!last ? <span className={cn("absolute left-[11.5px] top-6 -bottom-0 w-px", next?.state === "done" ? "bg-ok" : "bg-line-strong")} aria-hidden /> : null}
              <Dot state={s.state} />
              <div className="min-w-0 flex-1 pt-px">
                <p className={cn("text-[14.5px] font-semibold leading-snug", (s.state === "upcoming" || s.state === "stopped") && "text-ink-3")}>
                  {s.label}<span className="sr-only"> ({STATE_WORD[s.state]})</span>
                </p>
                {s.state === "done" ? (at ? <p className="font-mono text-[12px] leading-snug text-ink-3 tnum">{at}</p> : null)
                  : s.state === "current" ? <p className="text-[12.5px] leading-snug text-ink-2">{s.hint}</p> : null}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line bg-paper/50 px-4 py-3 text-[12.5px] text-ink-3 desk:px-5">
        {progress.bookingRef ? <span>Booking <span className="ml-1 font-mono font-medium text-ink-2">{progress.bookingRef}</span></span> : null}
        {when ? <span>Updated <span className="ml-1 font-mono tnum">{when}</span></span> : null}
        {failed ? <span className="text-warn" role="status">Could not refresh. Showing the last update.</span> : null}
        {stopped && bookHref ? (
          <a href={bookHref} target="_blank" rel="sponsored noopener" className="ml-auto inline-flex h-11 items-center gap-1.5 rounded-full bg-ink px-4 text-[13.5px] font-semibold text-paper desk:h-10">
            Book again on Koolee<ArrowUpRight size={14} aria-hidden /><span className="sr-only">(opens Koolee in a new tab)</span>
          </a>
        ) : null}
      </div>
    </section>
  );
}
