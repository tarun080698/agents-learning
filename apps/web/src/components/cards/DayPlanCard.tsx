"use client";

import type { Card, CardPayload, DayItem, DayPlan, DiningPick, Finding } from "@trip/protocol";
import { AlertTriangle, ArrowRight, Car, Check, ChevronDown, CircleHelp, Coffee, Info, MapPin, OctagonAlert, PlaneLanding, PlaneTakeoff, RefreshCcw, Star, UtensilsCrossed, Wand2, type LucideIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { refineMiss } from "@/lib/cards";
import { cn } from "@/lib/cn";
import { dayColor, minutes, plural, shortDate, weekday } from "@/lib/format";
import { reopenNote } from "@/lib/reopened";
import { journeyMode, journeyOption, type TravelMode } from "@/lib/travel";
import { useCardKeys } from "@/lib/useCardKeys";
import { Sources } from "../ui/Bits";
import { Button } from "../ui/Button";
import { SendButton, useSending } from "../ui/SendButton";

import { Money } from "../ui/Money";
import { Photo } from "../ui/Photo";
import { LOCAL_ICON, LOCAL_WORD, MODE_ICON } from "../ui/Travel";
import { useStudio } from "../studio/context";
import { CardShell, Collapsed } from "./Shell";

type Days = Extract<CardPayload, { type: "day_plan" }>;

const ITEM_ICON: Record<DayItem["type"], LucideIcon> = {
  arrival: PlaneLanding, departure: PlaneTakeoff, transfer: Car, activity: MapPin, meal: UtensilsCrossed, free: Coffee, anchor: Star,
};

/** A finding rarely says which day it is about in a field, so read it from the words ("day 4"). */
export function findingDayIndex(f: Finding, dayCount: number): number | undefined {
  const m = /\bday\s*(\d{1,2})\b/i.exec(`${f.fix?.instruction ?? ""} ${f.title} ${f.detail}`);
  if (!m) return undefined;
  const idx = Number(m[1]) - 1;
  return idx >= 0 && idx < dayCount ? idx : undefined;
}

const toMin = (hm: string): number | null => { const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/** How long a stop lasts, when it is long enough to be worth saying ("4 h", "1 h 30"). */
export function stopLength(it: Pick<DayItem, "start" | "end">): string | null {
  const a = toMin(it.start); const b = toMin(it.end);
  if (a == null || b == null) return null;
  const len = b >= a ? b - a : b + 24 * 60 - a;
  return len >= 45 ? minutes(len) : null;
}

function durationMin(it: Pick<DayItem, "start" | "end">): number {
  const a = toMin(it.start); const b = toMin(it.end);
  return a == null || b == null ? 0 : b >= a ? b - a : b + 24 * 60 - a;
}

/** "12 min walk", "25 min by transit"; "12 min to get here" when the plan does not say how. */
export function travelLine(it: Pick<DayItem, "travelMinFromPrev" | "travelMode">): string | null {
  const m = it.travelMinFromPrev;
  if (m == null || !(m > 0)) return null;
  const mode = it.travelMode ?? null;
  return mode ? `${minutes(m)} ${LOCAL_WORD[mode]}` : `${minutes(m)} to get here`;
}

const UNPRICED = /(ticket not included:\s*)?(ticket\s+)?price not confirmed\.?/i;
/** A stop that costs money but has no confirmed price says so in its note; that becomes a mark beside the title. */
export function splitNote(note: string | null | undefined): { unpriced: boolean; note: string | null } {
  const text = (note ?? "").trim();
  if (!text) return { unpriced: false, note: null };
  if (!UNPRICED.test(text)) return { unpriced: false, note: text };
  const rest = text.replace(UNPRICED, "").replace(/\s{2,}/g, " ").trim();
  return { unpriced: true, note: rest || null };
}

/** A table's photo for the meal that is eaten there: matched by place, never guessed. */
export function mealPhotos(picks: DiningPick[]): (it: DayItem) => string | null {
  const byPlace = new Map<string, string>();
  for (const p of picks) if (p.placeId && p.photos[0]) byPlace.set(p.placeId, p.photos[0]);
  return (it) => (it.placeId ? byPlace.get(it.placeId) ?? null : null);
}

/** Arriving and leaving are drawn by how the traveler travels: a plane only when they fly. */
function itemIcon(it: DayItem, journey: TravelMode | null): LucideIcon {
  if (it.type === "arrival" || it.type === "departure") {
    const mode: TravelMode | null = journey ?? (/\bby car\b/i.test(it.title) ? "drive" : null);
    if (mode && mode !== "flight") return MODE_ICON[mode];
  }
  return ITEM_ICON[it.type];
}

const MANY_WAYPOINTS = 4;

/**
 * One day, stop by stop. Each stop says when, what it is, what you do there, the named places inside a long one,
 * what it costs (or that the price is not confirmed) and how you get to it from the stop before.
 */
export function DayTimeline({ day, journey = null, photoFor }: {
  day: Pick<DayPlan, "index" | "items">;
  /** How the traveler gets to the trip (a train, the car): decides the arrival and departure icons. */
  journey?: TravelMode | null;
  /** A photo for a stop, when the plan has one. */
  photoFor?: (it: DayItem) => string | null;
}) {
  const color = dayColor(day.index);
  return (
    <ol className="relative" data-testid="day-timeline">
      {day.items.map((it, i) => {
        const Icon = itemIcon(it, journey);
        const last = i === day.items.length - 1;
        const stop = it.type === "activity" || it.type === "anchor";
        // How long is worth saying for the stops themselves, and for anything that takes an hour and a half.
        const span = stopLength(it);
        const length = span && (stop || it.type === "free" || durationMin(it) >= 90) ? span : null;
        const travel = travelLine(it);
        // The "how you get here" line sits above the stop; the clock and the marker stay level with the stop's name.
        const drop = travel ? 26 : 0;
        const TravelIcon = it.travelMode ? LOCAL_ICON[it.travelMode] : ArrowRight;
        const { unpriced, note } = splitNote(it.note);
        const what = it.description?.trim() || null;
        const waypoints = it.waypoints ?? [];
        const photo = photoFor?.(it) ?? null;
        const shown = waypoints.length > MANY_WAYPOINTS + 1 ? waypoints.slice(0, MANY_WAYPOINTS) : waypoints;
        const more = waypoints.slice(shown.length);
        const point = (w: { name: string; note: string }, k: number) => (
          <li key={`${w.name}#${k}`} className="relative pl-3.5 text-[12.5px] leading-snug text-ink-2 before:absolute before:left-0 before:top-[7px] before:size-[5px] before:rounded-full before:border before:border-current before:opacity-60">
            <b className="font-semibold text-ink">{w.name}</b>{w.note ? <span className="text-ink-2"> · {w.note}</span> : null}
          </li>
        );
        return (
          <li key={`${it.id}#${i}`} className="relative grid grid-cols-[22px_minmax(0,1fr)] gap-x-2.5 pb-4 last:pb-0 desk:grid-cols-[44px_22px_minmax(0,1fr)]" data-item={it.id} data-item-type={it.type}>
            <span className="hidden pt-[3px] text-right font-mono text-[11.5px] leading-tight tnum text-ink-2 desk:block" style={drop ? { marginTop: drop } : undefined}>
              {it.start}
              {length && it.end !== it.start ? <span className="block text-[10px] text-ink-3">to {it.end}</span> : null}
            </span>
            <span className="relative flex justify-center" aria-hidden>
              {drop ? <span className="absolute top-0 w-px" style={{ background: color, opacity: 0.45, height: drop }} /> : null}
              {!last ? <span className="absolute bottom-[-16px] w-px" style={{ background: color, opacity: 0.45, top: drop + 22 }} /> : null}
              <span className={cn("relative z-10 grid size-[22px] place-items-center rounded-full", it.type === "anchor" ? "text-day-ink" : "bg-surface")} style={{ ...(it.type === "anchor" ? { background: color } : { boxShadow: `inset 0 0 0 1.5px ${color}`, color }), marginTop: drop }}>
                <Icon size={11} strokeWidth={2.2} />
              </span>
            </span>
            <div className="min-w-0">
              {travel ? (
                <div className="mb-1.5 inline-flex h-5 items-center gap-1 rounded-full bg-sunken px-2 text-[11px] font-medium text-ink-2" data-testid="travel" data-travel-mode={it.travelMode ?? undefined}>
                  <TravelIcon size={11} aria-hidden />{travel}
                </div>
              ) : null}
              <div className="flex items-start gap-2.5">
                {photo ? <Photo src={photo} alt="" seed={it.title} kind="food" className="mt-0.5 size-12 shrink-0 rounded-xl" iconSize={16} /> : null}
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[11px] leading-tight tnum text-ink-3 desk:hidden"><span className="font-medium text-ink-2">{it.start}</span>{it.end && it.end !== it.start ? ` – ${it.end}` : ""}{length ? ` · ${length}` : ""}</div>
                  <div className="flex items-baseline gap-2">
                    <span className={cn("min-w-0 break-words text-[14px] leading-snug text-ink", stop && "text-[14.5px] font-semibold")}>{it.title}</span>
                    {length ? <span className="hidden shrink-0 font-mono text-[10.5px] text-ink-3 desk:inline">{length}</span> : null}
                    {it.cost != null && it.cost > 0 ? <Money amount={it.cost} className="ml-auto shrink-0 font-mono text-[11px] tnum text-ink-3" />
                      : unpriced ? <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full bg-warn-soft px-1.5 py-[1px] text-[10.5px] font-semibold text-warn" data-testid="unpriced"><CircleHelp size={10} aria-hidden />Price not confirmed</span> : null}
                  </div>
                  {what ? <p className="mt-0.5 text-[13px] leading-snug text-ink-2" data-testid="what">{what}</p> : null}
                  {waypoints.length > 0 ? (
                    <div className="mt-1.5 border-l-2 pl-2.5" style={{ borderColor: color }} data-testid="waypoints">
                      <ul className="space-y-1">{shown.map(point)}</ul>
                      {more.length > 0 ? (
                        <details className="group/wp mt-1">
                          <summary className="tap inline-flex min-h-7 cursor-pointer list-none items-center gap-1 text-[12px] font-semibold text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">{plural(more.length, "more stop")} on the way<ChevronDown size={12} className="transition-transform group-open/wp:rotate-180" aria-hidden /></summary>
                          <ul className="mt-1 space-y-1">{more.map(point)}</ul>
                        </details>
                      ) : null}
                    </div>
                  ) : null}
                  {note ? <p className="mt-1 text-[12.5px] leading-snug text-ink-3">{note}</p> : null}
                </div>
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function highlights(day: DayPlan): string {
  const key = day.items.filter((i) => i.type === "activity" || i.type === "anchor" || i.type === "arrival" || i.type === "departure").map((i) => i.title);
  return key.slice(0, 3).join(" · ");
}

const FINDING_ICON = { blocker: OctagonAlert, warning: AlertTriangle, info: Info } as const;
const FINDING_CLS = { blocker: "text-bad bg-bad-soft", warning: "text-warn bg-warn-soft", info: "text-info bg-info-soft" } as const;

export function FindingRow({ finding, onFix, fixed }: { finding: Finding; onFix?: () => void; fixed?: boolean }) {
  const Icon = FINDING_ICON[finding.severity];
  return (
    <li className="flex flex-wrap gap-x-3 gap-y-2.5 rounded-2xl border border-line p-3" data-finding={finding.id}>
      <span className={cn("grid size-7 shrink-0 place-items-center rounded-full", FINDING_CLS[finding.severity])} aria-hidden><Icon size={14} /></span>
      <div className="min-w-[200px] flex-1">
        <div className="text-[13.5px] font-semibold leading-snug text-ink"><span className="sr-only">{finding.severity}: </span>{finding.title}</div>
        <p className="mt-0.5 text-[13px] leading-snug text-ink-2">{finding.detail}</p>
        <Sources sources={finding.sources} className="mt-1.5" />
      </div>
      {finding.fix && onFix ? (
        <Button size="sm" variant="outline" icon={fixed ? <Check size={13} /> : <Wand2 size={13} />} disabled={fixed} onClick={onFix} className="ml-10 shrink-0 self-start desk:ml-0" data-fix={finding.id}>{finding.fix.label}</Button>
      ) : null}
    </li>
  );
}

/**
 * The kinds of change the engine can carry out on one day and check afterwards. Some are a whole request and go
 * out on the tap; the ones that need a name start the sentence for the traveler to finish.
 */
const REFINE_KINDS: { label: string; send?: string; start?: string }[] = [
  { label: "Remove a stop", start: "Remove " },
  { label: "Start later", send: "Start later" },
  { label: "Less walking", send: "Less walking" },
  { label: "More food", send: "More food" },
  { label: "More time at…", start: "More time at " },
];

/** "Day 2", "Days 2 and 4", "Days 2, 3 and 4", or "The plan" when it changed as a whole. */
function changedLabel(days: number[]): string {
  if (days.length === 0) return "The plan";
  if (days.length === 1) return `Day ${days[0]}`;
  return `Days ${days.slice(0, -1).join(", ")} and ${days[days.length - 1]}`;
}

export function DayPlanCard({ card, payload, collapsed, readOnly }: { card: Card; payload: Days; collapsed: boolean; readOnly?: boolean }) {
  const { act, activeCardId, setHighlight, busyNote, markBusy, view } = useStudio();
  // A plan that was agreed and then moved by an upstream change comes back for another look: which days, and why.
  // The card says so itself (`reopened`); older cards are read from the line the Concierge said above them.
  const reopen = useMemo(() => (readOnly || payload.accepted ? null : reopenNote(payload.reopened, view.feed, card.id)), [payload.reopened, payload.accepted, view.feed, card.id, readOnly]);
  const changedDays = useMemo(() => new Set((reopen?.days ?? []).map((n) => n - 1)), [reopen]);
  const [openDay, setOpenDay] = useState<number | null>(() => payload.days.find((d) => changedDays.has(d.index))?.index ?? payload.days[0]?.index ?? null);
  // Said just above the card it is already in plain sight; said after it (the plan was reworked in place) it would
  // sit below a tall card, so the card repeats it at its top.
  const missed = useMemo(() => { const m = readOnly ? null : refineMiss(view.feed, card.id); return m && m.where === "below" ? m.text : null; }, [view.feed, card.id, readOnly]);
  const journey = useMemo(() => { const o = journeyOption(view); return o ? journeyMode(o) : null; }, [view]);
  const photoFor = useMemo(() => {
    const picks = Object.values(view.options).flatMap((o) => (o.data.kind === "dining" && o.status !== "rejected" && o.status !== "expired" ? o.data.picks : []));
    return mealPhotos(picks);
  }, [view.options]);
  const inputs = useRef<Record<number, HTMLInputElement | null>>({});
  const [texts, setTexts] = useState<Record<number, string>>({});
  const [fixed, setFixed] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState(false);
  const locked = payload.accepted || Boolean(readOnly);

  const accept = () => { if (!locked) void act({ type: "accept", cardId: card.id }); };
  useCardKeys(activeCardId === card.id && !locked, { Enter: accept, y: accept });

  const [reworking, sendingRework] = useSending();
  const refineDay = (dayIndex: number, say?: string) => {
    const t = (say ?? texts[dayIndex] ?? "").trim();
    if (!t) return;
    setTexts((x) => ({ ...x, [dayIndex]: "" }));
    markBusy(card.id, `Reworking day ${dayIndex + 1}`);
    sendingRework(act({ type: "refine", slotId: payload.slotId, text: t, dayIndex }));
  };
  const applyFix = (f: Finding) => {
    if (!f.fix) return;
    setFixed((x) => ({ ...x, [f.id]: true }));
    const dayIndex = findingDayIndex(f, payload.days.length);
    void act({ type: "refine", slotId: payload.slotId, text: f.fix.instruction, ...(dayIndex != null ? { dayIndex } : {}) });
  };

  const first = payload.days[0];
  const last = payload.days[payload.days.length - 1];
  const title = payload.title ?? "Day plans";

  if (collapsed && !expanded) {
    return (
      <Collapsed
        label={title} value={`${plural(payload.days.length, "day")} planned`}
        note={first && last ? `${shortDate(first.date)} to ${shortDate(last.date)}` : undefined}
        onExpand={() => setExpanded(true)} expanded={false}
        action={{ label: "Change", onClick: () => void act({ type: "reopen", slotId: payload.slotId }) }}
      />
    );
  }

  return (
    <CardShell
      eyebrow={title} busy={busyNote(card.id)}
      aside={collapsed ? <button type="button" onClick={() => setExpanded(false)} className="tap h-7 rounded-full px-2.5 text-[12px] font-semibold text-ink-2 hover:bg-sunken">Hide</button> : <span className="text-[12px] text-ink-3">{plural(payload.days.length, "day")}</span>}
    >
      {missed && !locked ? (
        <div role="status" className="mb-3 flex items-start gap-2.5 rounded-2xl border border-warn/40 bg-warn-soft px-3 py-2.5 text-[13px] leading-snug text-ink" data-testid="refine-missed">
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden />
          <p className="min-w-0"><b className="font-semibold">I could not do all of that.</b> {missed.charAt(0).toUpperCase() + missed.slice(1)}</p>
        </div>
      ) : null}
      {reopen && !locked ? (
        <div role="status" className="mb-3 flex items-start gap-2.5 rounded-2xl border border-warn/40 bg-warn-soft px-3 py-2.5 text-[13px] leading-snug text-ink" data-testid="days-reopened">
          <RefreshCcw size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden />
          <p className="min-w-0">
            <b className="font-semibold">{changedLabel(reopen.days)} changed</b> {reopen.why}.{" "}
            {reopen.days.length > 0 ? "They are marked below; the other days are as you left them. " : ""}Nothing goes back into the plan until you accept it.
          </p>
        </div>
      ) : null}
      <ul className="space-y-1.5">
        {payload.days.map((day) => {
          const open = openDay === day.index;
          const color = dayColor(day.index);
          return (
            <li
              key={day.index} data-day={day.index}
              onMouseEnter={() => setHighlight({ dayIndex: day.index })} onMouseLeave={() => setHighlight({})}
              className={cn("overflow-hidden rounded-2xl border transition-colors duration-150", open ? "border-line-strong bg-paper/50" : "border-line hover:border-line-strong")}
            >
              <button type="button" onClick={() => setOpenDay(open ? null : day.index)} aria-expanded={open} onFocus={() => setHighlight({ dayIndex: day.index })} onBlur={() => setHighlight({})} className="flex w-full items-center gap-3 px-3 py-2.5 text-left outline-offset-[-2px]">
                <span className="grid h-10 w-11 shrink-0 place-items-center rounded-xl text-day-ink" style={{ background: color }}>
                  <span className="font-mono text-[9px] font-medium uppercase leading-none tracking-wider">{weekday(day.date)}</span>
                  <span className="font-display text-[19px] leading-none">{day.index + 1}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-display text-[19px] leading-tight text-ink">{day.title}</span>
                    {!locked && changedDays.has(day.index) ? <span className="shrink-0 rounded-full bg-warn-soft px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-warn" data-changed>Changed</span> : null}
                  </span>
                  <span className="block truncate text-[12.5px] text-ink-3">{open ? day.summary : highlights(day) || day.summary}</span>
                </span>
                <span className="hidden shrink-0 font-mono text-[11px] text-ink-3 desk:block">{shortDate(day.date)}</span>
                <ChevronDown size={16} className={cn("shrink-0 text-ink-3 transition-transform duration-200", open && "rotate-180")} aria-hidden />
              </button>
              {open ? (
                <div className="px-3 pb-3 pt-1 anim-fade">
                  <DayTimeline day={day} journey={journey} photoFor={photoFor} />
                  {!locked ? (
                    <div className="mt-3.5 border-t border-line pt-3" data-testid="day-refine">
                      <div className="mb-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={`Ways to change day ${day.index + 1}`}>
                        <span className="eyebrow mr-0.5 !text-[9.5px]">Change this day</span>
                        {REFINE_KINDS.map((k) => (
                          <button
                            key={k.label} type="button" data-refine-kind={k.label}
                            onClick={() => {
                              if (k.send) { refineDay(day.index, k.send); return; }
                              // Needs a name: the sentence is started in the box and the traveler finishes it.
                              setTexts((x) => ({ ...x, [day.index]: k.start ?? "" }));
                              const el = inputs.current[day.index];
                              if (el) { el.focus(); requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length)); }
                            }}
                            className="tap inline-flex h-9 items-center whitespace-nowrap rounded-full border border-line-strong bg-surface px-3 text-[12.5px] font-medium text-ink transition-[transform,border-color] duration-100 hover:border-ink active:scale-95 desk:h-8"
                          >
                            {k.label}
                          </button>
                        ))}
                      </div>
                      <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); refineDay(day.index); }} data-testid="day-refine-form">
                        <input
                          ref={(el) => { inputs.current[day.index] = el; }}
                          value={texts[day.index] ?? ""} onChange={(e) => setTexts((x) => ({ ...x, [day.index]: e.target.value }))}
                          placeholder={`Or say it: swap the museum for a market, add a named place`} aria-label={`Refine day ${day.index + 1}`}
                          className="h-11 min-w-0 flex-1 rounded-full border border-line bg-surface px-3.5 text-[13.5px] outline-none focus:border-ink desk:h-9"
                        />
                        <SendButton disabled={!(texts[day.index] ?? "").trim()} busy={reworking} />
                      </form>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {payload.findings.length > 0 ? (
        <div className="mt-3.5">
          <div className="eyebrow mb-2">Critic's notes</div>
          <ul className="space-y-2">
            {payload.findings.map((f) => <FindingRow key={f.id} finding={f} fixed={fixed[f.id]} onFix={locked ? undefined : () => applyFix(f)} />)}
          </ul>
        </div>
      ) : null}

      {!locked ? (
        <div className="mt-4 flex items-center gap-3">
          <Button variant="primary" onClick={accept} icon={<Check size={16} />} kbd="↵" data-accept>{reopen ? "Accept the changes" : "Looks good"}</Button>
          <span className="text-[12.5px] text-ink-3">Or open a day to rework it.</span>
        </div>
      ) : null}
    </CardShell>
  );
}
