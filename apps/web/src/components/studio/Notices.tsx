"use client";

import { PauseCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { ResearchLevel } from "@/lib/useTripView";

const SOFT = "New searches are paused for this trip: refining, changes and questions. Everything so far is saved, and you can still choose from what is here, undo, and lock the plan.";
const HARD = "This trip cannot take more work. Everything so far is saved: lock what you have, or start a new trip to keep exploring.";

/** Standing explanation for a trip that has used its research budget: what stopped, what still works. */
export function ResearchNotice({ level }: { level: ResearchLevel }) {
  if (level === "ok") return null;
  return (
    <div role="status" className="flex items-start gap-2.5 rounded-2xl border border-warn/40 bg-warn-soft px-3 py-2.5 text-[13px] leading-snug text-ink" data-testid="research-notice" data-level={level}>
      <PauseCircle size={16} className="mt-px shrink-0 text-warn" aria-hidden />
      <p className="min-w-0"><b className="font-semibold">{level === "hard" ? "Research limit reached." : "Research budget used."}</b> {level === "hard" ? HARD : SOFT}</p>
    </div>
  );
}

const HINT_KEY = "trip:hint-dismissed";

/** One line for a first visit: the three ways to move a trip along. Gone for good after a dismissal or the first action. */
export function FirstRunHint({ acted }: { acted: boolean }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    try { setShow(localStorage.getItem(HINT_KEY) !== "1"); } catch { setShow(false); }
  }, []);
  const dismiss = () => {
    setShow(false);
    try { localStorage.setItem(HINT_KEY, "1"); } catch { /* it will simply show again next time */ }
  };
  useEffect(() => { if (acted && show) dismiss(); }, [acted, show]);
  if (!show) return null;
  return (
    <div className="flex items-center gap-2 rounded-full border border-line bg-surface/80 py-0.5 pl-3.5 pr-0.5 text-[12.5px] leading-snug text-ink-2 anim-fade" data-testid="first-run-hint">
      <p className="min-w-0 flex-1 py-1"><b className="font-semibold text-ink">New here?</b> Tap a card, type anything, or press <span className="whitespace-nowrap font-semibold text-ink">Plan it for me</span>.</p>
      <button type="button" onClick={dismiss} aria-label="Dismiss this tip" className="grid size-11 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-sunken hover:text-ink desk:size-8"><X size={14} aria-hidden /></button>
    </div>
  );
}
