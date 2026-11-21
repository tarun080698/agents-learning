"use client";

import type { Card, CardPayload, ChecklistItem, DiningPick, SignatureDish } from "@trip/protocol";
import { BellRing, CalendarClock, Check, HeartPulse, IdCard, Landmark, Luggage, Minus, Navigation, Plus, ShieldCheck, Signal, Soup, TrainFront, TriangleAlert, Umbrella, Wallet, type LucideIcon } from "lucide-react";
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

/** The signature dishes of the option a dining card shows (the card itself carries only the picks). */
export function dishesOf(options: Record<string, { data: { kind: string; signatureDishes?: SignatureDish[] } }>, optionId: string): SignatureDish[] {
  const d = options[optionId]?.data;
  return d && d.kind === "dining" ? d.signatureDishes ?? [] : [];
}

/**
 * "Dishes to try": what the place is known for, and where on this trip each one is eaten. A dish no meal could
 * hold is still named, and says so, so the traveler can look for it themselves.
 */
export function DishesToTry({ dishes, picks, className }: { dishes: SignatureDish[]; picks: DiningPick[]; className?: string }) {
  if (dishes.length === 0) return null;
  const at = (d: SignatureDish): DiningPick | null => (d.placeId ? picks.find((p) => p.placeId === d.placeId) ?? null : null);
  return (
    <section className={cn("rounded-2xl border border-line bg-paper/50 p-3.5", className)} aria-label="Dishes to try" data-testid="dishes-to-try">
      <h4 className="eyebrow mb-2 flex items-center gap-1.5"><Soup size={12} aria-hidden />Dishes to try</h4>
      <ul className="grid gap-x-5 gap-y-2.5 desk:grid-cols-2">
        {dishes.map((d, i) => {
          const where = at(d);
          return (
            <li key={`${d.dish}#${i}`} className="min-w-0" data-dish={d.dish} data-covered={where ? "true" : "false"}>
              <div className="font-display text-[18px] italic leading-tight text-ink">{d.dish}</div>
              {where ? (
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-ink-2">
                  <span className="grid size-[18px] place-items-center rounded-[6px] font-display text-[11px] leading-none text-day-ink" style={{ background: dayColor(where.dayIndex) }}><span className="sr-only">Day </span>{where.dayIndex + 1}</span>
                  <span>{where.meal} at <b className="font-semibold text-ink">{where.name}</b></span>
                </div>
              ) : <div className="mt-0.5 text-[12.5px] text-ink-3">Not on a table yet: look for it yourself</div>}
              {d.note ? <p className="mt-0.5 text-[12.5px] leading-snug text-ink-3">{d.note}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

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
                {p.dish ? <p className="text-[13px] leading-snug text-ink-2">{p.why}</p> : <PickFacts why={p.why} />}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/**
 * A table matched in code has no dish to lead with: its reason is a line of facts ("Vietnamese · rated 4.6 by 800,
 * 5 min from where you are. ≈ $12 each"). Those read better as what they are: the kind of place, then the facts.
 */
function PickFacts({ why }: { why: string }) {
  const m = /^([^·.]{2,40})\s·\s(.+)$/.exec(why.trim());
  if (!m) return <p className="text-[13px] leading-snug text-ink-2">{why}</p>;
  const facts = (m[2] ?? "").split(/(?<=[^\d])\.\s+|,\s+(?=\d)/).map((x) => x.trim().replace(/\.$/, "")).filter(Boolean);
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] leading-snug text-ink-2" data-testid="pick-facts">
      <span className="rounded-full bg-sunken px-2 py-[1px] font-semibold text-ink">{(m[1] ?? "").trim()}</span>
      {facts.map((f, i) => <span key={`${f}#${i}`} className="whitespace-nowrap">{i > 0 ? <span className="mr-1.5 text-ink-3" aria-hidden>·</span> : null}{f.charAt(0).toUpperCase() + f.slice(1)}</span>)}
    </p>
  );
}

export function DiningCard({ card, payload, collapsed }: { card: Card; payload: Of<"dining">; collapsed: boolean }) {
  const { act, activeCardId, view } = useStudio();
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
      <DishesToTry dishes={dishesOf(view.options, payload.optionId)} picks={payload.picks} className="mb-4" />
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

/** "Getting around <base>": advice for one base, not something to tick off. */
export const isGettingAround = (it: Pick<ChecklistItem, "id">): boolean => it.id.startsWith("getting-around-");

/** How to move about once there, one block per base: reading, set apart from the to-dos. */
export function GettingAround({ items, className }: { items: ChecklistItem[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <section className={cn("rounded-2xl bg-info-soft/60 p-3.5", className)} aria-label="Getting around" data-testid="getting-around">
      <h4 className="eyebrow mb-2 flex items-center gap-1.5 !text-info"><Navigation size={12} aria-hidden />Getting around · good to know</h4>
      <ul className="space-y-3">
        {items.map((it, i) => (
          <li key={`${it.id}#${i}`} className="min-w-0" data-item={it.id} data-info>
            <div className="text-[14.5px] font-semibold text-ink">{it.title.replace(/^getting around\s+/i, "")}</div>
            <p className="mt-0.5 text-[13px] leading-snug text-ink-2">{it.detail}</p>
            <Sources sources={it.sources} className="mt-1" />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ChecklistRows({ items: all, onSet }: { items: ChecklistItem[]; onSet?: (itemId: string, choice: NonNullable<ChecklistItem["choice"]>) => void }) {
  const items = all.filter((it) => !isGettingAround(it));
  const around = all.filter(isGettingAround);
  return (
    <>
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
    <GettingAround items={around} className={items.length > 0 ? "mt-4" : undefined} />
    </>
  );
}

export function ChecklistCard({ card, payload, collapsed }: { card: Card; payload: Of<"checklist">; collapsed: boolean }) {
  const { act, activeCardId } = useStudio();
  const [expanded, setExpanded] = useState(false);
  const accept = () => { if (!payload.accepted) void act({ type: "accept", cardId: card.id }); };
  useCardKeys(activeCardId === card.id && !payload.accepted, { Enter: accept, y: accept });
  const withDeadline = payload.items.filter((i) => i.deadline).length;
  const todo = payload.items.filter((i) => !isGettingAround(i)).length;

  if (collapsed && !expanded) {
    return <Collapsed label="Before you go" value={`${plural(todo, "item")} sorted`} note={withDeadline > 0 ? `${withDeadline} with a deadline` : undefined} onExpand={() => setExpanded(true)} action={{ label: "Change", onClick: () => void act({ type: "reopen", slotId: payload.slotId }) }} />;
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
