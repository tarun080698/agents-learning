"use client";

import type { Card, CardPayload, FlightData, RouteData, StayData, TripOption } from "@trip/protocol";
import { ArrowRight, BedDouble, Check, Columns3, DoorOpen, Footprints, LayoutGrid, MapPin, Moon, Plane, Repeat, Route as RouteIcon, Sparkles, Star, SunMedium, Users, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { ROLE_LABEL, flightHeadline, flightNote, leaveNote, leavesDaysBefore, optionPhoto, optionSummary, optionsFor, slotById, splitStayFacts } from "@/lib/cards";
import { dayOffset, hours, localTime, plural, shortDate, weekday } from "@/lib/format";
import { MODE_LABEL, cityOf, doorToDoor, journeyMode, legEnds, modeOf, operatorOf, partySize, priceUnit, roadKm } from "@/lib/travel";
import { useCardKeys } from "@/lib/useCardKeys";
import { useEscape } from "@/lib/useEscape";
import { Freshness, SourcesDisclosure } from "../ui/Bits";
import { Button, Chip } from "../ui/Button";
import { Money, useMoney } from "../ui/Money";
import { RateRangeLine } from "../ui/RateRange";
import { SendButton, useSending } from "../ui/SendButton";

import { Photo } from "../ui/Photo";
import { MODE_ICON, ModeIcon } from "../ui/Travel";
import { VoteTally } from "../social/group/GroupContext";
import { useStudio } from "../studio/context";
import { CardShell, Collapsed } from "./Shell";

type Options = Extract<CardPayload, { type: "options" }>;
type Leg = FlightData["outbound"];

/* ------------------------------------------------------------------ visuals */
function RouteVisual({ data }: { data: RouteData }) {
  return (
    <div className="relative size-full">
      <Photo src={null} alt="" seed={`${data.name} ${data.bases.map((b) => b.name).join(" ")}`} kind="route" bare className="absolute inset-0" />
      <div className="absolute inset-0 bg-black/25" aria-hidden />
      <ol className="absolute inset-0 flex flex-col justify-center gap-2 p-3 text-white desk:gap-2.5 desk:p-4">
        {data.bases.map((b, i) => (
          <li key={b.id} className="relative flex items-center gap-2.5">
            {i < data.bases.length - 1 ? <span className="absolute left-[5px] top-[14px] h-[calc(100%+4px)] w-px bg-white/60 desk:h-[calc(100%+6px)]" aria-hidden /> : null}
            <span className="relative size-[11px] shrink-0 rounded-full border-2 border-white bg-white/20" aria-hidden />
            <span className="min-w-0 truncate font-display text-[17px] leading-none desk:text-[22px]">{b.name}</span>
            <span className="ml-auto shrink-0 rounded-full bg-white/20 px-1.5 py-0.5 font-mono text-[10px] backdrop-blur-sm">{b.nights}N</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function FlightVisual({ data }: { data: FlightData }) {
  const via = data.outbound.via.join(" · ");
  return (
    <div className="relative size-full">
      <Photo src={null} alt="" seed={`flight ${data.summary}`} kind="flight" bare className="absolute inset-0" />
      <div className="absolute inset-0 bg-black/20" aria-hidden />
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-3 text-white desk:flex-row desk:justify-between desk:gap-2 desk:p-4">
        <span className="font-mono text-[19px] font-medium tracking-wide desk:text-[26px]">{data.outbound.from}</span>
        <span className="relative hidden h-10 flex-1 desk:block" aria-hidden>
          <svg viewBox="0 0 100 40" className="absolute inset-0 size-full" preserveAspectRatio="none"><path d="M2 34 Q 50 -10 98 34" fill="none" stroke="white" strokeWidth="1.2" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" /></svg>
          <Plane size={16} className="absolute left-1/2 top-[5px] -translate-x-1/2 rotate-45" />
          {via ? <span className="absolute inset-x-0 bottom-0 text-center font-mono text-[9.5px] tracking-wider opacity-90">via {via}</span> : null}
        </span>
        <Plane size={13} className="rotate-[135deg] opacity-80 desk:hidden" aria-hidden />
        <span className="font-mono text-[19px] font-medium tracking-wide desk:text-[26px]">{data.outbound.to}</span>
      </div>
    </div>
  );
}

/** A train, a coach, the car or a ferry: two places and a line along the ground, never an arc and never airport codes. */
function GroundVisual({ data, names }: { data: FlightData; /** The two places as the card names them ("New York", "Boston"). */ names: { from: string; to: string } | null }) {
  const mode = journeyMode(data);
  // The picture says which two places; the stations are in the text beside it. A code we cannot name falls back to the station.
  const known = (code: string, station: string): string => { const c = cityOf(code); return c !== code ? c : station; };
  const st = legEnds(data.outbound);
  const ends = names ?? { from: known(data.outbound.from, st.from), to: known(data.outbound.to, st.to) };
  const short = (s: string): string => s.replace(/\s*\(.*\)\s*$/, "");
  return (
    <div className="relative size-full" data-mode={mode}>
      <Photo src={null} alt="" seed={`${mode} ${ends.from} ${ends.to}`} kind="route" bare className="absolute inset-0" />
      <div className="absolute inset-0 bg-black/30" aria-hidden />
      <div className="absolute inset-0 flex flex-col items-center justify-start gap-1.5 p-2.5 pt-11 text-center text-white desk:flex-row desk:justify-center desk:gap-2 desk:p-4">
        <span className="line-clamp-2 min-w-0 font-display text-[15px] leading-[1.05] desk:flex-1 desk:text-right desk:text-[19px]">{short(ends.from)}</span>
        <span className="relative hidden h-8 w-[30%] shrink-0 desk:block" aria-hidden>
          <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/80" />
          <span className="absolute left-0 top-1/2 size-[7px] -translate-y-1/2 rounded-full bg-white" />
          <span className="absolute right-0 top-1/2 size-[7px] -translate-y-1/2 rounded-full bg-white" />
          <span className="absolute left-1/2 top-1/2 grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white text-black"><ModeIcon mode={mode} size={15} /></span>
        </span>
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white text-black desk:hidden" aria-hidden><ModeIcon mode={mode} size={13} /></span>
        <span className="line-clamp-2 min-w-0 font-display text-[15px] leading-[1.05] desk:flex-1 desk:text-left desk:text-[19px]">{short(ends.to)}</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ bodies */
function LegRow({ label, leg, tripStart }: { label: string; leg: Leg; /** Outbound only: the trip's first day, to say when the flight leaves before it. */ tripStart?: string | null }) {
  const dep = localTime(leg.departLocal);
  const arr = localTime(leg.arriveLocal);
  const plus = dayOffset(leg.departLocal, leg.arriveLocal);
  const early = leaveNote(leavesDaysBefore(leg.departLocal, tripStart));
  const day = leg.departLocal ? [weekday(leg.departLocal), shortDate(leg.departLocal)].filter(Boolean).join(" ") : "";
  return (
    <div className="grid grid-cols-[34px_1fr] items-baseline text-[13px]">
      <span className="font-mono text-[10px] uppercase tracking-wider text-ink-3">{label}</span>
      <span className="whitespace-nowrap tnum font-semibold text-ink">
        {dep || leg.from} <ArrowRight size={11} className="inline -translate-y-px text-ink-3" aria-label="to" /> {arr || leg.to}
        {plus > 0 ? <sup className="ml-0.5 font-mono text-[9px] font-normal text-ink-3">+{plus}</sup> : null}
      </span>
      <span className="col-start-2 text-[12px] text-ink-3">{[dep ? day : "", hours(leg.durationHours), leg.stops === 0 ? "nonstop" : `${plural(leg.stops, "stop")}${leg.via.length ? ` · ${leg.via.join(", ")}` : ""}`].filter(Boolean).join(" · ")}</span>
      {early ? <span className="col-start-2 mt-1 inline-flex w-fit items-center gap-1 rounded-full bg-info-soft px-2 py-0.5 text-[11px] font-semibold text-info" data-testid="leaves-before"><Moon size={10} aria-hidden />{early}</span> : null}
    </div>
  );
}

function PriceLine({ amount, currency, unit, freshness, at }: { amount: number; currency: string; unit: string; freshness: "live" | "recent" | "estimate"; at: string }) {
  const m = useMoney();
  const d = m.dual(amount, currency);
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-1.5" title={m.title(amount, currency)} data-testid="price">
        <span className="font-display text-[28px] leading-none tnum" data-money={d.currency}>{d.primary}</span>
        <span className="text-[12px] text-ink-3">{unit}</span>
        {/* home currency leads; what it is in the trip's own currency follows in small text */}
        {d.secondary ? <span className="whitespace-nowrap text-[12px] tnum text-ink-3" data-money-base>· {d.secondary}</span> : null}
      </div>
      <Freshness freshness={freshness} at={at} className="mt-1.5" />
    </div>
  );
}

function RouteBody({ data }: { data: RouteData }) {
  return (
    <>
      <p className="text-[13px] text-ink-2">{data.bases.map((b) => `${b.name} ${b.nights}N`).join(" + ")}</p>
      <p className="mt-2 flex items-start gap-1.5 text-[13px] leading-snug text-ink-2"><SunMedium size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden /><span className="line-clamp-3" title={data.seasonNote}>{data.seasonNote}</span></p>
      <ul className="mt-2 space-y-1 text-[13px] leading-snug text-ink">
        {data.highlights.slice(0, 3).map((h) => <li key={h} className="flex gap-2"><span className="mt-[7px] size-1 shrink-0 rounded-full bg-ink-3" aria-hidden />{h}</li>)}
      </ul>
    </>
  );
}

/** What lets a train be weighed against a flight: the time door to door, and what the size of the party changes. */
function TravelFacts({ data }: { data: FlightData }) {
  const door = doorToDoor(data);
  const party = data.partyNote?.trim() || null;
  if (!door && !party) return null;
  return (
    <ul className="mt-2 space-y-1 text-[12.5px] leading-snug text-ink-2" data-testid="travel-facts">
      {door ? <li className="flex items-start gap-1.5" data-testid="door-to-door"><DoorOpen size={13} className="mt-[2px] shrink-0 text-ink-3" aria-hidden /><span><b className="font-semibold text-ink tnum">{door}</b>, each way</span></li> : null}
      {party ? <li className="flex items-start gap-1.5" data-testid="party-note"><Users size={13} className="mt-[2px] shrink-0 text-ink-3" aria-hidden /><span>{party}</span></li> : null}
    </ul>
  );
}

function FlightBody({ data, title, tripStart, people }: { data: FlightData; title?: string | null; tripStart?: string | null; people: number }) {
  const note = flightNote(data, title);
  return (
    <>
      {note ? <p className="mb-2 line-clamp-3 text-[12.5px] leading-snug text-ink-2" title={note} data-testid="flight-note">{note}</p> : null}
      <div className="space-y-1.5">
        <LegRow label="Out" leg={data.outbound} tripStart={tripStart} />
        <LegRow label="Back" leg={data.inbound} />
      </div>
      <p className="mt-2 truncate text-[12px] text-ink-3">{[data.outbound.airline, data.baggageNote].filter(Boolean).join(" · ")}</p>
      <TravelFacts data={data} />
      <div className="mt-2.5"><PriceLine amount={data.price.amount} currency={data.price.currency} unit={priceUnit(data, people)} freshness={data.price.freshness} at={data.price.checkedAt} /></div>
    </>
  );
}

/** One direction by train, coach or ferry: the clock, the day and how long, then the two stations. Nothing about stops. */
function GroundLegRow({ label, leg, tripStart }: { label: string; leg: Leg; tripStart?: string | null }) {
  const dep = localTime(leg.departLocal);
  const arr = localTime(leg.arriveLocal);
  const plus = dayOffset(leg.departLocal, leg.arriveLocal);
  const early = leaveNote(leavesDaysBefore(leg.departLocal, tripStart));
  const day = leg.departLocal ? [weekday(leg.departLocal), shortDate(leg.departLocal)].filter(Boolean).join(" ") : "";
  const full = legEnds(leg);
  // The tile keeps the station short ("New York Penn Station"); the whole name is in the compare view and the dossier.
  const brief = (s: string): string => s.replace(/\s*\(.*\)\s*$/, "") || s;
  const ends = { from: brief(full.from), to: brief(full.to) };
  return (
    <div className="grid grid-cols-[34px_1fr] items-baseline text-[13px]" data-leg={label.toLowerCase()}>
      <span className="font-mono text-[10px] uppercase tracking-wider text-ink-3">{label}</span>
      <span className="tnum font-semibold text-ink">
        {dep && arr ? <span className="whitespace-nowrap">{dep} <ArrowRight size={11} className="inline -translate-y-px text-ink-3" aria-label="to" /> {arr}{plus > 0 ? <sup className="ml-0.5 font-mono text-[9px] font-normal text-ink-3">+{plus}</sup> : null}</span> : <span>{hours(leg.durationHours) || "Time to confirm"}</span>}
      </span>
      {dep && arr ? <span className="col-start-2 text-[12px] text-ink-3">{[day, hours(leg.durationHours)].filter(Boolean).join(" · ")}</span> : null}
      <span className="col-start-2 text-[12px] leading-snug text-ink-2" data-testid="stations" title={`${full.from} to ${full.to}`}>{ends.from} <ArrowRight size={10} className="inline -translate-y-px text-ink-3" aria-label="to" /> {ends.to}</span>
      {early ? <span className="col-start-2 mt-1 inline-flex w-fit items-center gap-1 rounded-full bg-info-soft px-2 py-0.5 text-[11px] font-semibold text-info" data-testid="leaves-before"><Moon size={10} aria-hidden />{early}</span> : null}
    </div>
  );
}

function GroundBody({ data, title, tripStart, people }: { data: FlightData; title?: string | null; tripStart?: string | null; people: number }) {
  const mode = journeyMode(data);
  const who = operatorOf(data.outbound);
  const runs = data.outbound.frequencyNote?.trim() || null;
  const note = flightNote(data, title);
  return (
    <div data-testid="ground-body" data-mode={mode}>
      <p className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold"><ModeIcon mode={mode} size={14} className="shrink-0 text-ink-2" /><span className="min-w-0" data-testid="operator">{who ?? MODE_LABEL[mode]}</span></span>
        {data.outbound.overnight || data.inbound.overnight ? <span className="inline-flex items-center gap-1 rounded-full bg-info-soft px-2 py-0.5 text-[11px] font-semibold text-info" data-testid="overnight"><Moon size={10} aria-hidden />Overnight</span> : null}
      </p>
      {note ? <p className="mb-2 line-clamp-2 text-[12.5px] leading-snug text-ink-2" title={note} data-testid="flight-note">{note}</p> : null}
      <div className="space-y-2">
        <GroundLegRow label="Out" leg={data.outbound} tripStart={tripStart} />
        <GroundLegRow label="Back" leg={data.inbound} />
      </div>
      {runs ? <p className="mt-2 flex items-start gap-1.5 text-[12.5px] leading-snug text-ink-2" data-testid="frequency"><Repeat size={13} className="mt-[2px] shrink-0 text-ink-3" aria-hidden /><span>{runs}</span></p> : null}
      <TravelFacts data={data} />
      <div className="mt-2.5"><PriceLine amount={data.price.amount} currency={data.price.currency} unit={priceUnit(data, people)} freshness={data.price.freshness} at={data.price.checkedAt} /></div>
    </div>
  );
}

/** Your own car: how far and how long, and one price for everyone in it. No timetable, no operator. */
function DriveBody({ data, title, people, km }: { data: FlightData; title?: string | null; people: number; km: number | null }) {
  const out = hours(data.outbound.durationHours);
  const back = hours(data.inbound.durationHours);
  const note = flightNote(data, title);
  const ends = legEnds(data.outbound);
  return (
    <div data-testid="drive-body" data-mode="drive">
      <p className="flex flex-wrap items-baseline gap-x-2 text-[13px] text-ink">
        <span className="font-display text-[24px] leading-none tnum" data-testid="drive-time">{out || "Time to confirm"}</span>
        <span className="text-[12px] text-ink-3">{back && back !== out ? `out · ${back} back` : "each way"}{km != null ? ` · about ${km.toLocaleString("en-US")} km by road` : ""}</span>
      </p>
      <p className="mt-1.5 text-[12px] leading-snug text-ink-2" data-testid="stations">{ends.from} <ArrowRight size={10} className="inline -translate-y-px text-ink-3" aria-label="to" /> {ends.to}, leaving when it suits you</p>
      {note ? <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-snug text-ink-2" title={note} data-testid="flight-note">{note}</p> : null}
      <TravelFacts data={data} />
      <div className="mt-2.5"><PriceLine amount={data.price.amount} currency={data.price.currency} unit={priceUnit(data, people)} freshness={data.price.freshness} at={data.price.checkedAt} /></div>
    </div>
  );
}

/** The right body for however this option travels. */
function JourneyBody({ data, title, tripStart, people, km }: { data: FlightData; title?: string | null; tripStart?: string | null; people: number; km: number | null }) {
  const mode = journeyMode(data);
  if (mode === "flight") return <FlightBody data={data} title={title} tripStart={tripStart} people={people} />;
  if (mode === "drive") return <DriveBody data={data} title={title} people={people} km={km} />;
  return <GroundBody data={data} title={title} tripStart={tripStart} people={people} />;
}

function StayBody({ data }: { data: StayData }) {
  const { facts, range } = splitStayFacts(data.facts);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-2">
        <span className="inline-flex items-center gap-1"><MapPin size={13} aria-hidden />{data.area}</span>
        {data.rating != null ? <span className="inline-flex items-center gap-1" data-rating={data.rating}><Star size={12} className="fill-warn text-warn" aria-hidden /><b className="font-semibold text-ink tnum">{data.rating.toFixed(1)}</b>{data.reviewCount != null ? <span className="text-ink-3 tnum">({data.reviewCount.toLocaleString("en-US")})</span> : null}</span> : null}
        {data.walkMinToCenter != null ? <span className="inline-flex items-center gap-1"><Footprints size={13} aria-hidden />{data.walkMinToCenter} min walk</span> : null}
      </div>
      {facts.length > 0 ? <p className="mt-1.5 text-[12.5px] leading-snug text-ink-3">{facts.slice(0, 3).join(" · ")}</p> : null}
      <div className="mt-2.5"><PriceLine amount={data.price.amount} currency={data.price.currency} unit={data.price.basis === "per_night" ? "/ night" : "total"} freshness={data.price.freshness} at={data.price.checkedAt} /></div>
      {range ? <RateRangeLine range={range} currency={data.price.currency} className="mt-1.5" /> : null}
    </>
  );
}

function tileTitle(o: TripOption): string {
  return o.data.kind === "stay" ? o.data.name : o.data.kind === "flights" ? flightHeadline(o.data, o.title) : o.data.kind === "route" ? o.data.name : o.title;
}

/* ------------------------------------------------------------------ compare */
function compareRows(options: TripOption[], people: number): { label: string; cells: ReactNode[] }[] {
  const first = options[0]?.data.kind;
  const row = (label: string, f: (o: TripOption) => ReactNode) => ({ label, cells: options.map(f) });
  const list = (items: string[]) => <ul className="space-y-0.5">{items.map((i) => <li key={i}>{i}</li>)}</ul>;
  const rows: { label: string; cells: ReactNode[] }[] = [];
  if (first === "route") {
    rows.push(
      row("Bases", (o) => (o.data.kind === "route" ? o.data.bases.map((b) => `${b.name} ${b.nights}N`).join(" + ") : "")),
      row("Season", (o) => (o.data.kind === "route" ? o.data.seasonNote : "")),
      row("Airports", (o) => (o.data.kind === "route" ? (o.data.entryAirport === o.data.exitAirport ? `In and out of ${o.data.entryAirport}` : `${o.data.entryAirport} in, ${o.data.exitAirport} out`) : "")),
      row("For", (o) => (o.data.kind === "route" ? list(o.data.tradeoffs.pros) : "")),
      row("Against", (o) => (o.data.kind === "route" ? list(o.data.tradeoffs.cons) : "")),
    );
  } else if (first === "flights") {
    // The same rows whatever the way of travelling, so a train can be read against a flight and a car line by line.
    const flights = options.flatMap((o) => (o.data.kind === "flights" ? [o.data] : []));
    const mixed = flights.some((d) => journeyMode(d) !== "flight");
    const anyFlight = flights.some((d) => journeyMode(d) === "flight");
    const leg = (l: Leg): string => {
      const dur = hours(l.durationHours);
      if (modeOf(l) === "drive") return dur ? `${dur} at the wheel` : "—";
      const dep = localTime(l.departLocal); const arr = localTime(l.arriveLocal);
      const plus = dayOffset(l.departLocal, l.arriveLocal);
      return [dep && arr ? `${dep} → ${arr}${plus > 0 ? ` +${plus}` : ""}` : "", dur, l.overnight ? "overnight" : ""].filter(Boolean).join(" · ") || "—";
    };
    const stations = (d: FlightData): string => { const e = legEnds(d.outbound); return journeyMode(d) === "drive" ? "Door to door" : `${e.from} → ${e.to}`; };
    rows.push(
      row("Price", (o) => (o.data.kind === "flights" ? <span><Money amount={o.data.price.amount} currency={o.data.price.currency} className="font-bold tnum" />{mixed ? <span className="block text-[11.5px] text-ink-3">{priceUnit(o.data, people)}</span> : null}</span> : "")),
      ...(mixed ? [row("How", (o) => (o.data.kind === "flights" ? <span className="inline-flex items-center gap-1.5 font-semibold text-ink"><ModeIcon mode={journeyMode(o.data)} size={13} className="shrink-0 text-ink-2" />{MODE_LABEL[journeyMode(o.data)]}</span> : ""))] : []),
      row("Outbound", (o) => (o.data.kind === "flights" ? leg(o.data.outbound) : "")),
      row("Return", (o) => (o.data.kind === "flights" ? leg(o.data.inbound) : "")),
      ...(flights.some((d) => doorToDoor(d)) ? [row("Door to door", (o) => (o.data.kind === "flights" ? (doorToDoor(o.data)?.replace(" door to door", " each way") ?? "—") : ""))] : []),
      ...(mixed ? [row("From and to", (o) => (o.data.kind === "flights" ? stations(o.data) : ""))] : []),
      // Stops are a flight's business: a train, a coach or a car has none to count.
      ...(anyFlight ? [row("Stops", (o) => (o.data.kind === "flights" ? (journeyMode(o.data) !== "flight" ? "—" : o.data.outbound.stops === 0 ? "Nonstop" : `${o.data.outbound.stops} via ${o.data.outbound.via.join(", ") || "—"}`) : ""))] : []),
      row(mixed ? "Run by" : "Airline", (o) => (o.data.kind === "flights" ? (operatorOf(o.data.outbound) ?? (journeyMode(o.data) === "drive" ? "You drive" : "—")) : "")),
      ...(flights.some((d) => d.outbound.frequencyNote) ? [row("Runs", (o) => (o.data.kind === "flights" ? (o.data.outbound.frequencyNote ?? "—") : ""))] : []),
      ...(flights.some((d) => d.partyNote) ? [row("Your party", (o) => (o.data.kind === "flights" ? (o.data.partyNote ?? "—") : ""))] : []),
      ...(!mixed || flights.some((d) => d.baggageNote) ? [row("Bags", (o) => (o.data.kind === "flights" ? (o.data.baggageNote ?? "—") : ""))] : []),
    );
  } else if (first === "stay") {
    rows.push(
      row("Nightly", (o) => (o.data.kind === "stay" ? <Money amount={o.data.price.amount} currency={o.data.price.currency} className="font-bold tnum" /> : "")),
      row("Area", (o) => (o.data.kind === "stay" ? o.data.area : "")),
      row("Rating", (o) => (o.data.kind === "stay" && o.data.rating != null ? `${o.data.rating.toFixed(1)} (${(o.data.reviewCount ?? 0).toLocaleString("en-US")})` : "—")),
      row("To the center", (o) => (o.data.kind === "stay" ? (o.data.walkMinToCenter != null ? `${o.data.walkMinToCenter} min on foot` : "A taxi ride") : "")),
      row("Good to know", (o) => (o.data.kind === "stay" ? list(o.data.facts) : "")),
    );
  }
  rows.push(row("Sources", (o) => <SourcesDisclosure sources={o.sources} />));
  if (options.some((o) => o.scores)) {
    rows.push(row("Fit for you", (o) => (o.scores ? <ScoreBar value={o.scores.fit} /> : "—")), row("Value", (o) => (o.scores ? <ScoreBar value={o.scores.value} /> : "—")));
  }
  return rows;
}

function ScoreBar({ value }: { value: number }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <span className="flex items-center gap-2">
      <span className="relative h-1.5 w-full max-w-[90px] overflow-hidden rounded-full bg-sunken"><span className="absolute inset-0 origin-left rounded-full bg-ink" style={{ transform: `scaleX(${pct / 100})` }} /></span>
      <span className="font-mono text-[11px] tnum text-ink-3">{pct}</span>
    </span>
  );
}

/* ------------------------------------------------------------------ card */
export function OptionsCard({ card, payload, collapsed }: { card: Card; payload: Options; collapsed: boolean }) {
  const { act, view, activeCardId, setHighlight, busyNote, markBusy } = useStudio();
  const m = useMoney();
  const [compare, setCompare] = useState(false);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [refine, setRefine] = useState("");

  const options = optionsFor(view, payload.optionIds);
  const slot = slotById(view, payload.slotId);
  const label = payload.title ?? slot?.label ?? "Options";
  const chosen = payload.chosenId ? view.options[payload.chosenId] : null;
  const live = options.filter((o) => o.status !== "rejected");
  const done = payload.chosenId != null;

  const people = partySize(view.trip.brief);
  // "Getting there · New York ⇄ Boston": the two places, as the card itself names them.
  const pair = /·\s*([^·⇄]+?)\s*⇄\s*([^·⇄]+?)\s*$/.exec(label);
  const places = pair?.[1] && pair[2] ? { from: pair[1], to: pair[2] } : null;
  const km = payload.slotId === "flights" ? roadKm(view.map) : null;

  const choose = (optionId: string) => { if (!done) void act({ type: "choose", slotId: payload.slotId, optionId }); };
  const [refining, sendingRefine] = useSending();
  const [rejectingBusy, sendingReject] = useSending();
  const sendRefine = (text: string) => {
    const t = text.trim();
    if (!t || done) return;
    markBusy(card.id, `Looking again: “${t}”`);
    setRefine("");
    sendingRefine(act({ type: "refine", slotId: payload.slotId, text: t }));
  };

  const isActive = activeCardId === card.id && !done && rejecting == null;
  useEscape(rejecting != null, () => { setRejecting(null); setReason(""); });
  const pickAvailable = live.some((o) => o.id === payload.pickId);
  useCardKeys(isActive, {
    "1": live[0] ? () => choose(live[0]!.id) : undefined,
    "2": live[1] ? () => choose(live[1]!.id) : undefined,
    "3": live[2] ? () => choose(live[2]!.id) : undefined,
    Enter: pickAvailable ? () => choose(payload.pickId) : undefined,
    y: pickAvailable ? () => choose(payload.pickId) : undefined,
    c: () => setCompare((v) => !v),
  });

  if (collapsed) {
    const photo = chosen ? optionPhoto(chosen) : null;
    const Icon = chosen?.data.kind === "flights" ? MODE_ICON[journeyMode(chosen.data)] : chosen?.data.kind === "route" ? RouteIcon : BedDouble;
    const priceNote = chosen?.data.kind === "flights" ? m.primary(chosen.data.price.amount, chosen.data.price.currency) : chosen?.data.kind === "stay" ? `${m.primary(chosen.data.price.amount, chosen.data.price.currency)} / night` : null;
    return (
      <Collapsed
        label={label}
        thumb={chosen?.data.kind === "stay" ? <Photo src={photo} alt="" seed={chosen.data.name} kind="stay" className="size-8 shrink-0 rounded-full" iconSize={13} /> : <span className="grid size-8 shrink-0 place-items-center rounded-full bg-ok-soft text-ok" aria-hidden><Icon size={15} /></span>}
        value={chosen ? (chosen.data.kind === "route" ? `${chosen.data.name} · ${optionSummary(chosen)}` : tileTitle(chosen)) : "Chosen"}
        note={[priceNote, payload.delegated ? "picked for you" : null].filter(Boolean).join(" · ") || undefined}
        action={{ label: "Change", onClick: () => void act({ type: "reopen", slotId: payload.slotId }) }}
      />
    );
  }

  const cols = options.length >= 3 ? "desk:grid-cols-3" : options.length === 2 ? "desk:grid-cols-2" : "desk:grid-cols-1";

  return (
    <CardShell
      eyebrow={label}
      busy={busyNote(card.id)}
      aside={options.length > 1 ? (
        <button type="button" onClick={() => setCompare((v) => !v)} aria-pressed={compare} className="tap inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold text-ink-2 hover:bg-sunken hover:text-ink">
          {compare ? <LayoutGrid size={13} aria-hidden /> : <Columns3 size={13} aria-hidden />}{compare ? "Cards" : "Compare"}
        </button>
      ) : null}
    >
      <p className="mb-3.5 flex items-start gap-2.5 text-[14px] leading-snug text-ink">
        <span className="mt-px inline-flex shrink-0 items-center gap-1 rounded-full bg-accent px-2 py-[3px] text-[10.5px] font-bold uppercase tracking-wider text-accent-ink"><Sparkles size={11} aria-hidden />Our pick</span>
        <span className="line-clamp-4 min-w-0" title={payload.because} data-testid="because">{payload.because}</span>
      </p>

      {compare ? (
        <div className="-mx-1 overflow-x-auto no-scrollbar" data-testid="compare">
          <table className="w-full min-w-[520px] border-separate border-spacing-0 text-left text-[13px]">
            <thead>
              <tr>
                <td className="w-[92px]" />
                {options.map((o) => (
                  <th key={o.id} scope="col" className={cn("rounded-t-xl px-3 pb-2 pt-2.5 align-bottom font-normal", o.id === payload.pickId && "bg-accent-soft/60")}>
                    {o.role ? <span className={cn("mb-1 block font-mono text-[10px] uppercase tracking-wider", o.id === payload.pickId ? "text-accent-deep" : "text-ink-3")}>{ROLE_LABEL[o.role]}</span> : null}
                    <span className="line-clamp-3 font-display text-[19px] leading-tight text-ink" title={tileTitle(o)}>{tileTitle(o)}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {compareRows(options, people).map((r) => (
                <tr key={r.label}>
                  <th scope="row" className="border-t border-line py-2 pr-2 align-top font-mono text-[10px] font-medium uppercase tracking-wider text-ink-3">{r.label}</th>
                  {r.cells.map((c, i) => <td key={i} className={cn("border-t border-line px-3 py-2 align-top leading-snug text-ink-2", options[i]?.id === payload.pickId && "bg-accent-soft/60")}>{c}</td>)}
                </tr>
              ))}
              <tr>
                <td />
                {options.map((o) => (
                  <td key={o.id} className={cn("rounded-b-xl px-3 pb-3 pt-2", o.id === payload.pickId && "bg-accent-soft/60")}>
                    <Button size="sm" variant={o.id === payload.pickId ? "primary" : "outline"} disabled={done || o.status === "rejected"} onClick={() => choose(o.id)}>Choose</Button>
                    <VoteTally target={`slot:${payload.slotId}`} choice={o.id} className="mt-1.5 flex w-fit" />
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <ul className={cn("grid gap-2.5 desk:gap-3", cols)}>
          {options.map((o) => {
            const isPick = o.id === payload.pickId;
            const isChosen = payload.chosenId === o.id;
            const rejected = o.status === "rejected";
            const index = live.indexOf(o);
            return (
              <li
                key={o.id} data-option={o.id} data-pick={isPick || undefined} data-mode={o.data.kind === "flights" ? journeyMode(o.data) : undefined}
                onMouseEnter={() => setHighlight({ optionId: o.id })} onMouseLeave={() => setHighlight({})}
                onFocus={() => setHighlight({ optionId: o.id })} onBlur={() => setHighlight({})}
                className={cn(
                  "group relative flex overflow-hidden rounded-[18px] border bg-paper/50 transition-[transform,opacity,border-color] duration-150 desk:flex-col",
                  isPick ? "border-accent shadow-[0_0_0_1px_var(--accent)]" : "border-line hover:border-line-strong",
                  isChosen && "border-ok shadow-[0_0_0_2px_var(--ok)]", done && !isChosen && "opacity-45", rejected && "opacity-40 grayscale",
                )}
              >
                <button
                  type="button" onClick={() => choose(o.id)} disabled={done || rejected}
                  aria-label={`Choose ${tileTitle(o)}${o.role ? `, ${ROLE_LABEL[o.role]}` : ""}`}
                  className="relative w-[112px] shrink-0 self-stretch overflow-hidden outline-offset-[-3px] desk:aspect-[16/10] desk:w-full"
                >
                  {o.data.kind === "stay" ? <Photo src={o.data.photos[0]} alt="" seed={`${o.data.name} ${o.data.area}`} kind="stay" className="absolute inset-0 transition-transform duration-500 ease-out group-hover:scale-[1.04]" />
                    : o.data.kind === "route" ? <RouteVisual data={o.data} />
                    : o.data.kind === "flights" ? (journeyMode(o.data) === "flight" ? <FlightVisual data={o.data} /> : <GroundVisual data={o.data} names={places} />)
                    : <Photo src={null} alt="" seed={o.title} className="absolute inset-0" />}
                  {o.role ? (
                    <span className={cn("absolute left-2 top-2 inline-flex items-center gap-1 rounded-full px-2 py-[3px] text-[10.5px] font-bold uppercase tracking-wider", isPick ? "bg-accent text-accent-ink" : "bg-black/60 text-white backdrop-blur-sm")}>
                      {ROLE_LABEL[o.role]}
                    </span>
                  ) : null}
                  {isChosen ? <span className="absolute right-2 top-2 grid size-7 place-items-center rounded-full bg-ok text-paper anim-pin"><Check size={15} strokeWidth={3} /></span> : null}
                  {index >= 0 && !done ? <kbd className="absolute bottom-2 right-2 hidden border-white/40 bg-black/40 text-white backdrop-blur-sm desk:block">{index + 1}</kbd> : null}
                </button>
                <div className="flex min-w-0 flex-1 flex-col p-3 desk:p-3.5">
                  <h4 className="mb-1.5 line-clamp-3 break-words font-display text-[21px] leading-[1.12] text-ink" title={tileTitle(o)}>{tileTitle(o)}</h4>
                  <VoteTally target={`slot:${payload.slotId}`} choice={o.id} className="mb-1.5 self-start" />
                  <div className="flex-1">
                    {o.data.kind === "route" ? <RouteBody data={o.data} /> : o.data.kind === "flights" ? <JourneyBody data={o.data} title={o.title} tripStart={view.trip.brief.dates.start} people={people} km={km} /> : o.data.kind === "stay" ? <StayBody data={o.data} /> : <p className="text-[13px] text-ink-2">{optionSummary(o)}</p>}
                  </div>
                  <SourcesDisclosure sources={o.sources} className="mt-2" />
                  {rejected ? (
                    <p className="mt-3 text-[12.5px] text-ink-3">Removed{o.rejection ? `: ${o.rejection}` : ""}</p>
                  ) : rejecting === o.id ? (
                    <form className="mt-3 space-y-2 anim-rise" onSubmit={(e) => { e.preventDefault(); sendingReject(act({ type: "reject", slotId: payload.slotId, optionId: o.id, ...(reason.trim() ? { reason: reason.trim() } : {}) })); setRejecting(null); setReason(""); }}>
                      <div className="flex items-center gap-1.5"><input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why not? (optional)" aria-label="Reason for removing this option" className="h-11 min-w-0 flex-1 desk:h-9 rounded-full border border-line-strong bg-surface px-3 text-[13px] outline-none focus:border-ink" /><SendButton disabled={!reason.trim()} busy={rejectingBusy} /></div>
                      <div className="flex gap-2">
                        <Button type="submit" size="sm" variant="danger">Remove it</Button>
                        <Button size="sm" variant="quiet" onClick={() => { setRejecting(null); setReason(""); }}>Keep</Button>
                      </div>
                    </form>
                  ) : (
                    <div className="mt-2 flex items-center gap-1.5">
                      <Button size="sm" variant={isPick ? "primary" : "outline"} disabled={done} onClick={() => choose(o.id)} className="flex-1 desk:flex-none" data-choose={o.id}>
                        {isChosen ? "Chosen" : "Choose"}
                      </Button>
                      <button type="button" disabled={done} onClick={() => { setRejecting(o.id); setReason(""); }} className="tap ml-auto inline-flex h-8 items-center gap-1 rounded-full px-2 text-[12px] text-ink-3 hover:bg-sunken hover:text-ink disabled:opacity-40" data-reject={o.id}>
                        <X size={12} aria-hidden />Not this
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <Chip tone="accent" icon={<Sparkles size={13} />} disabled={done} onClick={() => void act({ type: "delegate", slotId: payload.slotId })} data-testid="you-pick">You pick</Chip>
        {payload.refineChips.map((c) => <Chip key={c} disabled={done} onClick={() => sendRefine(c)}>{c}</Chip>)}
        <form className="flex min-w-[200px] flex-1 items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); sendRefine(refine); }} data-testid="refine-form">
          <input
            value={refine} onChange={(e) => setRefine(e.target.value)} disabled={done}
            placeholder="Or refine in your own words" aria-label={`Refine ${label}`}
            className="h-11 min-w-0 flex-1 rounded-full border border-line bg-transparent px-3.5 text-[13.5px] outline-none focus:border-ink disabled:opacity-50 desk:h-9"
          />
          <SendButton disabled={done || !refine.trim()} busy={refining} />
        </form>
      </div>
    </CardShell>
  );
}
