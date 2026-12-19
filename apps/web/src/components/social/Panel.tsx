"use client";

import { X } from "lucide-react";
import { AnimatePresence, motion, useDragControls, useReducedMotion } from "motion/react";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { useHydrated } from "@/lib/useHydrated";

const WIDE = "(min-width: 781px)";
const watchWidth = (notify: () => void) => { const mq = window.matchMedia(WIDE); mq.addEventListener("change", notify); return () => mq.removeEventListener("change", notify); };

/**
 * A bottom sheet on phones and a centred dialog from 781 px. Forms live in here, so only the grabber drags the sheet
 * down: scrolling a field never closes it. Escape and the backdrop close it; focus returns to what opened it.
 */
export function Panel({ open, onClose, title, eyebrow, children, footer, wide, testId }: {
  open: boolean; onClose: () => void; title: string; eyebrow?: string; children: ReactNode;
  /** Stays pinned at the bottom of the sheet (the main action). */
  footer?: ReactNode; wide?: boolean; testId?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useDragControls();
  // Read at once, not after an effect: a sheet that mounts on tap starts as the right kind. (If it started as the
  // dialog and was switched to the sheet a moment later, its fade-in would stop half way and leave it see-through.)
  const desk = useSyncExternalStore(watchWidth, () => window.matchMedia(WIDE).matches, () => true);
  const still = useReducedMotion();
  const hydrated = useHydrated();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const t = requestAnimationFrame(() => panel.current?.focus({ preventScroll: true }));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); close.current(); }
      if (e.key === "Tab" && panel.current) {
        // Keep the keyboard inside the dialog.
        const f = Array.from(panel.current.querySelectorAll<HTMLElement>("a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex='-1'])")).filter((el) => el.offsetParent !== null);
        if (f.length === 0) return;
        const first = f[0]!, last = f[f.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    return () => { cancelAnimationFrame(t); document.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; prev?.focus?.({ preventScroll: true }); };
  }, [open]);

  if (!hydrated) return null;
  const sheet = !desk;
  const spring = still ? { duration: 0 } : { type: "spring" as const, stiffness: 420, damping: 40 };

  return createPortal(
    <AnimatePresence>
      {open ? (
        <div className={cn("fixed inset-0 z-[75] flex", sheet ? "items-end" : "items-center justify-center p-6")} data-testid={testId}>
          <motion.div className="absolute inset-0 bg-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: still ? 0 : 0.18 }} onClick={onClose} aria-hidden />
          <motion.div
            ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
            initial={sheet ? { y: "100%" } : { opacity: 0, y: 16, scale: 0.98 }}
            animate={sheet ? { y: 0 } : { opacity: 1, y: 0, scale: 1 }}
            exit={sheet ? { y: "100%" } : { opacity: 0, y: 10, scale: 0.98 }}
            transition={spring}
            drag={sheet ? "y" : false} dragListener={false} dragControls={drag}
            dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 0.6 }}
            onDragEnd={(_e, info) => { if (info.offset.y > 90 || info.velocity.y > 600) onClose(); }}
            className={cn(
              "relative flex max-h-[min(92dvh,860px)] w-full flex-col bg-surface shadow-pop outline-none",
              sheet ? "rounded-t-[26px] border-t border-line" : cn("rounded-[26px] border border-line", wide ? "max-w-[640px]" : "max-w-[520px]"),
            )}
          >
            <div className="shrink-0 px-5 pb-2 pt-2.5 desk:px-6 desk:pt-5" onPointerDown={(e) => { if (sheet) drag.start(e); }} style={{ touchAction: sheet ? "none" : undefined }}>
              {sheet ? <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-line-strong" aria-hidden /> : null}
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  {eyebrow ? <p className="eyebrow mb-1">{eyebrow}</p> : null}
                  <h2 className="display text-[28px] leading-[1.05] desk:text-[32px]">{title}</h2>
                </div>
                <button type="button" onClick={onClose} aria-label="Close" className="tap -mr-1.5 grid size-10 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-sunken hover:text-ink"><X size={18} /></button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4 scroll-thin desk:px-6">{children}</div>
            {footer ? <div className="shrink-0 border-t border-line bg-surface px-5 pb-[calc(env(safe-area-inset-bottom)+14px)] pt-3 desk:rounded-b-[26px] desk:px-6 desk:pb-5">{footer}</div> : <div className="h-[env(safe-area-inset-bottom)] shrink-0" />}
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
