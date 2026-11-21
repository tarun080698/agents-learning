"use client";

import { useEffect, useRef } from "react";

/** Escape closes whatever is open (an inline editor, a calendar, a tooltip). The innermost open thing wins. */
export function useEscape(open: boolean, onClose: () => void): void {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault(); // one Escape closes one thing
      ref.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
}
