"use client";

import type { Dossier } from "@trip/protocol";
import { ArrowRight, UtensilsCrossed } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { dualMoney } from "@/lib/money";
import { dossierMap, readDossier } from "@/lib/dossier";
import { dateRange, dayColor, isLockedStatus, plural, shortDate, shortTitle, tripStatus, weekday } from "@/lib/format";
import { journeyMode, partySize } from "@/lib/travel";
import { DayTimeline, mealPhotos } from "../cards/DayPlanCard";
import type { Highlight } from "../studio/context";
import { MapPanel } from "../studio/MapPanel";
import { Mark } from "../ui/Logo";
import { MoneyProvider } from "../ui/Money";
import { Photo } from "../ui/Photo";
import { BookedMark, FlightSummary, StaySummary } from "./DossierView";

/** The public, read-only telling of a locked trip: a cover, the shape, then one chapter per day. */
export function Storyboard({ dossier, mapMode = "auto", showCover = true, showClosing = true, embedded = false }: {
  dossier: Dossier; mapMode?: "auto" | "static";
  /** The public trip page draws its own cover and cost card around the plan, and turns these two off. */
  showCover?: boolean; showClosing?: boolean;
  /** Inside a page that has its own main landmark: the plan is a section of it, not a second main. */
  embedded?: boolean;
}) {
  const Main = embedded ? "div" : "main";
  const model = useMemo(() => readDossier(dossier), [dossier]);
  const features = useMemo(() => dossierMap(model), [model]);
  const [highlight, setHighlight] = useState<Highlight>({});
  const b = dossier.brief;
  const people = b.travelers.adults + b.travelers.children;
  const cover = model.stays.flatMap((s) => s.photos)[0] ?? null;
  const nightsFor = (baseId: string) => model.route?.bases.find((x) => x.id === baseId)?.nights ?? null;
  const stayFor = (baseId: string) => model.stays.find((s) => s.baseId === baseId) ?? null;
  const journey = model.flights ? journeyMode(model.flights) : null;
  const photoFor = useMemo(() => mealPhotos(model.dining), [model.dining]);

  // The public page knows only that something is booked: never a code, a name or a price paid.
  const isBooked = (slotId: string) => (dossier.bookings ?? []).some((r) => r.status === "attached" && r.slotId === slotId && r.itemId == null);
  const status = dossier.status && isLockedStatus(dossier.status) && dossier.status !== "ready" ? tripStatus(dossier.status).label : null;

  const total = dualMoney(dossier.budget.total, dossier.budget.currency, dossier.budget.display);

  return (
    <MoneyProvider base={dossier.budget.currency} display={dossier.budget.display}>
    <div data-testid="storyboard">
      {showCover ? <header className="relative isolate flex min-h-[min(78dvh,760px)] flex-col justify-between overflow-hidden text-white">
        <Photo src={cover} alt="" seed={dossier.title} kind="trip" bare eager className="absolute inset-0 -z-10" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-black/80 via-black/25 to-black/35" aria-hidden />
        <div className="mx-auto flex w-full max-w-[1080px] items-center justify-between px-5 py-5 desk:px-8">
          <span className="inline-flex items-center gap-2 font-display text-[21px]"><Mark size={24} className="[&>path]:stroke-white" />Trip Studio</span>
          <span className="rounded-full bg-white/15 px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.14em] backdrop-blur-sm" data-testid="share-status" data-status={dossier.status ?? "ready"}>Shared plan · v{dossier.version}{status ? ` · ${status}` : ""}</span>
        </div>
        <div className="mx-auto w-full max-w-[1080px] px-5 pb-10 desk:px-8 desk:pb-14">
          <p className="font-mono text-[12px] uppercase tracking-[0.18em] opacity-80">{[dateRange(b.dates.start, b.dates.end), people === 1 ? "Solo" : plural(people, "traveler"), plural(model.days.length, "day")].filter(Boolean).join(" · ")}</p>
          <h1 className="mt-3 font-display text-[64px] leading-[0.94] tracking-[-0.02em] desk:text-[124px]" data-testid="share-title">{shortTitle(dossier.title, dateRange(b.dates.start, b.dates.end))}</h1>
          {model.route ? (
            <ol className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 text-[15px]">
              {model.route.bases.map((base, i) => (
                <li key={base.id} className="flex items-center gap-3">
                  {i > 0 ? <ArrowRight size={15} className="opacity-70" aria-hidden /> : null}
                  <span className="rounded-full border border-white/40 px-3.5 py-1.5 backdrop-blur-sm"><b className="font-semibold">{base.name}</b> <span className="opacity-75">{plural(base.nights, "night")}</span></span>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      </header> : null}

      <Main className="mx-auto max-w-[1080px] px-5 desk:px-8">
        {model.route ? (
          <section className="grid gap-6 border-b border-line py-10 desk:grid-cols-[1fr_1.1fr] desk:py-14" aria-label="The shape of the trip">
            <div>
              <div className="eyebrow mb-3">The shape</div>
              <p className="font-display text-[30px] leading-[1.15] desk:text-[38px]">{model.route.bases.map((x) => x.why).join(" ")}</p>
              <p className="mt-4 text-[15px] leading-relaxed text-ink-2">{model.route.seasonNote}</p>
              <ul className="mt-4 flex flex-wrap gap-2">
                {model.route.highlights.map((h) => <li key={h} className="rounded-full bg-sunken px-3 py-1.5 text-[13px] font-medium text-ink-2">{h}</li>)}
              </ul>
            </div>
            <MapPanel features={features} highlight={highlight} onHighlight={setHighlight} mode={mapMode} className="h-[300px] rounded-[24px] border border-line desk:h-[400px]" />
          </section>
        ) : null}

        <section className="py-10 desk:py-14" aria-label="Day by day">
          <div className="eyebrow mb-6">Day by day</div>
          <ol className="space-y-12 desk:space-y-16">
            {model.days.map((day) => {
              const food = model.dining.filter((d) => d.dayIndex === day.index);
              const prev = model.days.find((d) => d.index === day.index - 1);
              const stay = !prev || prev.baseId !== day.baseId ? stayFor(day.baseId) : null;
              return (
                <li key={day.index} className="grid gap-5 desk:grid-cols-[200px_1fr] desk:gap-10" onMouseEnter={() => setHighlight({ dayIndex: day.index })} onMouseLeave={() => setHighlight({})} data-day={day.index}>
                  <div className="flex items-end gap-4 desk:block">
                    <div className="font-display text-[96px] leading-[0.8] desk:text-[150px]" style={{ color: dayColor(day.index) }}>{day.index + 1}</div>
                    <div className="eyebrow pb-1 desk:mt-4">{weekday(day.date)} · {shortDate(day.date)}</div>
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-display text-[36px] leading-[1.05] desk:text-[46px]">{day.title}</h2>
                    <p className="mt-2.5 max-w-[60ch] text-[16px] leading-relaxed text-ink-2">{day.summary}</p>
                    {stay ? (
                      <div className="mt-5 flex items-center gap-3.5 rounded-2xl border border-line bg-surface p-2.5 pr-4">
                        <Photo src={stay.photos[0]} alt="" seed={stay.name} kind="stay" className="size-16 shrink-0 rounded-xl" iconSize={20} />
                        <div className="min-w-0 leading-snug"><div className="flex flex-wrap items-center gap-2"><span className="eyebrow">Staying at</span>{isBooked(`stay:${stay.baseId}`) ? <BookedMark className="!px-2 !py-0.5 !text-[10.5px]" /> : null}</div><div className="truncate text-[15px] font-semibold">{stay.name}</div><div className="truncate text-[13px] text-ink-3">{stay.area}{nightsFor(stay.baseId) ? ` · ${plural(nightsFor(stay.baseId) ?? 0, "night")}` : ""}</div></div>
                      </div>
                    ) : null}
                    <div className="mt-6 max-w-[62ch]"><DayTimeline day={day} journey={journey} photoFor={photoFor} /></div>
                    {food.length > 0 ? (
                      <ul className="mt-5 flex flex-wrap gap-2">
                        {food.map((f) => <li key={f.id} className="inline-flex items-center gap-1.5 rounded-full bg-sunken px-3 py-1.5 text-[13px] text-ink-2"><UtensilsCrossed size={12} aria-hidden /><b className="font-semibold text-ink">{f.name}</b>{f.dish ? <span className="font-display text-[15px] italic">{f.dish}</span> : null}</li>)}
                      </ul>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        {model.flights || model.stays.length > 0 ? (
          <section className="space-y-5 border-t border-line py-10 desk:py-14" aria-label={journey && journey !== "flight" ? "Getting there and stays" : "Flights and stays"}>
            <div className="eyebrow">Getting there and sleeping</div>
            {model.flights ? <FlightSummary flights={model.flights} tripStart={b.dates.start} booked={isBooked("flights")} people={partySize(b)} /> : null}
            <div className="grid gap-5 desk:grid-cols-2">{model.stays.map((s) => <StaySummary key={`${s.baseId}-${s.name}`} stay={{ ...s, bookingUrl: null }} nights={nightsFor(s.baseId)} booked={isBooked(`stay:${s.baseId}`)} />)}</div>
          </section>
        ) : null}

        {showClosing ? <section className="flex flex-col items-start justify-between gap-6 border-t border-line py-10 desk:flex-row desk:items-end desk:py-14">
          <div>
            <div className="eyebrow mb-2">All in</div>
            <div className="font-display text-[64px] leading-none tnum desk:text-[84px]" data-testid="share-total">{total.primary}</div>
            {total.secondary ? <p className="mt-1 text-[14px] tnum text-ink-2" data-money-base>{total.secondary}</p> : null}
            <p className="mt-2 text-[14px] text-ink-3">{dossier.budget.lines.map((l) => l.label.split(" · ")[0]).filter((v, i, a) => a.indexOf(v) === i).join(" · ")}</p>
          </div>
          <Link href="/" className="inline-flex h-12 items-center gap-2 rounded-full bg-accent px-6 text-[15px] font-semibold text-accent-ink transition-transform duration-100 hover:bg-accent-deep active:scale-[0.96]">Plan your own in five minutes <ArrowRight size={16} aria-hidden /></Link>
        </section> : null}
      </Main>
    </div>
    </MoneyProvider>
  );
}
