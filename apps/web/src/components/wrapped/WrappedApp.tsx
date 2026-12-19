"use client";

import { RotateCw, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { myProfile } from "@/lib/social/api";
import { defaultYear, isEmptyYear, parseWrapped, yearsWithTrips, type Wrapped } from "./model";
import { WrappedStory } from "./WrappedStory";

export type WrappedState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; wrapped: Wrapped };

export interface WrappedViewProps {
  state: WrappedState;
  year: number;
  /** Years with trips (newest first), for the picker and the empty state's way back. */
  years: number[];
  handle: string | null;
  onYear: (year: number) => void;
  onRetry: () => void;
  closeHref: string;
}

/** What /wrapped shows for a year: the story, a warm empty state, or the loading and error frames around them. */
export function WrappedView({ state, year, years, handle, onYear, onRetry, closeHref }: WrappedViewProps) {
  const picker = [...new Set([year, ...years])].sort((a, b) => b - a);
  if (state.kind === "ready" && !isEmptyYear(state.wrapped)) {
    return <WrappedStory key={state.wrapped.year} wrapped={state.wrapped} handle={handle} years={picker} onYear={onYear} closeHref={closeHref} />;
  }
  if (state.kind === "ready") return <EmptyYear year={year} years={years.filter((y) => y !== year)} onYear={onYear} closeHref={closeHref} />;
  return (
    <main className="fixed inset-0 flex flex-col bg-[#1b1915] text-[#fffaf4] dark:bg-[#0c0b0a]" aria-busy={state.kind === "loading"}>
      <h1 className="sr-only">Trip Wrapped {year}</h1>
      <div className="flex justify-end px-3 pt-[max(8px,env(safe-area-inset-top))]">
        <Link href={closeHref} aria-label="Close Wrapped" className="tap grid size-10 place-items-center rounded-full hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-current">
          <X size={21} aria-hidden />
        </Link>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center px-8 pb-24 text-center">
        <Sunrise className={state.kind === "loading" ? "anim-rise" : undefined} dark />
        {state.kind === "loading" ? (
          <p className="display mt-8 text-[30px]" role="status">Wrapping up your {year}…</p>
        ) : (
          <div role="alert" className="mt-8">
            <p className="display text-[30px]">Your {year} didn&apos;t load.</p>
            <p className="mt-2 text-[15px] text-[#fffaf4]/75">It&apos;s on our side or the connection&apos;s. Your trips are fine.</p>
            <button
              type="button"
              onClick={onRetry}
              className="tap mt-6 inline-flex h-11 items-center gap-2 rounded-full bg-[#fffaf4] px-5 text-[15px] font-semibold text-[#1b1915] active:scale-[0.97]"
            >
              <RotateCw size={16} aria-hidden /> Try again
            </button>
          </div>
        )}
      </div>
    </main>
  );
}

/** The mark as an illustration: a sun on the horizon (half set when `low`). */
function Sunrise({ className, dark, low }: { className?: string; dark?: boolean; low?: boolean }) {
  const line = dark ? "#fffaf4" : "var(--ink)";
  return (
    <svg width="148" height="112" viewBox="0 0 148 112" className={className} aria-hidden>
      <defs><clipPath id="sky"><rect x="0" y="0" width="148" height="78" /></clipPath></defs>
      <circle cx="74" cy={low ? 82 : 46} r="34" fill={dark ? "#ff6b47" : "var(--accent)"} clipPath="url(#sky)" />
      <path d="M14 80h120" stroke={line} strokeWidth="6" strokeLinecap="round" />
      <path d="M38 98h72" stroke={line} strokeWidth="6" strokeLinecap="round" opacity=".45" />
    </svg>
  );
}

