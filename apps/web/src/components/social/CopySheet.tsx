"use client";

import type { FeedItem, ForkChanges } from "@trip/protocol";
import { ArrowRight, CalendarDays, Check, Minus, Plane, Plus } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { airportByCode, originPatch } from "@/lib/airports";
import { cn } from "@/lib/cn";
import { addDays, dateRange, diffDays, plural } from "@/lib/format";
import { forkTrip } from "@/lib/social/api";
import { datesPassed } from "@/lib/social/format";
import { viaOf } from "@/lib/social/via";
import { AirportSuggestions } from "../studio/AirportField";
import { Button } from "../ui/Button";
import { DateRange } from "../ui/DateRange";
import { Panel } from "./Panel";

/** What the copy starts from: the original trip's own inputs. */
export interface ForkSource {
  shareToken: string;
  title: string;
  start: string | null;
  end: string | null;
  nights: number;
  travelers: { adults: number; children: number };
  /** IATA code or a city name. */
  origin: string | null;
  budgetLevel?: "low" | "mid" | "high" | null;
}

export const forkSourceOf = (item: Pick<FeedItem, "shareToken" | "summary">): ForkSource => ({
  shareToken: item.shareToken, title: item.summary.title, start: item.summary.start, end: item.summary.end, nights: item.summary.nights,
  travelers: item.summary.travelers, origin: item.summary.origin, budgetLevel: null,
});

const INTENT_KEY = "copyIntent";

/**
 * Back from sign-in with "?copy=<token>" in the address: the trip that was being copied, so its sheet opens again.
 * `known` is the page's own trip (the public trip page); other pages read what was kept before the sign-in.
 */
export function useCopyIntent(signedIn: boolean, known?: ForkSource | null): [ForkSource | null, () => void] {
  const [intent, setIntent] = useState<ForkSource | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    const url = new URL(window.location.href);
    const token = url.searchParams.get("copy");
    if (!token) return;
    let found: ForkSource | null = known?.shareToken === token ? known : null;
    if (!found) {
      try { const kept = JSON.parse(sessionStorage.getItem(INTENT_KEY) ?? "null") as ForkSource | null; if (kept?.shareToken === token) found = kept; } catch { found = null; }
    }
    try { sessionStorage.removeItem(INTENT_KEY); } catch { /* optional */ }
    url.searchParams.delete("copy");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    if (found) setIntent(found);
  }, [signedIn, known]);
  return [intent, () => setIntent(null)];
}

const BUDGET: { id: "low" | "mid" | "high"; label: string; note: string }[] = [
  { id: "low", label: "Lean", note: "Cheaper stays, more free days" },
  { id: "mid", label: "Mid-range", note: "Comfortable, not fancy" },
  { id: "high", label: "Splurge", note: "The better room, the tasting menu" },
];

function Section({ label, hint, error, children, id }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; id: string }) {
  return (
    <section className="border-t border-line py-4 first:border-t-0 first:pt-1" aria-labelledby={`${id}-l`}>
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <h3 id={`${id}-l`} className="text-[14.5px] font-semibold">{label}</h3>
        {hint ? <span className="text-right text-[12.5px] text-ink-3">{hint}</span> : null}
      </div>
      {children}
      {error ? <p className="mt-2 text-[13px] font-medium text-bad" role="alert">{error}</p> : null}
    </section>
  );
}

function Stepper({ label, value, min, max, onChange, note }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void; note?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0 leading-tight"><div className="text-[14.5px] font-medium">{label}</div>{note ? <div className="text-[12px] text-ink-3">{note}</div> : null}</div>
      <div className="flex items-center gap-1" role="group" aria-label={label}>
        <button type="button" onClick={() => onChange(Math.max(min, value - 1))} disabled={value <= min} aria-label={`One fewer ${label.toLowerCase()}`} className="grid size-11 place-items-center rounded-full border border-line-strong text-ink transition-transform duration-100 hover:bg-sunken active:scale-90 disabled:opacity-35 desk:size-9"><Minus size={16} aria-hidden /></button>
        <output className="w-8 text-center font-display text-[24px] leading-none tnum" aria-live="polite">{value}</output>
        <button type="button" onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max} aria-label={`One more ${label.toLowerCase()}`} className="grid size-11 place-items-center rounded-full border border-line-strong text-ink transition-transform duration-100 hover:bg-sunken active:scale-90 disabled:opacity-35 desk:size-9"><Plus size={16} aria-hidden /></button>
      </div>
    </div>
  );
}

/**
 * "Make it yours": copy someone's trip with what is different for you. Everything here is optional unless the
 * original dates have passed. Only what actually changed is sent, so the engine keeps everything else as it was.
 */
