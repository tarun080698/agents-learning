"use client";

import { ArrowUp, Loader } from "lucide-react";
import { useCallback, useRef, useState, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

/**
 * The visible way to send a free-text field inside a card. Enter still submits the form; this is for everyone
 * who looks for a button (and for touch keyboards whose return key is not obvious). Disabled while the field is
 * empty, shows a spinner while the action is on its way, 44 px on touch.
 */
export function SendButton({ busy = false, disabled, label = "Send", className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> & { busy?: boolean; label?: string }) {
  return (
    <button
      type="submit" aria-label={label} title={label} aria-busy={busy || undefined} disabled={disabled || busy} data-send data-busy={busy || undefined}
      className={cn(
        "grid size-11 shrink-0 place-items-center rounded-full bg-ink text-paper transition-[transform,opacity] duration-100 active:scale-90 disabled:opacity-30 disabled:active:scale-100 desk:size-9",
        busy && "disabled:opacity-70", className,
      )}
      {...rest}
    >
      {busy ? <Loader size={16} className="animate-spin" aria-hidden /> : <ArrowUp size={16} strokeWidth={2.6} aria-hidden />}
    </button>
  );
}

/** Tracks an action that is in flight: `run(promise)` holds `busy` true until it settles (at least briefly, so the state is seen). */
export function useSending(): [boolean, (p: Promise<unknown>) => void] {
  const [busy, setBusy] = useState(false);
  const count = useRef(0);
  const run = useCallback((p: Promise<unknown>) => {
    count.current++;
    setBusy(true);
    const started = Date.now();
    const done = () => { setTimeout(() => { if (--count.current === 0) setBusy(false); }, Math.max(0, 350 - (Date.now() - started))); };
    p.then(done, done);
  }, []);
  return [busy, run];
}
