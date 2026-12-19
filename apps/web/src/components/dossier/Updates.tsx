"use client";

import type { TripUpdate } from "@trip/protocol";
import { AlertTriangle, CircleCheck, Info, OctagonAlert, RefreshCw } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/cn";
import { relativeTime } from "@/lib/format";
import { Button } from "../ui/Button";

const SEVERITY = {
  info: { icon: Info, label: "Good to know", cls: "text-info", bg: "bg-info-soft" },
  warning: { icon: AlertTriangle, label: "Heads up", cls: "text-warn", bg: "bg-warn-soft" },
  critical: { icon: OctagonAlert, label: "Needs attention", cls: "text-bad", bg: "bg-bad-soft" },
} as const;
const ALL_CLEAR = { icon: CircleCheck, label: "All clear", cls: "text-ok", bg: "bg-ok-soft" } as const;

const KIND_LABEL: Record<TripUpdate["kind"], string> = { weather: "Weather", deadline: "Deadline", checkin: "Check-in", unbooked: "Booking", price: "Price", all_clear: "Check" };

/** The Trip Monitor's findings, newest first, with a way to ask for a check right now. */
export function UpdatesList({ updates, monitor, onCheckNow, offNote }: {
  updates: TripUpdate[]; monitor: { enabled: boolean; lastCheckedAt: string | null } | null;
  /** Runs a check and resolves when the list has been refreshed; absent on a read-only page. */
  onCheckNow?: () => Promise<void>;
  /** Why checks are off, when they are. */
  offNote?: string;
}) {
  const [checking, setChecking] = useState(false);
  const enabled = monitor?.enabled === true;
  const check = async () => {
    if (!onCheckNow || checking) return;
    setChecking(true);
    try { await onCheckNow(); } finally { setChecking(false); }
  };
  return (
    <section className="max-w-[820px]" aria-label="Updates" data-testid="updates">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13.5px] text-ink-2" data-testid="last-checked" suppressHydrationWarning>
          {monitor?.lastCheckedAt ? `Last checked ${relativeTime(monitor.lastCheckedAt)}` : "Not checked yet"}
        </p>
        {onCheckNow ? (
          <div className="flex flex-wrap items-center gap-2.5">
            {!enabled ? <span className="text-[12.5px] text-ink-3" id="check-now-off">{offNote ?? "Checks are switched off for this trip."}</span> : null}
            <Button variant="outline" icon={<RefreshCw size={14} className={cn(checking && "animate-spin")} />} disabled={!enabled || checking} aria-describedby={!enabled ? "check-now-off" : undefined} onClick={() => void check()} data-testid="check-now">{checking ? "Checking" : "Check now"}</Button>
          </div>
        ) : null}
      </div>
      {updates.length === 0 ? (
        <p className="rounded-[22px] border border-dashed border-line-strong p-8 text-center text-ink-3" data-testid="updates-empty">Nothing yet. I check the forecast, deadlines and bookings every few hours.</p>
      ) : (
        <ul className="divide-y divide-line rounded-[22px] border border-line bg-surface px-4 shadow-card desk:px-5" aria-live="polite">
          {updates.map((u) => {
            const s = u.kind === "all_clear" ? ALL_CLEAR : SEVERITY[u.severity];
            const Icon = s.icon;
            return (
              <li key={u.id} className="flex items-start gap-3 py-4" data-testid="update-row" data-kind={u.kind} data-severity={u.severity}>
                <span className={cn("grid size-9 shrink-0 place-items-center rounded-full", s.bg, s.cls)} aria-hidden><Icon size={16} /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className={cn("text-[11.5px] font-bold uppercase tracking-[0.08em]", s.cls)}>{s.label}</span>
                    {u.kind !== "all_clear" ? <span className="eyebrow !text-[9.5px]">{KIND_LABEL[u.kind]}</span> : null}
                    <span className="ml-auto shrink-0 text-[12px] text-ink-3" suppressHydrationWarning>{relativeTime(u.at)}</span>
                  </div>
                  <h3 className="mt-0.5 break-words text-[15px] font-semibold leading-snug text-ink">{u.title}</h3>
                  <p className="mt-0.5 break-words text-[13.5px] leading-relaxed text-ink-2">{u.detail}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
