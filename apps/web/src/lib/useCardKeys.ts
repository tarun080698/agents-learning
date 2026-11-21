"use client";

import { useEffect, useRef } from "react";

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

/**
 * Single-key shortcuts for the active card. Ignored while typing, with modifiers held, or when a button has
 * focus and the key is Enter/Space (so native activation is never doubled).
 */
export function useCardKeys(active: boolean, keys: Record<string, (() => void) | undefined>): void {
  const ref = useRef(keys);
  ref.current = keys;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (isTyping(e.target)) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const target = e.target as HTMLElement | null;
      if ((key === "Enter" || key === " ") && target && (target.tagName === "BUTTON" || target.tagName === "A" || target.getAttribute("role") === "button" || target.getAttribute("role") === "tab")) return;
      const fn = ref.current[key];
      if (!fn) return;
      e.preventDefault();
      fn();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
}
