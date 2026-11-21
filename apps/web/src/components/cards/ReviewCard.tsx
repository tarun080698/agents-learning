"use client";

import type { BudgetSummary, Card, CardPayload } from "@trip/protocol";
import { Check, Lock } from "lucide-react";
import { cn } from "@/lib/cn";
import { money, plural } from "@/lib/format";
import { activeDisplay, dualMoney, rateNote } from "@/lib/money";
import { useCardKeys } from "@/lib/useCardKeys";
import { AnimatedNumber } from "../ui/AnimatedNumber";
import { Pill } from "../ui/Bits";
import { Button } from "../ui/Button";
import { useStudio } from "../studio/context";
import { FindingRow } from "./DayPlanCard";
import { CardShell, Collapsed } from "./Shell";

type Review = Extract<CardPayload, { type: "review" }>;

const FRESH_DOT = { live: "bg-ok", recent: "bg-info", estimate: "bg-warn" } as const;
const FRESH_WORD = { live: "live", recent: "recent", estimate: "estimate" } as const;

export function BudgetTable({ budget }: { budget: BudgetSummary }) {
  const over = budget.cap != null && budget.total > budget.cap;
  const pct = budget.cap ? Math.min(1, budget.total / budget.cap) : 0;
  const display = activeDisplay(budget.currency, budget.display);
  const show = (n: number) => dualMoney(n, budget.currency, display).primary;
  const total = dualMoney(budget.total, budget.currency, display);
  return (
    <div data-testid="budget-table">
      <ul className="space-y-1.5">
        {budget.lines.map((l) => (
          <li key={l.slotId} className="flex items-baseline gap-2 text-[14px]">
            <span className={cn("size-1.5 shrink-0 -translate-y-0.5 rounded-full", FRESH_DOT[l.freshness])} aria-hidden />
            <span className="min-w-0 truncate text-ink-2">{l.label}</span>
            <span className="text-[11px] text-ink-3">{FRESH_WORD[l.freshness]}</span>
            <span className="mx-1 min-w-4 flex-1 translate-y-[-3px] border-b border-dotted border-line-strong" aria-hidden />
            <span className="shrink-0 font-mono text-[13px] tnum text-ink" title={display ? `≈ ${money(l.amount, budget.currency)}` : undefined}>{show(l.amount)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-end justify-between border-t border-line-strong pt-3">
        <span className="eyebrow">Total</span>
        <span className="text-right">
          <AnimatedNumber value={budget.total} format={show} className={cn("font-display text-[34px] leading-none", over && "text-bad")} />
          {budget.cap != null ? <span className="ml-2 text-[13px] text-ink-3">of {show(budget.cap)}</span> : null}
          {total.secondary && display ? <span className="mt-1 block text-[12px] tnum text-ink-3" data-testid="budget-base" title={rateNote(budget.currency, display)}>{total.secondary} · {rateNote(budget.currency, display)}</span> : null}
          {budget.unpricedCount ? <span className="mt-1 block text-[12.5px] font-semibold text-ink-2" data-testid="budget-unpriced">plus {budget.unpricedCount} {budget.unpricedCount === 1 ? "ticket" : "tickets"} not priced</span> : null}
        </span>
      </div>
      {budget.cap != null ? (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden>
          <div className={cn("h-full origin-left rounded-full transition-transform duration-700 ease-out", over ? "bg-bad" : "bg-ink")} style={{ transform: `scaleX(${pct})` }} />
        </div>
      ) : null}
    </div>
  );
}

export function ReviewCard({ card, payload, collapsed }: { card: Card; payload: Review; collapsed: boolean }) {
  const { act, activeCardId, markBusy, busyNote } = useStudio();
  // A finding that comes with a fix can be applied from here, so a blocker is never a dead end.
  const applyFix = (f: Review["findings"][number]) => {
    if (!f.fix || payload.locked) return;
    markBusy(card.id, `Fixing: ${f.fix.label}`);
    const day = /\bday\s*(\d{1,2})\b/i.exec(`${f.fix.instruction} ${f.title}`);
    void act({ type: "refine", slotId: f.slotId, text: f.fix.instruction, ...(f.slotId === "days" && day ? { dayIndex: Number(day[1]) - 1 } : {}) });
  };
  const blockers = payload.findings.filter((f) => f.severity === "blocker").length;
  const warnings = payload.findings.filter((f) => f.severity === "warning").length;
  const canLock = payload.canLock && !payload.locked;
  const many = payload.findings.length > 3;
  const lock = () => { if (canLock) void act({ type: "lock" }); };
  useCardKeys(activeCardId === card.id && canLock, { Enter: lock, y: lock });

  if (collapsed) return <Collapsed label="Final review" value="Locked" note={`${dualMoney(payload.budget.total, payload.budget.currency, payload.budget.display).primary} · ${plural(warnings, "warning")}`} thumb={<span className="grid size-8 shrink-0 place-items-center rounded-full bg-ok-soft text-ok" aria-hidden><Lock size={14} /></span>} />;

  return (
    <CardShell eyebrow="Final review" tone={blockers > 0 ? "bad" : "default"} busy={busyNote(card.id)}>
      <h3 className="font-display text-[30px] leading-[1.05]">{blockers > 0 ? "A few things to fix before locking." : "Everything is decided. Lock it?"}</h3>
      <div className="mt-3 flex flex-wrap gap-2">
        <Pill tone={blockers > 0 ? "bad" : "ok"}>{blockers > 0 ? null : <Check size={12} aria-hidden />}{plural(blockers, "blocker")}</Pill>
        <Pill tone={warnings > 0 ? "warn" : "ok"}>{plural(warnings, "warning")}</Pill>
        <Pill tone={payload.budget.cap != null && payload.budget.total > payload.budget.cap ? "bad" : "ok"}>
          {dualMoney(payload.budget.total, payload.budget.currency, payload.budget.display).primary}{payload.budget.cap != null ? ` of ${dualMoney(payload.budget.cap, payload.budget.currency, payload.budget.display).primary}` : ""}
        </Pill>
      </div>

      {/* A short list sits beside the budget; a long one (real critics write a lot) gets the full width below it. */}
      <div className={cn("mt-4 grid items-start gap-4", !many && "desk:grid-cols-[1.15fr_1fr]")}>
        <div className={cn("rounded-2xl border border-line bg-paper/50 p-3.5", many && "desk:max-w-[420px]")}>
          <div className="eyebrow mb-2.5">Budget</div>
          <BudgetTable budget={payload.budget} />
        </div>
        <div className="min-w-0">
          <div className="eyebrow mb-2.5">Worth knowing</div>
          {payload.findings.length > 0 ? <ul className={cn("grid gap-2", many && "desk:grid-cols-2")}>{payload.findings.map((f) => <FindingRow key={f.id} finding={f} onFix={f.fix && !payload.locked ? () => applyFix(f) : undefined} />)}</ul> : <p className="text-[13.5px] text-ink-3">Nothing flagged. Fares and rates were re-checked just now.</p>}
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button variant="primary" size="lg" icon={<Lock size={17} />} disabled={!canLock} onClick={lock} kbd="↵" data-lock>Lock plan</Button>
        <span className="text-[12.5px] text-ink-3">{payload.canLock ? "Locking saves this as a version. You can still amend it later." : "Resolve the blockers above to lock."}</span>
      </div>
    </CardShell>
  );
}