function EmptyYear({ year, years, onYear, closeHref }: { year: number; years: number[]; onYear: (y: number) => void; closeHref: string }) {
  const thisYear = year === new Date().getFullYear();
  return (
    <main className="min-h-dvh bg-paper text-ink">
      <div className="mx-auto flex min-h-dvh max-w-[520px] flex-col px-6 pb-10 pt-[max(8px,env(safe-area-inset-top))]">
        <div className="flex items-center justify-between">
          <p className="eyebrow">Trip Wrapped {year}</p>
          <Link href={closeHref} aria-label="Close Wrapped" className="tap -mr-2 grid size-10 place-items-center rounded-full text-ink-2 hover:bg-sunken hover:text-ink">
            <X size={21} aria-hidden />
          </Link>
        </div>
        <div className="flex flex-1 flex-col justify-center py-10">
          <Sunrise low />
          <h1 className="display mt-8 text-[44px] leading-[1.02] text-balance">
            {thisYear ? <>Your {year} is still being written.</> : <>No trips in {year}.</>}
          </h1>
          <p className="mt-4 text-[16px] leading-relaxed text-ink-2 text-pretty">
            {thisYear
              ? <>Wrapped tells the story of trips you booked or took this year, and there aren&apos;t any yet. A trip that starts before December 31 still counts.</>
              : <>Wrapped tells the story of trips you booked or took, and {year} didn&apos;t have one. It happens: some years are for staying put.</>}
          </p>
          <div className="mt-8 flex flex-wrap gap-2">
            <Link
              href={`/?idea=${encodeURIComponent(thisYear ? "A trip before the year is out: " : `My first trip of ${new Date().getFullYear() + 1}: `)}`}
              className="tap inline-flex h-12 items-center justify-center rounded-full bg-accent px-6 text-[15px] font-semibold text-accent-ink shadow-[0_1px_0_rgb(255_255_255/0.25)_inset,0_6px_14px_-8px_var(--accent)] hover:bg-accent-deep active:scale-[0.96]"
            >
              Plan a trip
            </Link>
            <Link href="/trips" className="tap inline-flex h-12 items-center justify-center rounded-full border border-line-strong px-6 text-[15px] font-semibold text-ink hover:bg-sunken">
              Your trips
            </Link>
          </div>
          {years.length > 0 ? (
            <nav aria-label="Earlier years" className="mt-10 border-t border-line pt-6">
              <p className="eyebrow">Earlier years</p>
              <ul className="mt-3 flex flex-wrap gap-2">
                {years.map((y) => (
                  <li key={y}>
                    <Button variant="outline" onClick={() => onYear(y)} className="tnum" data-testid="wrapped-year">See {y}</Button>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
        </div>
      </div>
    </main>
  );
}

/** /wrapped: the signed-in traveler's year, fetched; `?year=` picks the year. */
export function WrappedApp({ initialYear }: { initialYear: number | null }) {
  const router = useRouter();
  const [now] = useState(() => new Date().getFullYear());
  // `?year=` decides at once; without it the year waits for the list of trips (see defaultYear).
  const asked = initialYear != null && defaultYear(initialYear, now, []) === initialYear ? initialYear : null;
  const [year, setYear] = useState<number | null>(asked);
  const [state, setState] = useState<WrappedState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [years, setYears] = useState<number[]>([]);
  const [handle, setHandle] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void myProfile().then((r) => { if (alive && r.ok) setHandle(r.data.handle); });
    void fetch("/api/trips", { cache: "no-store", credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: unknown) => {
        const raw = body && typeof body === "object" && Array.isArray((body as { trips?: unknown }).trips) ? (body as { trips: unknown[] }).trips : [];
        const trips = raw.map((t) => {
          const o = (t ?? {}) as { status?: unknown; dates?: { start?: unknown } };
          return { status: String(o.status ?? ""), dates: { start: typeof o.dates?.start === "string" ? o.dates.start : null } };
        });
        if (!alive) return;
        const found = yearsWithTrips(trips, now);
        setYears(found);
        setYear((y) => y ?? defaultYear(null, now, found));
      })
      .catch(() => { if (alive) setYear((y) => y ?? now); });
    return () => { alive = false; };
  }, [now]);

  useEffect(() => {
    if (year == null) return;
    let alive = true;
    setState({ kind: "loading" });
    void (async () => {
      try {
        const res = await fetch(`/api/me/wrapped?year=${year}`, { cache: "no-store", credentials: "same-origin" });
        if (!alive) return;
        if (res.status === 401) { router.replace(`/login?next=${encodeURIComponent(`/wrapped?year=${year}`)}`); return; }
        const wrapped = res.ok ? parseWrapped(await res.json()) : null;
        if (alive) setState(wrapped ? { kind: "ready", wrapped } : { kind: "error" });
      } catch {
        if (alive) setState({ kind: "error" });
      }
    })();
    return () => { alive = false; };
  }, [year, attempt, router]);

  const onYear = useCallback((y: number) => {
    setYear(y);
    router.replace(`/wrapped?year=${y}`, { scroll: false });
  }, [router]);

  return <WrappedView state={year == null ? { kind: "loading" } : state} year={year ?? now} years={years} handle={handle} onYear={onYear} onRetry={() => setAttempt((a) => a + 1)} closeHref="/" />;
}
