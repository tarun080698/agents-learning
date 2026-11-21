"use client";

import { useEffect, type RefObject } from "react";

/**
 * Keeps a full-height screen above the on-screen keyboard. On iOS the keyboard covers the bottom of the layout
 * viewport without resizing it, so a composer pinned to the bottom of a 100dvh screen ends up underneath; the
 * browser then pans the whole page to reveal the field, pushing the top bar away. Here the screen is sized to
 * the *visual* viewport while a keyboard is up, and the pan is undone.
 * (Android resizes the layout viewport itself: see `interactiveWidget` in the root layout.)
 */
export function useKeyboardInset(ref: RefObject<HTMLElement | null>, mounted: boolean): void {
  useEffect(() => {
    const vv = window.visualViewport;
    const el = ref.current;
    if (!vv || !el) return;
    let raf = 0;
    const apply = () => {
      raf = 0;
      // A pinch zoom also shrinks the visual viewport: only act at scale 1, and only for a keyboard-sized gap.
      const covered = window.innerHeight - vv.height;
      const keyboard = Math.abs(vv.scale - 1) < 0.01 && covered > 120;
      if (keyboard) {
        el.style.setProperty("--app-h", `${Math.round(vv.height)}px`);
        if (window.scrollY !== 0 || vv.offsetTop !== 0) window.scrollTo(0, 0);
      } else {
        el.style.removeProperty("--app-h");
      }
      el.toggleAttribute("data-keyboard", keyboard);
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(apply); };
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    apply();
    return () => {
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
      if (raf) cancelAnimationFrame(raf);
      el.style.removeProperty("--app-h");
    };
  }, [ref, mounted]);
}
