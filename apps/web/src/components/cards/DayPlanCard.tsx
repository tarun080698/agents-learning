"use client";

import type { Card, CardPayload, DayItem, DayPlan, Finding } from "@trip/protocol";
import { AlertTriangle, ArrowRight, Car, Check, ChevronDown, Coffee, Info, MapPin, OctagonAlert, PlaneLanding, PlaneTakeoff, RefreshCcw, Star, UtensilsCrossed, Wand2, type LucideIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { dayColor, minutes, plural, shortDate, weekday } from "@/lib/format";
import { reopenNote } from "@/lib/reopened";
import { useCardKeys } from "@/lib/useCardKeys";
import { Sources } from "../ui/Bits";
import { Button } from "../ui/Button";
import { SendButton, useSending } from "../ui/SendButton";

import { Money } from "../ui/Money";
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

export function DayTimeline({ day }: { day: Pick<DayPlan, "index" | "items"> }) {
  const color = dayColor(day.index);
  return (
    <ol className="relative">
      {day.items.map((it, i) => {
        const Icon = ITEM_ICON[it.type];
        const last = i === day.items.length - 1;
        return (
          <li key={`${it.id}#${i}`} className="relative grid grid-cols-[44px_22px_1fr] gap-x-2.5 pb-3 last:pb-0">
            <span className="pt-[3px] text-right font-mono text-[11.5px] tnum text-ink-2">{it.start}</span>
            <span className="relative flex justify-center" aria-hidden>
              {!last ? <span className="absolute bottom-[-12px] top-[22px] w-px" style={{ background: color, opacity: 0.45 }} /> : null}
              <span className={cn("relative z-10 grid size-[22px] place-items-center rounded-full", it.type === "anchor" ? "text-day-ink" : "bg-surface")} style={it.type === "anchor" ? { background: color } : { boxShadow: `inset 0 0 0 1.5px ${color}`, color }}>
                <Icon size={11} strokeWidth={2.2} />
              </span>
            </span>
            <div className="min-w-0">
              {it.travelMinFromPrev != null && it.travelMinFromPrev > 0 ? <div className="mb-0.5 flex items-center gap-1 text-[11px] text-ink-3"><ArrowRight size={10} aria-hidden />{minutes(it.travelMinFromPrev)} to get here</div> : null}
              <div className="flex items-baseline gap-2">
                <span className={cn("text-[14px] leading-snug text-ink", (it.type === "activity" || it.type === "anchor") && "font-semibold")}>{it.title}</span>
                {it.cost != null && it.cost > 0 ? <Money amount={it.cost} className="ml-auto shrink-0 font-mono text-[11px] tnum text-ink-3" /> : null}
              </div>
              {it.note ? <p className="mt-0.5 text-[12.5px] leading-snug text-ink-3">{it.note}</p> : null}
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
  const [texts, setTexts] = useState<Record<number, string>>({});
  const [fixed, setFixed] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState(false);
  const locked = payload.accepted || Boolean(readOnly);

  const accept = () => { if (!locked) void act({ type: "accept", cardId: card.id }); };
  useCardKeys(activeCardId === card.id && !locked, { Enter: accept, y: accept });

  const [reworking, sendingRework] = useSending();
  const refineDay = (dayIndex: number) => {
    const t = (texts[dayIndex] ?? "").trim();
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
                  <DayTimeline day={day} />
                  {!locked ? (
                    <form className="mt-3 flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); refineDay(day.index); }} data-testid="day-refine-form">
                      <input
                        value={texts[day.index] ?? ""} onChange={(e) => setTexts((x) => ({ ...x, [day.index]: e.target.value }))}
                        placeholder={`Change day ${day.index + 1}: slower, swap something, start later`} aria-label={`Refine day ${day.index + 1}`}
                        className="h-11 min-w-0 flex-1 rounded-full border border-line bg-surface px-3.5 text-[13.5px] outline-none focus:border-ink desk:h-9"
                      />
                      <SendButton disabled={!(texts[day.index] ?? "").trim()} busy={reworking} />
                    </form>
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
