"use client";

import type { Card, CardPayload, ChecklistItem, DiningPick } from "@trip/protocol";
import { BellRing, CalendarClock, Check, HeartPulse, IdCard, Landmark, Luggage, Minus, Plus, ShieldCheck, Signal, TrainFront, TriangleAlert, Umbrella, Wallet, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/cn";
import { dayColor, plural, shortDate } from "@/lib/format";
import { useCardKeys } from "@/lib/useCardKeys";
import { Pill, Sources } from "../ui/Bits";
import { Button } from "../ui/Button";
import { Money } from "../ui/Money";
import { useStudio } from "../studio/context";
import { CardShell, Collapsed } from "./Shell";

type Of<T extends CardPayload["type"]> = Extract<CardPayload, { type: T }>;

/* ------------------------------------------------------------------ dining */
export function DiningList({ picks }: { picks: DiningPick[] }) {
  const byDay = new Map<number, DiningPick[]>();
  for (const p of picks) byDay.set(p.dayIndex, [...(byDay.get(p.dayIndex) ?? []), p]);
  const days = [...byDay.entries()].sort((a, b) => a[0] - b[0]);
  return (
    <div className="space-y-3">
      {days.map(([dayIndex, list]) => (
        <div key={dayIndex} className="grid grid-cols-[34px_1fr] gap-x-3" data-dining-day={dayIndex}>
          <div className="flex flex-col items-center">
            <span className="grid size-[30px] place-items-center rounded-[10px] font-display text-[16px] leading-none text-day-ink" style={{ background: dayColor(dayIndex) }}><span className="sr-only">Day </span>{dayIndex + 1}</span>
            <span className="mt-1 w-px flex-1" style={{ background: dayColor(dayIndex), opacity: 0.35 }} aria-hidden />
          </div>
          <ul className="min-w-0 space-y-2.5 pb-1">
            {list.map((p, i) => (
              <li key={`${p.id}#${i}`} className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-ink-3">{p.meal}</span>
                  <span className="text-[14.5px] font-semibold text-ink">{p.name}</span>
                  {p.dish ? <span className="font-display text-[16px] italic text-ink-2">{p.dish}</span> : null}
                  <span className="ml-auto flex shrink-0 items-center gap-2">
                    {p.needsBooking ? <Pill tone="warn" className="!px-2 !py-0.5 !text-[10.5px]"><CalendarClock size={11} aria-hidden />Book ahead</Pill> : null}
                    <span className="font-mono text-[11px] text-ink-3" aria-label={`Price level ${p.priceLevel.length} of 3`}>{p.priceLevel}</span>
                  </span>
                </div>
                <p className="text-[13px] leading-snug text-ink-2">{p.why}</p>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function DiningCard({ card, payload, collapsed }: { card: Card; payload: Of<"dining">; collapsed: boolean }) {
  const { act, activeCardId } = useStudio();
  const [expanded, setExpanded] = useState(false);
  const accept = () => { if (!payload.accepted) void act({ type: "accept", cardId: card.id }); };
  useCardKeys(activeCardId === card.id && !payload.accepted, { Enter: accept, y: accept });
  const booking = payload.picks.filter((p) => p.needsBooking).length;

  if (collapsed && !expanded) {
    return <Collapsed label="Dining" value={`${plural(payload.picks.length, "place")} on your route`} note={booking > 0 ? `${booking} to book ahead` : undefined} onExpand={() => setExpanded(true)} action={{ label: "Change", onClick: () => void act({ type: "reopen", slotId: payload.slotId }) }} />;
  }
  return (
    <CardShell eyebrow="Dining" aside={collapsed ? <button type="button" onClick={() => setExpanded(false)} className="tap h-7 rounded-full px-2.5 text-[12px] font-semibold text-ink-2 hover:bg-sunken">Hide</button> : booking > 0 ? <Pill tone="warn" className="!py-0.5 !text-[11px]">{booking} to book ahead</Pill> : null}>
      <p className="mb-4 font-display text-[22px] leading-tight">{payload.summary}</p>
      <DiningList picks={payload.picks} />
      {!payload.accepted ? (
        <div className="mt-4 flex items-center gap-3">
          <Button variant="primary" onClick={accept} icon={<Check size={16} />} kbd="↵" data-accept>Looks good</Button>
        </div>
      ) : null}
    </CardShell>
  );
}

/* ------------------------------------------------------------------ checklist */
const CATEGORY_ICON: Record<ChecklistItem["category"], LucideIcon> = {
  entry: IdCard, health: HeartPulse, money: Wallet, connectivity: Signal, insurance: Umbrella, transport: TrainFront, safety: ShieldCheck, packing: Luggage, etiquette: Landmark,
};
const CHOICE: Record<NonNullable<ChecklistItem["choice"]>, { label: string; done: string; icon: LucideIcon }> = {
  remind: { label: "Remind me", done: "Reminder set", icon: BellRing },
  add: { label: "Add", done: "Added", icon: Plus },
  skip: { label: "Skip", done: "Skipped", icon: Minus },
  done: { label: "Done already", done: "Done", icon: Check },
};

export function ChecklistRows({ items, onSet }: { items: ChecklistItem[]; onSet?: (itemId: string, choice: NonNullable<ChecklistItem["choice"]>) => void }) {
  return (
    <ul className="divide-y divide-line">
      {items.map((it, i) => {
        const Icon = CATEGORY_ICON[it.category];
        return (
          <li key={`${it.id}#${i}`} className="flex flex-col gap-2.5 py-3 first:pt-0 last:pb-0 desk:flex-row desk:items-center" data-item={it.id}>
            <div className="flex min-w-0 flex-1 gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sunken text-ink-2" aria-hidden><Icon size={16} /></span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-[14.5px] font-semibold text-ink">{it.title}</span>
                  {it.deadline ? <Pill tone="warn" className="!px-2 !py-0.5 !text-[10.5px]"><TriangleAlert size={10} aria-hidden />by {shortDate(it.deadline)}</Pill> : null}
                  {it.cost != null ? <Money amount={it.cost} className="font-mono text-[11px] tnum text-ink-3" /> : null}
                </div>
                <p className="text-[13px] leading-snug text-ink-2">{it.detail}</p>
                <Sources sources={it.sources} className="mt-1" />
              </div>
            </div>
            {it.choices.length > 0 ? (
              <div className="flex shrink-0 gap-1.5 pl-12 desk:pl-0" role="group" aria-label={`${it.title}: choose`}>
                {it.choices.map((c) => {
                  const meta = CHOICE[c];
                  const CIcon = meta.icon;
                  const selected = it.choice === c;
                  return (
                    <button
                      key={c} type="button" aria-pressed={selected} disabled={!onSet} onClick={() => onSet?.(it.id, c)} data-choice={c}
                      className={cn(
                        "tap inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold transition-[transform,background-color,border-color,color] duration-100 active:scale-95",
                        selected ? "border-ink bg-ink text-paper" : "border-line-strong text-ink hover:border-ink", !onSet && !selected && "opacity-40",
                      )}
                    >
                      <CIcon size={12} aria-hidden />{selected ? meta.done : meta.label}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function ChecklistCard({ card, payload, collapsed }: { card: Card; payload: Of<"checklist">; collapsed: boolean }) {
  const { act, activeCardId } = useStudio();
  const [expanded, setExpanded] = useState(false);
  const accept = () => { if (!payload.accepted) void act({ type: "accept", cardId: card.id }); };
  useCardKeys(activeCardId === card.id && !payload.accepted, { Enter: accept, y: accept });
  const withDeadline = payload.items.filter((i) => i.deadline).length;

  if (collapsed && !expanded) {
    return <Collapsed label="Before you go" value={`${plural(payload.items.length, "item")} sorted`} note={withDeadline > 0 ? `${withDeadline} with a deadline` : undefined} onExpand={() => setExpanded(true)} action={{ label: "Change", onClick: () => void act({ type: "reopen", slotId: payload.slotId }) }} />;
  }
  return (
    <CardShell eyebrow="Before you go" aside={collapsed ? <button type="button" onClick={() => setExpanded(false)} className="tap h-7 rounded-full px-2.5 text-[12px] font-semibold text-ink-2 hover:bg-sunken">Hide</button> : null}>
      <ChecklistRows items={payload.items} onSet={payload.accepted ? undefined : (itemId, choice) => void act({ type: "checklist_set", cardId: card.id, itemId, choice })} />
      {!payload.accepted ? (
        <div className="mt-4 flex items-center gap-3">
          <Button variant="primary" onClick={accept} icon={<Check size={16} />} kbd="↵" data-accept>All set</Button>
          <span className="text-[12.5px] text-ink-3">Anything you leave untouched stays on the list.</span>
        </div>
      ) : null}
    </CardShell>
  );
}
