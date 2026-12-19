"use client";

import type { TripView } from "@trip/protocol";
import { FlaskConical, LayoutList, MapPin, Pencil, Plane } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { budgetChoices } from "@/lib/brief";
import { cityOf, groundInPlay } from "@/lib/travel";
import { cn } from "@/lib/cn";
import { useEscape } from "@/lib/useEscape";
import { clock, dateRange, isLockedStatus, money, plural, shortTitle, statusLabel, tripStatus } from "@/lib/format";
import { rateNote } from "@/lib/money";
import { AnimatedNumber } from "../ui/AnimatedNumber";
import { useMoney } from "../ui/Money";
import { Logo } from "../ui/Logo";
import { ProgressRing } from "../ui/ProgressRing";
import { useToast } from "../ui/Toast";
import { useStudio } from "./context";
import { CrewStrip } from "./Crew";
import { TripDetails, type DetailsFocus } from "./TripDetails";

function statusLine(view: TripView): string {
  const s = view.trip.status;
  if (view.trip.amending) return `Changing v${view.trip.version} · lock again for v${view.trip.version + 1}`;
  if (s === "draft" || s === "planning") return `${tripStatus(s).label} · autosaved`;
  return statusLabel(s, view.trip.version);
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
  const frozen = isLockedStatus(view.trip.status) && reveal?.shownAt ? Date.parse(reveal.shownAt) : null;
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

const DEMO_NOTE = "Demo data: the agents are simulated. Places, prices and times are samples, not live research.";

/** Shown whenever the engine is running on mock agents, so sample output is never mistaken for real research. */
function DemoBadge() {
  const [open, setOpen] = useState(false);
  useEscape(open, () => setOpen(false));
  return (
    <span className="relative hidden shrink-0 min-[1040px]:block" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button" onClick={() => setOpen((v) => !v)} onBlur={() => setOpen(false)} aria-describedby="demo-note" title={DEMO_NOTE}
        className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full border border-warn/40 bg-warn-soft px-2 text-[10.5px] font-bold uppercase tracking-[0.08em] text-warn"
        data-testid="demo-badge"
      >
        <FlaskConical size={11} strokeWidth={2.4} aria-hidden />Demo data
      </button>
      <span
        id="demo-note" role="tooltip"
        className={cn("absolute left-0 top-[calc(100%+8px)] z-50 w-[250px] rounded-xl border border-line bg-surface p-3 text-[12.5px] font-normal normal-case leading-snug tracking-normal text-ink-2 shadow-pop", open ? "block anim-fade" : "hidden")}
      >
        <b className="font-semibold text-ink">Demo data.</b> The agents are simulated: places, prices and times are samples, not live research.
      </span>
    </span>
  );
}

/** `extra`: an optional control before the board button (the trip page puts "Plan together" there). */
export function TripBar({ view, onOpenBoard, extra }: { view: TripView; onOpenBoard: () => void; extra?: ReactNode }) {
  const elapsed = useElapsed(view);
  const { act, scrollToSlot } = useStudio();
  const m = useMoney();
  const toast = useToast();
  const [details, setDetails] = useState<{ open: boolean; focus: DetailsFocus }>({ open: false, focus: null });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(0);
  const anchor = useRef<HTMLDivElement>(null);
  const closeDetails = useCallback(() => setDetails((d) => ({ ...d, open: false })), []);
  // Each opening is its own session: a save that finishes late must not close a form the traveler has reopened since.
  const session = useRef(0);
  const toggleDetails = (focus: DetailsFocus) => { session.current++; setDetails((d) => (d.open && d.focus === focus ? { open: false, focus } : { open: true, focus })); };

  // After a save: either the change simply applied, or the engine wants a confirmation first (a new gate card).
  const openGates = view.feed.filter((c) => c.payload.type === "gate" && c.payload.gate === "change_brief" && c.payload.accepted == null && c.state === "shown").map((c) => c.id);
  const gatesRef = useRef(openGates);
  gatesRef.current = openGates;
  const gatesBefore = useRef<string[]>([]);
  /** The display currency the last save asked for (undefined = it did not touch it). */
  const wantedCurrency = useRef<string | null | undefined>(undefined);
  const shownCurrency = view.trip.brief.budget.displayCurrency ?? null;
  const shownRef = useRef(shownCurrency);
  shownRef.current = shownCurrency;
  const saveDetails = async (patch: Record<string, unknown>, assumptions: { field: string; label: string }[]) => {
    setSaving(true);
    gatesBefore.current = gatesRef.current;
    const b = patch.budget as { displayCurrency?: string | null } | undefined;
    wantedCurrency.current = b && "displayCurrency" in b ? (b.displayCurrency ?? null) : undefined;
    const mine = session.current;
    const ok = await act({ type: "edit_brief", patch, confirmed: false }, { assumptions });
    setSaving(false);
    if (!ok) return; // the reason is already on screen as a toast; the form stays open with what was typed
    if (session.current === mine) closeDetails();
    setSaved((n) => n + 1);
  };
  const announced = useRef(0);
  useEffect(() => {
    if (saved === announced.current) return;
    announced.current = saved;
    const asked = gatesRef.current.some((id) => !gatesBefore.current.includes(id));
    const wanted = wantedCurrency.current;
    wantedCurrency.current = undefined;
    if (asked) { toast.ok("One thing to confirm before that change applies"); requestAnimationFrame(() => scrollToSlot("brief")); }
    // The currency choice is saved at once; the prices follow as soon as the view carries the exchange rate. Only when
    // that has not happened yet (the rate lookup is slow or down) is it said, so unchanged prices are never a silent surprise.
    else if (wanted !== undefined && (shownRef.current ?? null) !== wanted) toast.ok(wanted ? `Trip details saved · prices switch to ${wanted} as soon as the exchange rate is in` : "Trip details saved · prices are switching back");
    else toast.ok(wanted ? `Trip details saved · prices in ${wanted}` : "Trip details saved");
  }, [saved, toast, scrollToSlot]);

  const origin = view.trip.brief.origin;
  // By air the origin is an airport; once a train, a coach or the car is in play it is the city the traveler leaves.
  const ground = useMemo(() => groundInPlay(view), [view]);
  const from = ground ? (origin?.city ?? (origin?.airport ? cityOf(origin.airport) : null)) : (origin?.airport ?? origin?.city ?? null);
  const budgetChips = useMemo(() => budgetChoices(view.feed), [view.feed]);
  const { budget, progress } = view;
  const dates = dateRange(view.trip.brief.dates.start, view.trip.brief.dates.end);
  const ready = isLockedStatus(view.trip.status) && !view.trip.amending;
  const over = budget.cap != null && budget.total > budget.cap;
  const pct = budget.cap ? Math.min(1, budget.total / budget.cap) : budget.total > 0 ? 1 : 0;
  const left = progress.estSecondsLeft;
  const long = elapsed > 3 * 3600; // a resumed trip: the stopwatch stops being meaningful

  return (
    <header className="sticky top-0 z-40 box-content flex h-[58px] shrink-0 items-center gap-2 border-b border-line bg-paper/90 px-3 pt-[env(safe-area-inset-top)] backdrop-blur-md desk:h-[66px] desk:gap-5 desk:px-5" data-testid="trip-bar">
      <Logo compact className="shrink-0" />
      <h1 className="sr-only">{view.trip.title}</h1>
      <div ref={anchor} className="flex min-w-0 flex-1 items-center gap-2 desk:gap-3">
        <button
          type="button" onClick={() => toggleDetails(null)} aria-expanded={details.open} aria-haspopup="dialog" aria-label={`Trip details: ${view.trip.title}. Edit`}
          className="group -mx-1.5 min-w-[88px] rounded-xl px-1.5 py-1 text-left leading-tight transition-colors hover:bg-sunken/70" data-testid="trip-details-open"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-display text-[21px] leading-[1.1] text-ink desk:text-[25px]" data-testid="trip-title" title={view.trip.title}>{shortTitle(view.trip.title, dates)}</span>
            <Pencil size={12} className="shrink-0 text-ink-3 transition-colors group-hover:text-ink" aria-hidden />
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ink-3 desk:text-[12.5px]">
            {/* Narrow bars: the badge rides on the second line so the title keeps its room; the note is in the details. */}
            {view.mock ? <span className="shrink-0 rounded-[5px] bg-warn-soft px-1 py-px text-[9px] font-bold uppercase leading-[1.5] tracking-[0.08em] text-warn min-[1040px]:hidden" title={DEMO_NOTE} data-testid="demo-badge-compact">Demo data</span> : null}
            <span className="truncate">
              {[dates, travelers(view)].filter(Boolean).join(" · ")}{dates || travelers(view) ? " · " : ""}
              {/* A locked plan that is being changed says so in colour: the old version stays live until the next lock. */}
              <span className={cn(view.trip.amending && "font-semibold text-accent-deep")} data-testid="trip-status" data-status={view.trip.status}>{statusLine(view)}</span>
            </span>
          </span>
        </button>
        {from ? (
          <button
            type="button" onClick={() => toggleDetails("origin")} aria-label={ground ? `Leaving from ${from}. Change where you leave from` : `Flying from ${from}. Change the origin airport`} title={ground ? "Change where you leave from" : "Change where you fly from"}
            className="group hidden h-8 shrink-0 items-center gap-1.5 rounded-full border border-dashed border-line-strong px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-ink hover:text-ink min-[1320px]:inline-flex" data-testid="origin-chip"
          >
            {ground ? <MapPin size={12} className="text-ink-3" aria-hidden /> : <Plane size={12} className="text-ink-3" aria-hidden />}From <b className={cn("font-semibold text-ink", !ground && origin?.airport && "font-mono font-medium tracking-wide")}>{from}</b>
            <Pencil size={11} className="text-ink-3 group-hover:text-ink" aria-hidden />
          </button>
        ) : null}
        {view.mock ? <DemoBadge /> : null}
      </div>
      <TripDetails open={details.open} rate={m.display} brief={view.trip.brief} note={view.mock ? DEMO_NOTE : null} focus={details.focus} onClose={closeDetails} onSave={(p, a) => void saveDetails(p, a)} saving={saving} anchor={anchor} budgetChips={budgetChips} ground={ground} />

      <div className="flex shrink-0 items-center gap-2" title={`${progress.decided} of ${progress.required} decisions made`}>
        <ProgressRing value={progress.decided} total={progress.required} size={36}>{progress.decided}/{progress.required}</ProgressRing>
      </div>

      <div className="hidden min-w-[168px] shrink-0 desk:block" data-testid="budget-meter">
        <div className="flex items-baseline justify-between gap-3 text-[11.5px]">
          <span className="eyebrow !text-[9.5px]">Budget</span>
          <span className="whitespace-nowrap tnum text-ink-2" title={m.display ? `${m.dual(budget.total, budget.currency).secondary}${budget.cap != null ? ` of ${money(budget.cap, budget.currency)}` : ""} · ${rateNote(budget.currency, m.display)}` : undefined} data-money={m.display?.currency ?? budget.currency}>
            <AnimatedNumber value={budget.total} format={(n) => m.primary(n, budget.currency)} className={cn("font-semibold", over ? "text-bad" : "text-ink")} />
            {budget.cap != null ? <span className="text-ink-3"> / {m.primary(budget.cap, budget.currency)}</span> : null}
            {m.display ? <span className="sr-only"> ({m.dual(budget.total, budget.currency).secondary?.replace("≈", "about")})</span> : null}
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
      {extra}

      <button type="button" onClick={onOpenBoard} aria-label="Open the trip board" className="grid size-11 shrink-0 place-items-center rounded-full border border-line bg-surface text-ink-2 desk:hidden" data-testid="open-board">
        <LayoutList size={16} />
      </button>
    </header>
  );
}
