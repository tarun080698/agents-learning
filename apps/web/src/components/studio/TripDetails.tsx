"use client";

import type { Brief } from "@trip/protocol";
import { Archive, CalendarDays, Minus, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { airportByCode, searchAirports } from "@/lib/airports";
import { BUDGET_LABEL, BUDGET_SKIP, PACE_LABEL, briefChange, capOfChoice, draftFromBrief, parseCap, withNights, withRange, type BriefDraft, type BudgetChoice } from "@/lib/brief";
import { cn } from "@/lib/cn";
import { useIsDesk } from "@/lib/useIsDesk";
import { dateRange, plural } from "@/lib/format";
import { currencyChoices, rateNote, type DisplayRate } from "@/lib/money";
import { Button } from "../ui/Button";
import { DateRange } from "../ui/DateRange";
import { Sheet } from "../ui/Sheet";
import { AirportSuggestions } from "./AirportField";
import { useStudio } from "./context";

export type DetailsFocus = "origin" | "destination" | "dates" | null;


const INPUT = "h-11 min-w-0 rounded-xl border border-line-strong bg-paper/60 px-3 text-[14.5px] outline-none transition-colors focus:border-ink desk:h-10";

function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <label htmlFor={htmlFor} className="eyebrow !text-[10px]">{label}</label>
        {hint ? <span className="truncate text-[11.5px] text-ink-3">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}

function Stepper({ label, value, min, max, onChange, testId }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void; testId: string }) {
  const btn = "tap grid size-8 place-items-center rounded-full border border-line-strong text-ink transition-[transform,border-color] duration-100 hover:border-ink active:scale-90 disabled:opacity-35 disabled:active:scale-100";
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-paper/40 py-1 pl-3 pr-1" data-testid={testId}>
      <span className="truncate text-[13.5px] text-ink-2">{label}</span>
      <span className="flex shrink-0 items-center gap-1.5">
        <button type="button" className={btn} onClick={() => onChange(value - 1)} disabled={value <= min} aria-label={`Fewer ${label.toLowerCase()}`}><Minus size={14} /></button>
        <output className="w-6 text-center font-mono text-[14px] font-medium tnum" aria-live="polite" aria-label={label}>{value}</output>
        <button type="button" className={btn} onClick={() => onChange(value + 1)} disabled={value >= max} aria-label={`More ${label.toLowerCase()}`}><Plus size={14} /></button>
      </span>
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange, name }: { value: T | null; options: { value: T; label: string }[]; onChange: (v: T) => void; name: string }) {
  return (
    <div role="radiogroup" aria-label={name} className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-sunken p-1" data-testid={`segment-${name.toLowerCase()}`}>
      {options.map((o) => (
        <button
          key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)} data-value={o.value}
          className={cn("h-11 truncate rounded-lg px-2 text-[12.5px] font-semibold desk:h-8 transition-colors duration-100", value === o.value ? "bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0/0.12)]" : "text-ink-2 hover:text-ink")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Quiet, below everything else in the form: puts the trip away. Two taps; nothing is deleted. */
function ArchiveTrip() {
  const { act, view } = useStudio();
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  // The question opens at the very end of a scrolling form: bring its two answers into view. Declined, the focus
  // goes back to where it came from.
  useEffect(() => {
    if (asking) box.current?.scrollIntoView({ block: "nearest" });
    else if (asked.current) opener.current?.focus();
    asked.current = asking;
  }, [asking]);
  if (view.trip.status === "archived") return null;
  const archive = async () => {
    setBusy(true);
    const ok = await act({ type: "archive", archived: true });
    if (ok) router.push("/trips");
    else { setBusy(false); setAsking(false); } // the reason is already on screen as a toast
  };
  return (
    <div ref={box} data-testid="details-archive">
      {asking ? (
        <div role="group" aria-label="Archive this trip" className="rounded-2xl border border-line bg-paper/60 p-3">
          <p className="text-[12.5px] leading-snug text-ink-2">Archive this trip? It takes no more changes until it is restored. Nothing is deleted.</p>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="quiet" size="md" onClick={() => setAsking(false)} disabled={busy} autoFocus>Keep it</Button>
            <Button variant="danger" size="md" onClick={() => void archive()} disabled={busy} data-testid="details-archive-confirm">Archive</Button>
          </div>
        </div>
      ) : (
        <button ref={opener} type="button" onClick={() => setAsking(true)} className="tap inline-flex h-11 items-center gap-1.5 rounded-full text-[12.5px] font-semibold text-ink-3 transition-colors hover:text-ink desk:h-9" data-testid="details-archive-open">
          <Archive size={13} aria-hidden />Archive trip
        </button>
      )}
    </div>
  );
}

function DetailsForm({ brief, focus, onSave, onCancel, saving, note, rate, budgetChips, ground }: {
  brief: Brief; focus: DetailsFocus; note: string | null; rate: DisplayRate | null; budgetChips: BudgetChoice[]; ground: boolean; onSave: (patch: Record<string, unknown>, assumptions: { field: string; label: string }[]) => void; onCancel: () => void; saving: boolean;
}) {
  const [d, setD] = useState<BriefDraft>(() => draftFromBrief(brief));
  const [calendar, setCalendar] = useState(focus === "dates");
  const [airportQuery, setAirportQuery] = useState("");
  const id = useId();
  const airportRef = useRef<HTMLInputElement>(null);
  const destRef = useRef<HTMLInputElement>(null);
  const change = useMemo(() => briefChange(brief, d), [brief, d]);
  const dirty = Object.keys(change.patch).length > 0;
  const base = brief.budget.currency.toUpperCase();
  const people = d.adults + d.children;
  const ranges = budgetChips.filter((c) => c.value !== BUDGET_SKIP && capOfChoice(c.value) != null);
  const parsedCap = parseCap(d.cap);
  const typedCap = typeof parsedCap === "number" ? parsedCap : null;

  useEffect(() => {
    const el = focus === "destination" ? destRef.current : focus === "origin" ? airportRef.current : null;
    if (!el) return;
    const t = setTimeout(() => { el.focus(); el.select(); }, 60);
    return () => clearTimeout(t);
  }, [focus]);

  const setAirport = (raw: string) => {
    const code = raw.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase();
    const known = code.length === 3 ? airportByCode(code) : null;
    setAirportQuery(code);
    setD((x) => ({ ...x, originAirport: code, originCity: known ? known.city : x.originCity }));
  };
  const setCity = (city: string) => {
    const match = searchAirports(city, 1)[0];
    const exact = match && match.city.toLowerCase() === city.trim().toLowerCase() ? match : null;
    setAirportQuery(city);
    // A city we know brings its airport; any other city leaves the code blank for the engine to work out.
    setD((x) => ({ ...x, originCity: city, originAirport: exact ? exact.code : "" }));
  };

  const submit = () => { if (dirty && change.problems.length === 0) onSave(change.patch, change.assumptions); };

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }} data-testid="trip-details-form" noValidate>
      {note ? <p className="rounded-xl bg-warn-soft px-3 py-2 text-[12px] leading-snug text-warn min-[1040px]:hidden" data-testid="details-demo-note">{note}</p> : null}
      <Field label={ground ? "Leaving from" : "Flying from"} htmlFor={`${id}-airport`} hint={ground ? "Changing this only re-checks how you get there" : "Changing this only re-checks flights"}>
        <div className="flex gap-2">
          <input id={`${id}-city`} value={d.originCity} onChange={(e) => setCity(e.target.value)} placeholder="City" aria-label="Origin city" autoComplete="off" className={cn(INPUT, "flex-1")} data-testid="details-origin-city" />
          <input
            id={`${id}-airport`} ref={airportRef} value={d.originAirport} onChange={(e) => setAirport(e.target.value)} placeholder="Code" aria-label="Origin airport code"
            autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={3} inputMode="text"
            className={cn(INPUT, "w-[84px] flex-none text-center font-mono text-[15px] font-medium uppercase tracking-[0.12em]")} data-testid="details-origin-airport"
          />
        </div>
        <AirportSuggestions
          className="mt-2" query={airportQuery} current={{ airport: brief.origin?.airport, city: brief.origin?.city }} selected={d.originAirport}
          onPick={(a) => { setAirportQuery(""); setD((x) => ({ ...x, originAirport: a.code, originCity: a.city })); }}
        />
      </Field>

      <Field label="Going to" htmlFor={`${id}-dest`}>
        <input id={`${id}-dest`} ref={destRef} value={d.destination} onChange={(e) => setD((x) => ({ ...x, destination: e.target.value }))} placeholder="Country, region or city" autoComplete="off" className={cn(INPUT, "w-full")} data-testid="details-destination" />
      </Field>

      <Field label="Dates" hint={d.nights != null ? plural(d.nights, "night") : undefined}>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
          <button
            type="button" onClick={() => setCalendar((v) => !v)} aria-expanded={calendar} data-testid="details-dates"
            className={cn(INPUT, "flex w-full items-center gap-2 text-left", calendar && "border-ink")}
          >
            <CalendarDays size={15} className="shrink-0 text-ink-3" aria-hidden />
            <span className={cn("truncate", !d.start && "text-ink-3")}>{d.start ? dateRange(d.start, d.end) : (brief.dates.hint ?? "Pick dates")}</span>
          </button>
          <div className="w-[164px]"><Stepper label="Nights" value={d.nights ?? 1} min={1} max={60} onChange={(n) => setD((x) => withNights(x, n))} testId="details-nights" /></div>
        </div>
        {calendar ? (
          <div className="mt-2 anim-rise">
            <DateRange single nights={d.nights} initial={d.start} confirmLabel="Use these dates" onConfirm={(s, e) => { setD((x) => withRange(x, s, e)); setCalendar(false); }} />
          </div>
        ) : null}
      </Field>

      <Field label="Travelers">
        <div className="grid grid-cols-2 gap-2">
          <Stepper label="Adults" value={d.adults} min={1} max={9} onChange={(n) => setD((x) => ({ ...x, adults: n }))} testId="details-adults" />
          <Stepper label="Kids" value={d.children} min={0} max={8} onChange={(n) => setD((x) => ({ ...x, children: n }))} testId="details-children" />
        </div>
      </Field>

      <Field label="Budget" htmlFor={`${id}-cap`} hint={`Whole trip, ${people <= 1 ? "just you" : `all ${people} travelers`}`}>
        {ranges.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="Whole-trip budget range" data-testid="details-budget-ranges">
            {ranges.map((c) => {
              const cap = capOfChoice(c.value);
              const on = cap != null && typedCap === cap;
              return (
                <button
                  key={c.value} type="button" aria-pressed={on} data-budget={c.value} onClick={() => setD((x) => ({ ...x, cap: cap != null ? String(cap) : "" }))}
                  className={cn("tap inline-flex h-11 items-center whitespace-nowrap rounded-full border px-3.5 text-[13px] font-semibold tnum transition-colors duration-100 desk:h-8", on ? "border-ink bg-ink text-paper" : "border-line-strong text-ink hover:border-ink")}
                >
                  {c.label}
                </button>
              );
            })}
            <button
              type="button" aria-pressed={typedCap == null} data-budget={BUDGET_SKIP} onClick={() => setD((x) => ({ ...x, cap: "" }))}
              className={cn("tap inline-flex h-11 items-center whitespace-nowrap rounded-full border border-dashed px-3.5 text-[13px] font-semibold transition-colors duration-100 desk:h-8", typedCap == null ? "border-ink bg-sunken text-ink" : "border-line-strong text-ink-2 hover:border-ink")}
            >
              No limit
            </button>
          </div>
        ) : null}
        <div className="grid grid-cols-[minmax(0,1fr)_118px] gap-2">
          <Segmented name="Budget" value={d.level} onChange={(level) => setD((x) => ({ ...x, level }))} options={[{ value: "low", label: "Lean" }, { value: "mid", label: "Mid" }, { value: "high", label: "Treat" }]} />
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-ink-3" aria-hidden>{brief.budget.currency === "USD" ? "$" : brief.budget.currency}</span>
            <input
              id={`${id}-cap`} value={d.cap} onChange={(e) => setD((x) => ({ ...x, cap: e.target.value.replace(/[^\d.,]/g, "") }))} placeholder="No cap" inputMode="numeric" autoComplete="off"
              aria-label={`Budget cap in ${brief.budget.currency}`} className={cn(INPUT, "w-full pl-7 tnum", brief.budget.currency !== "USD" && "pl-12")} data-testid="details-cap"
            />
          </div>
        </div>
        <p className="mt-1 text-[11.5px] text-ink-3" data-testid="details-budget-note">{BUDGET_LABEL[d.level]}{d.cap ? ` · a ceiling for the whole trip${people > 1 ? `, all ${people} of you` : ""}` : " · no ceiling set"}</p>
      </Field>

      <Field label="Show prices in" htmlFor={`${id}-currency`} hint={d.displayCurrency === base ? undefined : `Amounts are kept in ${base}`}>
        <select
          id={`${id}-currency`} value={d.displayCurrency} onChange={(e) => setD((x) => ({ ...x, displayCurrency: e.target.value }))}
          className={cn(INPUT, "w-full appearance-none bg-[length:14px] bg-[right_12px_center] bg-no-repeat pr-9")} data-testid="details-currency"
          style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238a8475' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")" }}
        >
          {currencyChoices(base, brief.budget.displayCurrency).map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}{c.code === base ? " (as priced)" : ""}</option>)}
        </select>
        <p className="mt-1 text-[11.5px] leading-snug text-ink-3" data-testid="details-currency-note">
          {d.displayCurrency === base
            ? `Prices show as they are researched, in ${base}.`
            : rate && rate.currency === d.displayCurrency
              ? `${rateNote(base, rate)}. Converted amounts are approximate; the ${base} price is shown beside them.`
              : `Prices switch to ${d.displayCurrency} once a rate is in, with the ${base} amount beside them.`}
        </p>
      </Field>

      <Field label="Pace">
        <Segmented name="Pace" value={d.pace} onChange={(pace) => setD((x) => ({ ...x, pace }))} options={(["relaxed", "moderate", "packed"] as const).map((p) => ({ value: p, label: PACE_LABEL[p] }))} />
      </Field>

      {change.problems.length > 0 ? <p className="text-[12.5px] text-bad" role="alert">{change.problems[0]}</p> : null}

      <div className="sticky bottom-0 -mx-1 flex items-center gap-2 border-t border-line bg-surface px-1 pb-1 pt-3">
        <p className="min-w-0 flex-1 text-[11.5px] leading-snug text-ink-3" data-testid="details-summary">
          {dirty ? change.summary.join(" · ") : "If a change touches choices you already made, you see what it affects before anything is redone."}
        </p>
        <Button variant="quiet" size="md" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" size="md" disabled={!dirty || change.problems.length > 0 || saving} data-testid="details-save">Save</Button>
      </div>

      <ArchiveTrip />
    </form>
  );
}

