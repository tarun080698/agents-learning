"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The current time, redrawn while `on`. `every` is a delay in milliseconds, or a function that picks the next delay from
 * the time just read (a countdown redraws every second only in its last hour).
 */
export function useNow(on: boolean, every: number | ((now: number) => number)): number {
  const [now, setNow] = useState(() => Date.now());
  const pick = useRef(every);
  pick.current = every;
  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout>;
    const step = () => {
      const n = Date.now();
      setNow(n);
      const d = typeof pick.current === "function" ? pick.current(n) : pick.current;
      timer = setTimeout(step, d);
    };
    step();
    return () => clearTimeout(timer);
  }, [on]);
  return now;
}

/** True once `loading` has lasted `ms`: fast answers never flash a skeleton. */
export function useSlow(loading: boolean, ms = 250): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) { setSlow(false); return; }
    const t = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(t);
  }, [loading, ms]);
  return slow;
}

/**
 * Calls `run` every `everyMs` while `on` and the tab is visible. A tab that comes back to the front looks again at once
 * (if it has been `everyMs` or more since the last look), so nothing is stale on return. Nothing runs in a hidden tab.
 * With `ticks: false` it only looks when the tab returns to the front.
 */
export function useVisiblePoll(run: () => void | Promise<unknown>, on: boolean, everyMs: number, ticks = true): void {
  const fn = useRef(run);
  fn.current = run;
  const last = useRef(Date.now());
  useEffect(() => {
    if (!on) return;
    const look = () => { last.current = Date.now(); void fn.current(); };
    const timer = ticks ? setInterval(() => { if (document.visibilityState === "visible") look(); }, everyMs) : null;
    const onVisible = () => { if (document.visibilityState === "visible" && Date.now() - last.current >= everyMs) look(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { if (timer) clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [on, everyMs, ticks]);
}
