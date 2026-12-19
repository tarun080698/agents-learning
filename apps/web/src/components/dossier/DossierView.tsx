"use client";

import type { Action, Dossier, FlightData, StayData } from "@trip/protocol";
import { Archive, ArrowLeft, ArrowRight, BedDouble, CalendarDays, CalendarPlus, Check, DoorOpen, ExternalLink, Footprints, Link2, Luggage, MapPin, Moon, Repeat, Send, Star, Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { flightHeadline, flightNote, leaveNote, leavesDaysBefore, splitStayFacts } from "@/lib/cards";
import { cn } from "@/lib/cn";
import { dossierMap, readDossier, type DossierModel } from "@/lib/dossier";
import { useHydrated } from "@/lib/useHydrated";
import { bookingLine, dateRange, dayColor, dayOffset, hours, isLockedStatus, localTime, plural, shortDate, shortTitle, statusLabel, tripStatus, weekday } from "@/lib/format";
import { doorToDoor, journeyMode, legEnds, modeOf, operatorOf, partySize, priceUnit, type TravelMode } from "@/lib/travel";
import { DayTimeline, mealPhotos } from "../cards/DayPlanCard";
import { ChecklistRows, DiningList, DishesToTry } from "../cards/DetailCards";
import { BudgetTable } from "../cards/ReviewCard";
import type { Highlight } from "../studio/context";
import { MapPanel } from "../studio/MapPanel";
import { Freshness, Pill } from "../ui/Bits";
import { Logo } from "../ui/Logo";
import { Money, MoneyProvider, useMoney } from "../ui/Money";
import { Photo } from "../ui/Photo";
import { RateRangeLine } from "../ui/RateRange";
import { ModeIcon } from "../ui/Travel";
import { useToast } from "../ui/Toast";
import { BookingPanel, type BookingNotice } from "./BookingPanel";
import { UpdatesList } from "./Updates";

/** "· ≈ $78" after a converted price and its unit; nothing when prices show in the trip's own currency. */
function BaseAmount({ amount, currency }: { amount: number; currency: string }) {
  const d = useMoney().dual(amount, currency);
  return d.secondary ? <span className="whitespace-nowrap text-[12.5px] tnum text-ink-3" data-money-base>· {d.secondary}</span> : null;
}

/** The tab that holds the stays is named for how the traveler gets there. */
export const staysTabLabel = (mode: TravelMode | null): string => (mode && mode !== "flight" ? "Stays & getting there" : "Stays & flights");

const TABS = [
  ["itinerary", "Itinerary"], ["stays", "Stays & flights"], ["dining", "Dining"], ["checklist", "Checklist"],
  ["budget", "Budget"], ["booking", "Booking"], ["updates", "Updates"], ["packing", "Packing"], ["taxi", "Taxi sheet"],
] as const;
type TabId = (typeof TABS)[number][0];

/** What the owner's page can do. The public share page and plain previews leave it out and stay read-only. */
export interface DossierLive {
  /** Sends an action and refreshes the dossier; resolves false when it was refused (already explained in a toast). */
  act: (action: Action) => Promise<boolean>;
  /** Where a confirmation file is uploaded. */
  uploadUrl: string;
  /** "Check now": runs the Trip Monitor and refreshes the list. */
  checkNow: () => Promise<void>;
  /** A confirmation is being read. */
  pending: boolean;
  /** "I couldn't place that confirmation" notices from the trip's feed. */
  notices: BookingNotice[];
  /** The agents are simulated. */
  demo: boolean;
  /** After "I'm back" was accepted: on to the three questions. */
  onReturned: () => void;
  /** After the trip was archived. */
  onArchived: () => void;
  /** Where "Post this trip" goes; left out when the trip cannot be posted. */
  postHref?: string;
  /** Under the header actions (price badge, Koolee, checkout), and at the top of the Booking tab (partner links). */
  headerExtras?: ReactNode;
  bookingExtras?: ReactNode;
  /** Extra buttons in the header's action row ("Save offline"). */
  actions?: ReactNode;
}

/** A small "Booked" mark: text plus colour, nothing about the booking itself. */
export function BookedMark({ className }: { className?: string }) {
  return <Pill tone="ok" className={cn("!py-[3px] !text-[11.5px]", className)}><Check size={11} strokeWidth={3} aria-hidden />Booked</Pill>;
}

/** "flights", "train", "drive": the word for the way there, in sentences. */
const JOURNEY_NOUN: Record<TravelMode, string> = { flight: "flight", train: "train", coach: "coach", drive: "drive", ferry: "ferry" };

/**
 * How the traveler gets there and back, whatever the way: airports and stops for a flight; operator, stations and
 * times for a train, a coach or a ferry; distance in hours and one price for the car for a drive.
 */
export function FlightSummary({ flights, tripStart = null, booked = false, people = 1 }: { flights: FlightData; /** The trip's first day: an outbound journey that leaves before it says so. */ tripStart?: string | null; booked?: boolean; /** Everyone travelling: a car is priced once for all of them. */ people?: number }) {
  const mode = journeyMode(flights);
  const early = mode === "drive" ? null : leaveNote(leavesDaysBefore(flights.outbound.departLocal, tripStart));
  const door = doorToDoor(flights);
  const runs = mode !== "flight" && mode !== "drive" ? flights.outbound.frequencyNote?.trim() || null : null;
  const leg = (label: string, l: FlightData["outbound"]) => {
    const plus = dayOffset(l.departLocal, l.arriveLocal);
    const kind = modeOf(l);
    const ends = legEnds(l);
    const air = kind === "flight";
    const facts = kind === "drive"
      ? [hours(l.durationHours) ? `${hours(l.durationHours)} at the wheel` : null, "leave when it suits you"]
      : [
          l.departLocal ? `${shortDate(l.departLocal)} ${localTime(l.departLocal)}` : null, l.arriveLocal ? `arrives ${localTime(l.arriveLocal)}${plus > 0 ? ` (+${plus})` : ""}` : null, hours(l.durationHours),
          // Stops belong to a flight; a train or a coach is described by who runs it.
          air ? (l.stops === 0 ? "nonstop" : `${plural(l.stops, "stop")}${l.via.length ? ` via ${l.via.join(", ")}` : ""}`) : null, operatorOf(l),
        ];
    return (
      <div className="grid grid-cols-[52px_1fr] items-center gap-3 py-3" data-leg={label.toLowerCase()} data-mode={kind}>
        <span className="eyebrow">{label}</span>
        <div className="min-w-0">
          <div className={cn("flex items-center gap-3", air ? "font-mono" : "flex-wrap gap-y-1 font-display")}>
            <span className={cn("font-medium", air ? "text-[22px]" : "text-[21px] leading-tight")}>{ends.from}</span>
            <span className={cn("relative h-px min-w-8 flex-1 bg-line-strong", air ? "max-w-[160px]" : "max-w-[110px]")}><ModeIcon mode={kind} size={13} className={cn("absolute left-1/2 top-1/2 box-content -translate-x-1/2 -translate-y-1/2 bg-surface px-1 text-ink-2", air && "rotate-45")} /></span>
            <span className={cn("font-medium", air ? "text-[22px]" : "text-[21px] leading-tight")}>{ends.to}</span>
            {l.overnight ? <Pill tone="info" className="!py-[3px] font-sans !text-[11px]"><Moon size={10} aria-hidden />Overnight</Pill> : null}
          </div>
          <div className="mt-0.5 text-[13px] text-ink-2">{facts.filter(Boolean).join(" · ")}</div>
        </div>
      </div>
    );
  };
  return (
    <div className="rounded-[22px] border border-line bg-surface p-5 shadow-card" data-testid="journey-summary" data-mode={mode}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-display text-[26px] leading-tight">
          {mode !== "flight" ? <span className="grid size-8 place-items-center rounded-full bg-sunken text-ink-2" aria-hidden><ModeIcon mode={mode} size={16} /></span> : null}
          {flightHeadline(flights)}{booked ? <span className="inline-flex font-sans" data-booked-mark="flights"><BookedMark /></span> : null}
        </h3>
        <span className="flex flex-wrap items-center gap-2"><Money amount={flights.price.amount} currency={flights.price.currency} secondary="inline" className="font-display text-[26px] tnum" />{mode !== "flight" ? <span className="text-[12.5px] text-ink-3">{priceUnit(flights, people)}</span> : null}<Freshness freshness={flights.price.freshness} at={flights.price.checkedAt} /></span>
      </div>
      {flightNote(flights) ? <p className="mt-1.5 max-w-[70ch] text-[13.5px] leading-snug text-ink-2">{flightNote(flights)}</p> : null}
      {early ? <p className="mt-2"><Pill tone="info" className="!text-[11.5px]">{early}: the outbound {JOURNEY_NOUN[mode]} departs {shortDate(flights.outbound.departLocal)}</Pill></p> : null}
      <div className="mt-1 divide-y divide-line">{leg("Out", flights.outbound)}{leg("Back", flights.inbound)}</div>
      {runs || door || flights.partyNote ? (
        <ul className="mt-1 space-y-1.5 border-t border-line pt-3 text-[13px] leading-snug text-ink-2">
          {runs ? <li className="flex items-start gap-1.5"><Repeat size={13} className="mt-[3px] shrink-0 text-ink-3" aria-hidden /><span>{runs}</span></li> : null}
          {door ? <li className="flex items-start gap-1.5" data-testid="door-to-door"><DoorOpen size={13} className="mt-[3px] shrink-0 text-ink-3" aria-hidden /><span><b className="font-semibold text-ink tnum">{door}</b>, each way</span></li> : null}
          {flights.partyNote ? <li className="flex items-start gap-1.5"><Users size={13} className="mt-[3px] shrink-0 text-ink-3" aria-hidden /><span>{flights.partyNote}</span></li> : null}
        </ul>
      ) : null}
      {flights.baggageNote ? <p className="mt-1 flex items-center gap-1.5 text-[13px] text-ink-3"><Luggage size={13} aria-hidden />{flights.baggageNote}</p> : null}
    </div>
  );
}

export function StaySummary({ stay, nights, booked = false }: { stay: StayData; nights: number | null; booked?: boolean }) {
  const { facts, range } = splitStayFacts(stay.facts);
  return (
    <article className="overflow-hidden rounded-[22px] border border-line bg-surface shadow-card">
      <Photo src={stay.photos[0]} alt="" seed={`${stay.name} ${stay.area}`} kind="stay" className="aspect-[16/9]" />
      <div className="p-5">
        <div className="mb-1 flex flex-wrap items-center gap-2"><span className="eyebrow">{nights != null ? plural(nights, "night") : "Stay"}</span>{booked ? <span data-booked-mark={`stay:${stay.baseId}`}><BookedMark /></span> : null}</div>
        <h3 className="font-display text-[26px] leading-tight">{stay.name}</h3>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px] text-ink-2">
          <span className="inline-flex items-center gap-1"><MapPin size={13} aria-hidden />{stay.area}</span>
          {stay.rating != null ? <span className="inline-flex items-center gap-1"><Star size={12} className="fill-warn text-warn" aria-hidden />{stay.rating.toFixed(1)}</span> : null}
          {stay.walkMinToCenter != null ? <span className="inline-flex items-center gap-1"><Footprints size={13} aria-hidden />{stay.walkMinToCenter} min walk to the center</span> : null}
        </div>
        {facts.length > 0 ? <p className="mt-2 text-[13px] text-ink-3">{facts.join(" · ")}</p> : null}
        {range ? <RateRangeLine range={range} currency={stay.price.currency} className="mt-2 !text-[12.5px]" /> : null}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Money amount={stay.price.amount} currency={stay.price.currency} className="font-display text-[24px] tnum" /><span className="text-[12.5px] text-ink-3">{stay.price.basis === "per_night" ? "/ night" : "total"}</span><BaseAmount amount={stay.price.amount} currency={stay.price.currency} />
          <Freshness freshness={stay.price.freshness} at={stay.price.checkedAt} />
          {stay.bookingUrl ? <a href={stay.bookingUrl} target="_blank" rel="noreferrer noopener" className="tap ml-auto inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-semibold text-paper">Book <ExternalLink size={12} aria-hidden /></a> : null}
        </div>
      </div>
    </article>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-[22px] border border-dashed border-line-strong p-8 text-center text-ink-3">{children}</p>;
}

export function ItineraryDays({ model, onHover }: { model: DossierModel; onHover?: (h: Highlight) => void }) {
  const photoFor = useMemo(() => mealPhotos(model.dining), [model.dining]);
  const journey = model.flights ? journeyMode(model.flights) : null;
  if (model.days.length === 0) return <Empty>No day plans in this version.</Empty>;
  return (
    <ol className="space-y-4">
      {model.days.map((day) => (
        <li key={day.index} className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-5" onMouseEnter={() => onHover?.({ dayIndex: day.index })} onMouseLeave={() => onHover?.({})} data-day={day.index}>
          <div className="mb-3.5 flex items-center gap-3.5">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl text-day-ink" style={{ background: dayColor(day.index) }}>
              <span className="font-mono text-[9px] font-medium uppercase leading-none tracking-wider">{weekday(day.date)}</span>
              <span className="font-display text-[23px] leading-none">{day.index + 1}</span>
            </span>
            <div className="min-w-0">
              <div className="eyebrow">{shortDate(day.date)}</div>
              <h3 className="font-display text-[25px] leading-tight">{day.title}</h3>
            </div>
          </div>
          <p className="mb-4 text-[14px] leading-relaxed text-ink-2">{day.summary}</p>
          <DayTimeline day={day} journey={journey} photoFor={photoFor} />
        </li>
      ))}
    </ol>
  );
}

export function DossierView({ dossier, backHref, icsHref, sharePath, mapMode = "auto", live }: {
  dossier: Dossier; backHref: string; icsHref: string | null; sharePath: string | null; mapMode?: "auto" | "static"; live?: DossierLive;
}) {
  const model = useMemo(() => readDossier(dossier), [dossier]);
  const features = useMemo(() => dossierMap(model), [model]);
  const pathname = usePathname();
  const params = useSearchParams();
  const toast = useToast();
  const hydrated = useHydrated();
  const fromUrl = params.get("tab");
  const [tab, setTab] = useState<TabId>(TABS.some(([id]) => id === fromUrl) ? (fromUrl as TabId) : "itinerary");
  const [highlight, setHighlight] = useState<Highlight>({});
  const [packed, setPacked] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);
  const [working, setWorking] = useState<"back" | "archive" | "restore" | null>(null);

  useEffect(() => {
    try { const raw = localStorage.getItem(`packed:${dossier.tripId}`); if (raw) setPacked(JSON.parse(raw) as Record<string, boolean>); } catch { /* optional */ }
  }, [dossier.tripId]);
  const togglePacked = (item: string) => setPacked((p) => {
    const next = { ...p, [item]: !p[item] };
    try { localStorage.setItem(`packed:${dossier.tripId}`, JSON.stringify(next)); } catch { /* optional */ }
    return next;
  });

  // On a phone the tab strip scrolls sideways: the open tab must not be left out of sight.
  useEffect(() => {
    const el = document.getElementById(`tab-${tab}`);
    const strip = el?.closest<HTMLElement>("[data-tab-strip]");
    if (!el || !strip) return;
    const left = el.offsetLeft - 12;
    const right = el.offsetLeft + el.offsetWidth + 12;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
  }, [tab]);

  const select = (id: TabId) => {
    setTab(id);
    const q = new URLSearchParams(params.toString());
    q.set("tab", id);
    // history.replaceState is synchronous (router.replace is a transition): a reload right after lands on this tab
    window.history.replaceState(null, "", `${pathname}?${q.toString()}`);
  };
  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    if (next) { select(next[0]); document.getElementById(`tab-${next[0]}`)?.focus(); }
  };
  const copy = async () => {
    if (!sharePath) return;
    const url = `${window.location.origin}${sharePath}`;
    try { await navigator.clipboard.writeText(url); setCopied(true); toast.ok("Share link copied"); setTimeout(() => setCopied(false), 2000); }
    catch { window.prompt("Copy the share link", url); }
  };

  const b = dossier.brief;
  const people = b.travelers.adults + b.travelers.children;
  const nightsFor = (baseId: string) => model.route?.bases.find((x) => x.id === baseId)?.nights ?? null;
  const journey = model.flights ? journeyMode(model.flights) : null;
  const tabLabel = (id: TabId, label: string): string => (id === "stays" ? staysTabLabel(journey) : label);

  const status = dossier.status ?? "ready";
  const locked = isLockedStatus(status);
  const archived = status === "archived";
  const tone = tripStatus(status).tone;
  const booking = bookingLine(dossier.bookingProgress);
  const bookings = dossier.bookings ?? [];
  const isBooked = (slotId: string) => bookings.some((r) => r.status === "attached" && r.slotId === slotId && r.itemId == null);
  const canReturn = live != null && dossier.debrief?.available === true && !dossier.debrief.done;
  const noop = async (): Promise<boolean> => false;

  const imBack = async () => {
    if (!live || working) return;
    setWorking("back");
    const ok = await live.act({ type: "debrief_start" });
    setWorking(null);
    if (ok) live.onReturned();
  };
  const archive = async (on: boolean) => {
    if (!live || working) return;
    setWorking(on ? "archive" : "restore");
    const ok = await live.act({ type: "archive", archived: on });
    setWorking(null);
    if (ok && on) live.onArchived();
  };

  return (
    <MoneyProvider base={dossier.budget.currency} display={dossier.budget.display}>
    <div className="min-h-dvh" data-testid="dossier" data-hydrated={hydrated}>
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-[1180px] items-center justify-between px-4 py-3 desk:px-8">
          <Logo />
          <Link href={backHref} className="tap inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13.5px] font-semibold text-ink-2 hover:bg-sunken hover:text-ink"><ArrowLeft size={15} aria-hidden />Back to the Studio</Link>
        </div>
        <div className="mx-auto max-w-[1180px] px-4 pb-6 pt-6 desk:px-8 desk:pb-8 desk:pt-10">
          {archived ? (
            <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] leading-snug text-ink-2" data-testid="archived-banner">
              <Archive size={16} className="shrink-0 text-ink-3" aria-hidden />
              <p className="min-w-0 flex-1"><b className="font-semibold text-ink">This trip is archived.</b> It is read-only until you restore it.</p>
              {live ? <button type="button" onClick={() => void archive(false)} disabled={working != null} className="inline-flex h-11 items-center rounded-full bg-ink px-4 text-[13.5px] font-semibold text-paper active:scale-[0.96] disabled:opacity-45 desk:h-9" data-testid="restore">Restore</button> : null}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex" data-testid="dossier-status" data-status={status}><Pill tone={tone}>{locked ? <Check size={12} aria-hidden /> : null}{statusLabel(status, dossier.version)}</Pill></span>
            {booking ? <span className="text-[12.5px] font-semibold text-ink-2 tnum" data-testid="dossier-booking">{booking}</span> : null}
            {dossier.lockedAt ? <span className="text-[12.5px] text-ink-3">Locked {shortDate(dossier.lockedAt)}</span> : null}
          </div>
          <h1 className="mt-3 font-display text-[52px] leading-[0.98] tracking-[-0.02em] desk:text-[84px]" data-testid="dossier-title">{shortTitle(dossier.title, dateRange(b.dates.start, b.dates.end))}</h1>
          <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px] text-ink-2">
            <span className="inline-flex items-center gap-1.5"><CalendarDays size={15} aria-hidden />{dateRange(b.dates.start, b.dates.end) || "Dates to confirm"}</span>
            <span>{people === 1 ? "Solo" : plural(people, "traveler")}</span>
            {model.route ? <span className="inline-flex items-center gap-1.5"><BedDouble size={15} aria-hidden />{model.route.bases.map((x) => `${x.name} ${x.nights}N`).join(" → ")}</span> : null}
            <Money amount={dossier.budget.total} currency={dossier.budget.currency} secondary="inline" className="font-semibold text-ink tnum" />
            {dossier.budget.unpricedCount ? <span data-testid="dossier-unpriced">plus {dossier.budget.unpricedCount} {dossier.budget.unpricedCount === 1 ? "ticket" : "tickets"} not priced</span> : null}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            {icsHref ? <a href={icsHref} download className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-5 text-[14.5px] font-semibold text-accent-ink transition-transform duration-100 hover:bg-accent-deep active:scale-[0.96]" data-testid="download-ics"><CalendarPlus size={16} aria-hidden />Download calendar (.ics)</a> : null}
            {sharePath ? <button type="button" onClick={() => void copy()} className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong px-4 text-[14px] font-semibold hover:bg-sunken active:scale-[0.96]" data-testid="copy-share">{copied ? <Check size={15} aria-hidden /> : <Link2 size={15} aria-hidden />}{copied ? "Copied" : "Copy share link"}</button> : null}
            {live?.postHref && !archived ? <Link href={live.postHref} className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong px-4 text-[14px] font-semibold hover:bg-sunken active:scale-[0.96]" data-testid="post-trip"><Send size={15} aria-hidden />Post this trip</Link> : null}
            {live?.actions && !archived ? live.actions : null}
            {canReturn && !archived ? <button type="button" onClick={() => void imBack()} disabled={working != null} className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong px-4 text-[14px] font-semibold hover:bg-sunken active:scale-[0.96] disabled:opacity-45" title="Back from the trip? Three quick questions about how it went" data-testid="im-back">I&apos;m back</button> : null}
            {live && !archived ? <button type="button" onClick={() => void archive(true)} disabled={working != null} className="inline-flex h-11 items-center gap-2 rounded-full px-3.5 text-[14px] font-semibold text-ink-2 hover:bg-sunken hover:text-ink active:scale-[0.96] disabled:opacity-45" title="Takes the trip out of your list. You can restore it from its link" data-testid="archive-trip"><Archive size={15} aria-hidden />Archive trip</button> : null}
          </div>
          {live?.headerExtras && !archived ? <div className="mt-5">{live.headerExtras}</div> : null}
        </div>
        <div className="relative mx-auto max-w-[1180px] overflow-x-auto px-2 no-scrollbar desk:px-6" data-tab-strip>
          <div role="tablist" aria-label="Dossier sections" className="flex min-w-max gap-1">
            {TABS.map(([id, label], i) => (
              <button
                key={id} id={`tab-${id}`} role="tab" type="button" aria-selected={tab === id} aria-controls={`panel-${id}`} tabIndex={tab === id ? 0 : -1}
                onClick={() => select(id)} onKeyDown={(e) => onTabKey(e, i)}
                className={cn("relative h-11 whitespace-nowrap px-3.5 text-[14px] font-semibold transition-colors", tab === id ? "text-ink" : "text-ink-3 hover:text-ink")}
              >
                {tabLabel(id, label)}
                <span className={cn("absolute inset-x-3 bottom-0 h-[3px] rounded-t-full bg-accent transition-opacity duration-150", tab === id ? "opacity-100" : "opacity-0")} aria-hidden />
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1180px] px-4 py-6 desk:px-8 desk:py-8">
      <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`}>
        <h2 className="sr-only">{TABS.find(([id]) => id === tab)?.[1] ?? "Dossier"}</h2>
        {tab === "itinerary" ? (
          <div className="grid gap-6 desk:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
            <ItineraryDays model={model} onHover={setHighlight} />
            <div className="order-first desk:order-none">
              <MapPanel features={features} highlight={highlight} onHighlight={setHighlight} mode={mapMode} className="h-[260px] rounded-[22px] border border-line desk:sticky desk:top-6 desk:h-[calc(100dvh-48px)] desk:max-h-[720px]" />
            </div>
          </div>
        ) : null}

        {tab === "stays" ? (
          <div className="space-y-5">
            {model.flights ? <FlightSummary flights={model.flights} tripStart={b.dates.start} booked={isBooked("flights")} people={partySize(b)} /> : <Empty>No flights in this plan.</Empty>}
            <div className="grid gap-5 desk:grid-cols-2">{model.stays.map((s) => <StaySummary key={`${s.baseId}-${s.name}`} stay={s} nights={nightsFor(s.baseId)} booked={isBooked(`stay:${s.baseId}`)} />)}</div>
          </div>
        ) : null}

        {tab === "dining" ? (model.dining.length > 0 ? <div className="max-w-[760px] rounded-[22px] border border-line bg-surface p-5 shadow-card"><DishesToTry dishes={model.dishes} picks={model.dining} className="mb-5" /><DiningList picks={model.dining} /></div> : <Empty>No dining picks in this plan.</Empty>) : null}

        {tab === "checklist" ? (model.logistics.length > 0 ? <div className="max-w-[820px] rounded-[22px] border border-line bg-surface p-5 shadow-card"><ChecklistRows items={model.logistics} /></div> : <Empty>Nothing to prepare.</Empty>) : null}

        {tab === "budget" ? <div className="max-w-[560px] rounded-[22px] border border-line bg-surface p-5 shadow-card"><BudgetTable budget={dossier.budget} /></div> : null}

        {tab === "booking" ? (
          <div className="max-w-[820px] space-y-6">
            {live?.bookingExtras && !archived ? live.bookingExtras : null}
            <div className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-5">
              <BookingPanel
                bookables={dossier.bookables ?? []} bookings={bookings} progress={dossier.bookingProgress} pending={live?.pending ?? false} notices={live?.notices}
                demo={live?.demo ?? false} readOnly={!live || archived} act={live?.act ?? noop} uploadUrl={live?.uploadUrl ?? ""}
              />
            </div>
            <div>
              <h3 className="eyebrow mb-2.5 px-1">Booking links</h3>
          {dossier.bookingLinks.length > 0 ? (
            <ul className="divide-y divide-line rounded-[22px] border border-line bg-surface px-5 shadow-card" data-testid="booking-links">
              {dossier.bookingLinks.map((l) => (
                <li key={`${l.slotId}-${l.url}`} className="flex flex-wrap items-center gap-3 py-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-semibold">{l.label}</div>
                    {l.deadline ? <div className="mt-0.5 text-[12.5px] text-warn">Book by {shortDate(l.deadline)}</div> : <div className="mt-0.5 text-[12.5px] text-ink-3">No deadline</div>}
                  </div>
                  <a href={l.url} target="_blank" rel="noreferrer noopener" className="tap inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-semibold text-paper">Open <ArrowRight size={13} aria-hidden /></a>
                </li>
              ))}
            </ul>
          ) : <Empty>Booking links appear here once there is something to book.</Empty>}
            </div>
          </div>
        ) : null}

        {tab === "updates" ? (
          <UpdatesList
            updates={dossier.updates ?? []} monitor={dossier.monitor ?? null} onCheckNow={live && !archived ? live.checkNow : undefined}
            offNote={status === "completed" ? "The trip is over, so there is nothing left to check." : !locked ? "Checks start once the plan is locked." : "Checks are switched off for this trip."}
          />
        ) : null}

        {tab === "packing" ? (
          dossier.packing.length > 0 ? (
            <ul className="grid max-w-[820px] gap-2 desk:grid-cols-2">
              {dossier.packing.map((item) => (
                <li key={item}>
                  <label className={cn("flex cursor-pointer items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3 transition-colors", packed[item] && "bg-sunken text-ink-3 line-through")}>
                    <input type="checkbox" checked={Boolean(packed[item])} onChange={() => togglePacked(item)} className="size-[18px] accent-[var(--accent)]" />
                    <span className="text-[14.5px]">{item}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : <Empty>No packing list for this trip.</Empty>
        ) : null}

        {tab === "taxi" ? (
          dossier.taxiSheet.length > 0 ? (
            <div>
              <p className="mb-4 max-w-[640px] text-[14px] text-ink-2">Show a card to your driver. Addresses are written the local way.</p>
              <ul className="grid gap-4 desk:grid-cols-2">
                {dossier.taxiSheet.map((t) => (
                  <li key={t.name} className="rounded-[22px] border border-line bg-surface p-5 shadow-card">
                    <div className="eyebrow mb-1.5">{t.name}</div>
                    <p className="text-[26px] font-semibold leading-snug" lang="und">{t.localAddress ?? t.address}</p>
                    {t.localAddress ? <p className="mt-2 text-[13.5px] text-ink-3">{t.address}</p> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : <Empty>No addresses yet.</Empty>
        ) : null}
      </div>
      </main>
    </div>
    </MoneyProvider>
  );
}
