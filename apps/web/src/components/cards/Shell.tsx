"use client";

import { Check, ChevronDown, Loader } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** The frame every interactive card shares: an eyebrow line, then the body. */
export function CardShell({ eyebrow, aside, children, className, busy, tone, labelledBy }: {
  eyebrow: ReactNode; aside?: ReactNode; children: ReactNode; className?: string; busy?: string | null;
  tone?: "default" | "accent" | "warn" | "bad"; labelledBy?: string;
}) {
  const edge = tone === "accent" ? "before:bg-accent" : tone === "warn" ? "before:bg-warn" : tone === "bad" ? "before:bg-bad" : "before:bg-transparent";
  return (
    <section
      aria-labelledby={labelledBy}
      className={cn(
        "relative overflow-hidden rounded-[22px] border border-line bg-surface shadow-card",
        "before:absolute before:inset-y-0 before:left-0 before:w-[3px]", edge, className,
      )}
    >
      <header className="flex min-h-[40px] items-center justify-between gap-3 px-4 pt-3 desk:px-5 desk:pt-4">
        <div className="eyebrow flex min-w-0 items-center gap-2">{eyebrow}</div>
        {aside ? <div className="flex shrink-0 items-center gap-2">{aside}</div> : null}
      </header>
      <div className="px-4 pb-4 pt-1 desk:px-5 desk:pb-5">{children}</div>
      {busy ? (
        <div className="absolute inset-0 z-20 grid place-items-center bg-surface/80 anim-fade" role="status">
          <span className="inline-flex items-center gap-2 rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-paper shadow-pop">
            <Loader size={14} className="animate-spin" aria-hidden /> {busy}
          </span>
        </div>
      ) : null}
    </section>
  );
}

/** What an answered card shrinks to: still says what was chosen, with a way back. */
export function Collapsed({ label, value, thumb, tone = "ok", action, onExpand, expanded, note }: {
  label: string; value: ReactNode; thumb?: ReactNode; tone?: "ok" | "muted";
  action?: { label: string; onClick: () => void } | null; onExpand?: () => void; expanded?: boolean; note?: ReactNode;
}) {
  return (
    <div className="flex min-h-[46px] items-center gap-3 rounded-2xl border border-line bg-surface/60 py-1.5 pl-2 pr-2" data-collapsed>
      {thumb ?? (
        <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", tone === "ok" ? "bg-ok-soft text-ok" : "bg-sunken text-ink-3")} aria-hidden>
          <Check size={15} strokeWidth={2.4} />
        </span>
      )}
      <div className="min-w-0 flex-1 leading-tight">
        <div className="eyebrow !text-[9.5px]">{label}</div>
        <div className="truncate text-[14px] font-semibold text-ink">{value}{note ? <span className="ml-2 font-normal text-ink-3">{note}</span> : null}</div>
      </div>
      {onExpand ? (
        <button type="button" onClick={onExpand} aria-expanded={expanded} className="tap inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12.5px] font-medium text-ink-2 hover:bg-sunken hover:text-ink">
          {expanded ? "Hide" : "View"} <ChevronDown size={14} className={cn("transition-transform", expanded && "rotate-180")} aria-hidden />
        </button>
      ) : null}
      {action ? (
        <button type="button" onClick={action.onClick} className="tap h-8 rounded-full px-3 text-[12.5px] font-semibold text-ink-2 underline decoration-line-strong underline-offset-[3px] hover:bg-sunken hover:text-ink">
          {action.label}
        </button>
      ) : null}
    </div>
  );
}