/** Everything about the brief, editable at any time: a popover under the trip title, a sheet on small screens. */
export function TripDetails({ open, brief, focus, onClose, onSave, saving, anchor, note = null, rate = null, budgetChips = [], ground = false }: {
  open: boolean; brief: Brief; focus: DetailsFocus; onClose: () => void;
  /** The whole-trip ranges worked out for this trip, when the engine has offered them. */
  budgetChips?: BudgetChoice[];
  /** Getting there is not (only) by air: the origin is where the traveler leaves from, not flies from. */
  ground?: boolean;
  /** The home-currency rate the trip is showing prices with, if any. */
  rate?: DisplayRate | null;
  /** Shown at the top of the form (the "Demo data" explanation on small screens, where there is no hover). */
  note?: string | null;
  onSave: (patch: Record<string, unknown>, assumptions: { field: string; label: string }[]) => void; saving: boolean;
  /** Clicks on this element (the button that opens the popover) do not count as "outside". */
  anchor: React.RefObject<HTMLElement | null>;
}) {
  const desk = useIsDesk();
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !desk) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (panel.current?.contains(t) || anchor.current?.contains(t)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, desk, onClose, anchor]);

  if (desk == null) return null; // not measured yet (server render, first paint)
  if (!desk) {
    // Portalled: the trip bar's backdrop blur would otherwise become the containing block of the fixed sheet.
    return createPortal(
      <Sheet open={open} onClose={onClose} title="Trip details">
        {open ? <DetailsForm brief={brief} focus={focus} onSave={onSave} onCancel={onClose} saving={saving} note={note} rate={rate} budgetChips={budgetChips} ground={ground} /> : null}
      </Sheet>,
      document.body,
    );
  }
  if (!open) return null;
  return (
    <div
      ref={panel} role="dialog" aria-label="Trip details" data-testid="trip-details"
      className="absolute left-3 top-[calc(100%+8px)] z-50 max-h-[calc(100dvh-96px)] w-[min(440px,calc(100vw-24px))] overflow-y-auto rounded-[22px] border border-line bg-surface p-4 pb-3 shadow-pop anim-rise desk:left-[60px]"
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-display text-[23px] leading-none">Trip details</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="tap grid size-8 place-items-center rounded-full text-ink-3 hover:bg-sunken hover:text-ink"><X size={16} /></button>
      </div>
      <DetailsForm brief={brief} focus={focus} onSave={onSave} onCancel={onClose} saving={saving} note={note} rate={rate} budgetChips={budgetChips} ground={ground} />
    </div>
  );
}
