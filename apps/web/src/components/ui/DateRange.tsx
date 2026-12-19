"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { addDays, dateRange, diffDays, isoDay, monthName, plural } from "@/lib/format";
import { Button } from "./Button";

const DOW = ["M", "T", "W", "T", "F", "S", "S"];

function monthGrid(year: number, month: number): (string | null)[] {
  const first = new Date(Date.UTC(year, month, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++) cells.push(isoDay(new Date(Date.UTC(year, month, d))));
  return cells;
}

/**
 * Range picker. When the number of nights is already known, one tap on the first day selects the whole stay.
 */
export function DateRange({ nights, initial, onConfirm, confirmLabel = "Confirm dates", single = false }: {
  nights?: number | null; initial?: string | null; onConfirm: (start: string, end: string) => void; confirmLabel?: string;
  /** One month at every width, for narrow containers such as a popover. */
  single?: boolean;
}) {
  const today = useMemo(() => isoDay(new Date()), []);
  const seed = initial && initial >= today ? initial : addDays(today, 28);
  const [cursor, setCursor] = useState(() => ({ y: Number(seed.slice(0, 4)), m: Number(seed.slice(5, 7)) - 1 }));
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  const months = [cursor, cursor.m === 11 ? { y: cursor.y + 1, m: 0 } : { y: cursor.y, m: cursor.m + 1 }];
  const move = (delta: number) => setCursor((c) => {
    const d = new Date(Date.UTC(c.y, c.m + delta, 1));
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
  });
  const canGoBack = `${cursor.y}-${String(cursor.m + 1).padStart(2, "0")}` > today.slice(0, 7);

  const pick = (day: string) => {
    if (!start || (start && end) || day <= start) {
      setStart(day);
      setEnd(nights && nights > 0 ? addDays(day, nights) : null);
      return;
    }
    setEnd(day);
  };
  const previewEnd = end ?? (start && hover && hover > start ? hover : null);

  return (
    <div className="rounded-2xl border border-line bg-paper/60 p-3" data-testid="date-range">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" onClick={() => move(-1)} disabled={!canGoBack} aria-label="Previous month" className="tap grid size-9 place-items-center rounded-full text-ink-2 hover:bg-sunken disabled:opacity-30"><ChevronLeft size={18} /></button>
        <div className="text-[12.5px] text-ink-3" aria-live="polite">
          {start && previewEnd ? <span className="font-semibold text-ink">{dateRange(start, previewEnd)} · {plural(diffDays(start, previewEnd), "night")}</span> : nights ? `Tap your first day · ${plural(nights, "night")}` : start ? "Now tap your last day" : "Tap your first day"}
        </div>
        <button type="button" onClick={() => move(1)} aria-label="Next month" className="tap grid size-9 place-items-center rounded-full text-ink-2 hover:bg-sunken"><ChevronRight size={18} /></button>
      </div>
      <div className={cn("grid gap-5", !single && "desk:grid-cols-2")}>
        {months.map((mo, idx) => (
          <div key={`${mo.y}-${mo.m}`} className={cn(idx === 1 && (single ? "hidden" : "hidden desk:block"))}>
            <div className="mb-1.5 px-1 font-display text-[19px]">{monthName(mo.m)} <span className="text-ink-3">{mo.y}</span></div>
            <div className="grid grid-cols-7 text-center" role="group" aria-label={`${monthName(mo.m)} ${mo.y}`}>
              {DOW.map((d, i) => <div key={i} className="pb-1 font-mono text-[10px] text-ink-3" aria-hidden>{d}</div>)}
              {monthGrid(mo.y, mo.m).map((day, i) => {
                if (!day) return <div key={`e${i}`} />;
                const disabled = day < today;
                const isStart = day === start;
                const isEnd = day === previewEnd;
                const inRange = Boolean(start && previewEnd && day > start && day < previewEnd);
                return (
                  <button
                    key={day} type="button" disabled={disabled} data-day={day}
                    onClick={() => pick(day)} onMouseEnter={() => setHover(day)} onFocus={() => setHover(day)}
                    aria-label={`${monthName(mo.m)} ${Number(day.slice(8))}`} aria-pressed={isStart || isEnd}
                    className={cn(
                      "relative h-11 text-[13px] tnum transition-colors duration-75 disabled:text-ink-3/40 desk:h-9",
                      inRange && "bg-accent-soft text-accent-deep",
                      isStart && previewEnd && "rounded-l-full bg-accent-soft", isEnd && "rounded-r-full bg-accent-soft",
                      !inRange && !isStart && !isEnd && !disabled && "rounded-full hover:bg-sunken",
                    )}
                  >
                    <span className={cn("relative z-10 grid size-9 place-items-center rounded-full mx-auto", (isStart || isEnd) && "bg-accent font-semibold text-accent-ink")}>{Number(day.slice(8))}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex justify-end">
        <Button variant="primary" disabled={!start || !end} onClick={() => { if (start && end) onConfirm(start, end); }}>
          {start && end ? `${confirmLabel} · ${dateRange(start, end)}` : confirmLabel}
        </Button>
      </div>
    </div>
  );
}