export function CopySheet({ open, onClose, source, signedIn, viewerAirport }: {
  open: boolean; onClose: () => void; source: ForkSource | null; signedIn: boolean; viewerAirport?: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const past = datesPassed(source?.start);
  const nights = source?.nights && source.nights > 0 ? source.nights : (source?.start && source.end ? diffDays(source.start, source.end) : 0);

  const [dateMode, setDateMode] = useState<"same" | "new">("same");
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [fromText, setFromText] = useState("");
  const [budget, setBudget] = useState<"keep" | "low" | "mid" | "high">("keep");
  const [cap, setCap] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dateError, setDateError] = useState<string | null>(null);
  const opened = useRef<string | null>(null);

  // A fresh form for each trip opened; reopening the same one keeps what was typed.
  useEffect(() => {
    if (!open || !source || opened.current === source.shareToken) return;
    opened.current = source.shareToken;
    setDateMode(past || !source.start ? "new" : "same");
    setRange(null);
    setPicking(past || !source.start);
    setAdults(Math.max(1, source.travelers.adults));
    setChildren(Math.max(0, source.travelers.children));
    setFromText(viewerAirport ?? source.origin ?? "");
    setBudget("keep");
    setCap("");
    setError(null);
    setDateError(null);
  }, [open, source, past, viewerAirport]);

  // Signed out: sign in first, then come straight back to this sheet.
  useEffect(() => {
    if (!open || signedIn || !source) return;
    const here = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : pathname ?? "/";
    const back = new URL(here, "http://x");
    back.searchParams.set("copy", source.shareToken);
    try { sessionStorage.setItem(INTENT_KEY, JSON.stringify(source)); } catch { /* the page can rebuild it */ }
    router.push(`/login?next=${encodeURIComponent(back.pathname + back.search)}`);
    onClose();
  }, [open, signedIn, source, router, pathname, onClose]);

  const origin = useMemo(() => originPatch(fromText), [fromText]);
  const originalOrigin = useMemo(() => (source?.origin ? originPatch(source.origin) : null), [source?.origin]);
  const originChanged = Boolean(origin && (origin.airport ?? origin.city ?? "").toUpperCase() !== (originalOrigin?.airport ?? originalOrigin?.city ?? "").toUpperCase());

  const changes = useMemo((): ForkChanges | undefined => {
    if (!source) return undefined;
    const c: ForkChanges = {};
    if (dateMode === "new" && range) c.dates = range;
    if (adults !== source.travelers.adults || children !== source.travelers.children) c.travelers = { adults, children };
    if (originChanged && origin) c.origin = { airport: origin.airport, city: origin.city };
    const capNum = Number(cap.replace(/[^\d.]/g, ""));
    if (budget !== "keep" || (cap.trim() && capNum > 0)) c.budget = { ...(budget !== "keep" ? { level: budget } : {}), ...(cap.trim() && capNum > 0 ? { cap: capNum } : {}) };
    return Object.keys(c).length > 0 ? c : undefined;
  }, [source, dateMode, range, adults, children, originChanged, origin, budget, cap]);

  const needDates = (past || !source?.start) && !range;
  const changedCount = changes ? Object.keys(changes).length : 0;

  const submit = async () => {
    if (!source || busy) return;
    if (needDates) { setDateError(past ? "The original dates have passed. Pick when you would go." : "Pick when you would go."); setPicking(true); return; }
    setBusy(true);
    setError(null);
    const res = await forkTrip(source.shareToken, changes, viaOf(source.shareToken));
    if (res.ok) { router.push(`/trips/${encodeURIComponent(res.data.tripId)}`); return; }
    setBusy(false);
    if (res.status === 401) { router.push(`/login?next=${encodeURIComponent(`${window.location.pathname}?copy=${source.shareToken}`)}`); return; }
    if (res.code === "past_dates") { setDateMode("new"); setPicking(true); setDateError(res.error); return; }
    setError(res.error);
  };

  if (!source) return null;
  const original = dateRange(source.start, source.end);
  const known = airportByCode(origin?.airport);

  return (
    <Panel
      open={open && signedIn} onClose={() => { if (!busy) onClose(); }} title="Make it yours" eyebrow={`Copy · ${source.title}`} testId="copy-sheet"
      footer={
        <div>
          {error ? <p className="mb-2.5 rounded-xl bg-bad-soft px-3 py-2 text-[13px] font-medium text-bad" role="alert">{error}</p> : null}
          <Button variant="primary" size="lg" className="w-full" onClick={() => void submit()} disabled={busy} data-testid="copy-submit">
            {busy ? "Copying the trip…" : <>Copy and open in the Studio <ArrowRight size={16} aria-hidden /></>}
          </Button>
          <p className="mt-2 text-center text-[12px] leading-snug text-ink-3">
            {changedCount > 0 ? `${plural(changedCount, "change")}. ` : "Same as the original. "}
            Nothing is booked. The route, stays and days are kept, and only what your changes touch is checked again.
          </p>
        </div>
      }
    >
      <Section
        id="copy-dates" label="When" error={dateError}
        hint={past ? <span className="font-medium text-warn">The original dates have passed</span> : nights > 0 ? plural(nights, "night") : null}
      >
        {!past && source.start ? (
          <div className="mb-2 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Dates">
            {(["same", "new"] as const).map((m) => (
              <button
                key={m} type="button" role="radio" aria-checked={dateMode === m}
                onClick={() => { setDateMode(m); setDateError(null); setPicking(m === "new" && !range); }}
                className={cn("flex min-h-12 flex-col items-start justify-center rounded-2xl border px-3.5 py-2 text-left transition-colors", dateMode === m ? "border-ink bg-ink text-paper" : "border-line-strong hover:border-ink")}
              >
                <span className="text-[13.5px] font-semibold">{m === "same" ? "Same dates" : "Other dates"}</span>
                <span className={cn("text-[12px]", dateMode === m ? "opacity-80" : "text-ink-3")}>{m === "same" ? original : range ? dateRange(range.start, range.end) : "Pick on a calendar"}</span>
              </button>
            ))}
          </div>
        ) : null}
        {dateMode === "new" ? (
          picking || !range ? (
            <DateRange single nights={nights || null} initial={range?.start ?? (source.start && !past ? addDays(source.start, 0) : null)} confirmLabel="Use these dates" onConfirm={(start, end) => { setRange({ start, end }); setPicking(false); setDateError(null); }} />
          ) : (
            <button type="button" onClick={() => setPicking(true)} className="flex min-h-12 w-full items-center gap-3 rounded-2xl border border-line-strong px-3.5 text-left hover:border-ink">
              <CalendarDays size={16} className="text-ink-3" aria-hidden />
              <span className="flex-1 text-[14.5px] font-semibold tnum">{dateRange(range.start, range.end)} · {plural(diffDays(range.start, range.end), "night")}</span>
              <span className="text-[13px] font-semibold text-ink-2">Change</span>
            </button>
          )
        ) : null}
      </Section>

      <Section id="copy-people" label="Who is going" hint={`They went as ${source.travelers.adults + source.travelers.children === 1 ? "one" : source.travelers.adults + source.travelers.children}`}>
        <Stepper label="Adults" value={adults} min={1} max={12} onChange={setAdults} />
        <Stepper label="Children" note="Under 18" value={children} min={0} max={12} onChange={setChildren} />
      </Section>

      <Section id="copy-from" label="Leaving from" hint={source.origin ? `They left from ${source.origin}` : null}>
        <label className="flex h-12 items-center gap-2.5 rounded-2xl border border-line-strong bg-paper/60 px-3.5 focus-within:border-ink">
          <Plane size={16} className="shrink-0 text-ink-3" aria-hidden />
          <span className="sr-only">Airport or city you leave from</span>
          <input value={fromText} onChange={(e) => setFromText(e.target.value)} placeholder="JFK, or a city" autoComplete="off" spellCheck={false} className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" data-testid="copy-origin" />
          {known ? <span className="shrink-0 text-[12.5px] text-ink-3">{known.city}</span> : null}
          {originChanged ? <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent-deep">New</span> : null}
        </label>
        <AirportSuggestions query={fromText.length >= 2 && !known ? fromText : ""} current={origin ?? originalOrigin} selected={origin?.airport} onPick={(a) => setFromText(a.code)} className="mt-2" />
        {originChanged ? <p className="mt-2 text-[12.5px] text-ink-3">Flights are searched again from here. Everything after landing stays the same.</p> : null}
      </Section>

      <Section id="copy-budget" label="Budget" hint={source.budgetLevel ? `They planned ${BUDGET.find((b) => b.id === source.budgetLevel)?.label.toLowerCase()}` : null}>
        <div className="grid grid-cols-2 gap-2 min-[420px]:grid-cols-4" role="radiogroup" aria-label="Budget">
          {[{ id: "keep" as const, label: "Keep theirs", note: "Same level" }, ...BUDGET].map((b) => (
            <button
              key={b.id} type="button" role="radio" aria-checked={budget === b.id} onClick={() => setBudget(b.id)} title={b.note}
              className={cn("flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border px-2 text-[13.5px] font-semibold transition-colors", budget === b.id ? "border-ink bg-ink text-paper" : "border-line-strong hover:border-ink")}
            >
              {budget === b.id ? <Check size={14} aria-hidden /> : null}{b.label}
            </button>
          ))}
        </div>
        <label className="mt-2.5 flex h-12 items-center gap-2 rounded-2xl border border-line-strong bg-paper/60 px-3.5 focus-within:border-ink">
          <span className="shrink-0 text-[13.5px] text-ink-2">Cap for the whole trip</span>
          <input value={cap} onChange={(e) => setCap(e.target.value.replace(/[^\d.,]/g, ""))} inputMode="decimal" placeholder="Optional" className="min-w-0 flex-1 bg-transparent text-right text-[15px] outline-none tnum" aria-label="Spending cap for the whole trip, optional" />
        </label>
      </Section>
    </Panel>
  );
}
