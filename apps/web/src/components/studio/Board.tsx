"use client";

import type { Slot, SlotStatus, TripView } from "@trip/protocol";
import { BedDouble, CalendarRange, Check, ClipboardCheck, FileText, Lock, Minus, Plane, RefreshCcw, Route, ShieldCheck, TriangleAlert, UtensilsCrossed, type LucideIcon } from "lucide-react";
import { TRAITS, type Trait } from "@trip/protocol";
import { cn } from "@/lib/cn";
import { SLOT_STATUS_LABEL, optionSummary } from "@/lib/cards";
import { journeyMode, journeyOption } from "@/lib/travel";
import { MODE_ICON } from "../ui/Travel";

const KIND_ICON: Record<Slot["kind"], LucideIcon> = {
  brief: FileText, route: Route, flights: Plane, stay: BedDouble, days: CalendarRange, dining: UtensilsCrossed, logistics: ClipboardCheck, review: ShieldCheck,
};

const STATUS_STYLE: Record<SlotStatus, { dot: string; text: string; chip: string }> = {
  empty: { dot: "bg-line-strong", text: "text-ink-3", chip: "border-line" },
  researching: { dot: "bg-info", text: "text-info", chip: "border-line" },
  options_ready: { dot: "bg-accent", text: "text-accent-deep", chip: "border-accent/60 bg-accent-soft/50" },
  decided: { dot: "bg-ok", text: "text-ok", chip: "border-line" },
  locked: { dot: "bg-ok", text: "text-ok", chip: "border-line" },
  stale: { dot: "bg-warn", text: "text-warn", chip: "border-warn/50" },
  failed: { dot: "bg-bad", text: "text-bad", chip: "border-bad/50" },
  waived: { dot: "bg-line-strong", text: "text-ink-3", chip: "border-line border-dashed" },
};

function StatusGlyph({ status }: { status: SlotStatus }) {
  if (status === "decided") return <Check size={11} strokeWidth={3} aria-hidden />;
  if (status === "locked") return <Lock size={10} strokeWidth={2.6} aria-hidden />;
  if (status === "stale") return <RefreshCcw size={10} strokeWidth={2.6} aria-hidden />;
  if (status === "failed") return <TriangleAlert size={10} strokeWidth={2.6} aria-hidden />;
  if (status === "waived") return <Minus size={10} strokeWidth={3} aria-hidden />;
  return <span className={cn("size-1.5 rounded-full", STATUS_STYLE[status].dot, status === "researching" && "animate-pulse")} aria-hidden />;
}

const TRAIT_LABEL: Record<Trait, [string, string]> = {
  pace: ["Slow days", "Packed days"], budget: ["Frugal", "Splurge"], comfort: ["Simple", "Plush"], food_adventure: ["Safe eats", "Street food"],
  culture: ["Light culture", "Deep culture"], nature: ["City", "Nature"], beach: ["No beach", "Beach first"], nightlife: ["Quiet nights", "Lively nights"],
  crowds: ["Avoids crowds", "Fine with crowds"], early_bird: ["Slow mornings", "Sunrise starts"], walkability: ["Any location", "Walkable"], novelty: ["Classics", "Offbeat"],
};

/** The three things we are most sure about, so each duel visibly lands somewhere. */
export function TasteBars({ view }: { view: TripView }) {
  const known = TRAITS.map((t) => ({ t, v: view.taste.traits[t] })).filter((x): x is { t: Trait; v: { mean: number; uncertainty: number } } => Boolean(x.v) && (x.v?.uncertainty ?? 1) < 0.6 && Math.abs((x.v?.mean ?? 0.5) - 0.5) > 0.12)
    .sort((a, b) => a.v.uncertainty - b.v.uncertainty).slice(0, 3);
  if (known.length === 0) return null;
  return (
    <div className="mt-3 border-t border-line pt-3" data-testid="taste">
      <div className="eyebrow mb-2">Your taste so far</div>
      <ul className="grid gap-x-4 gap-y-1.5 desk:grid-cols-3">
        {known.map(({ t, v }) => {
          const high = v.mean >= 0.5;
          const strength = Math.abs(v.mean - 0.5) * 2;
          return (
            <li key={t} className="min-w-0">
              <div className="truncate text-[12px] font-medium text-ink-2">{TRAIT_LABEL[t][high ? 1 : 0]}</div>
              <div className="mt-1 h-1 overflow-hidden rounded-full bg-sunken" aria-hidden><div className="h-full origin-left rounded-full bg-accent transition-transform duration-700 ease-out" style={{ transform: `scaleX(${0.25 + strength * 0.75})` }} /></div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Board({ view, onFocus, layout = "grid" }: { view: TripView; onFocus: (slotId: string) => void; layout?: "grid" | "list" }) {
  return (
    <nav aria-label="Trip board" data-testid="board">
      <ul className={cn(layout === "grid" ? "grid grid-cols-3 gap-1.5" : "space-y-1.5")}>
        {view.slots.map((s) => {
          // "Getting there" wears the icon of the way that is picked (or leading), a plane only when it is a flight.
          const way = s.kind === "flights" ? journeyOption(view) : null;
          const Icon = way ? MODE_ICON[journeyMode(way)] : KIND_ICON[s.kind];
          const st = STATUS_STYLE[s.status];
          const option = s.decision?.optionId ? view.options[s.decision.optionId] : null;
          const sub = option && (option.data.kind === "route" || option.data.kind === "flights" || option.data.kind === "stay") ? (option.data.kind === "stay" ? option.data.name : optionSummary(option)) : SLOT_STATUS_LABEL[s.status];
          return (
            <li key={s.slotId}>
              <button
                type="button" onClick={() => onFocus(s.slotId)} data-slot-chip={s.slotId} data-status={s.status}
                title={`${s.label}: ${SLOT_STATUS_LABEL[s.status]}`}
                className={cn(
                  "flex w-full items-center gap-2 rounded-xl border bg-surface px-2.5 py-2 text-left transition-[transform,border-color,background-color] duration-100 hover:border-line-strong active:scale-[0.98]",
                  st.chip, !s.required && s.status === "empty" && "border-dashed",
                )}
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-sunken text-ink-2" aria-hidden><Icon size={14} /></span>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-[12.5px] font-semibold text-ink">{s.label}</span>
                  <span className={cn("flex items-center gap-1 truncate text-[11px]", st.text)}>
                    <span className="grid size-3 shrink-0 place-items-center"><StatusGlyph status={s.status} /></span>
                    <span className="truncate">{sub}</span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
