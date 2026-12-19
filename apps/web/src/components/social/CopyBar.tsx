"use client";

import { ArrowRight, Copy } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * The page's one big action, always within thumb's reach: what the trip costs a person, and "Copy this trip".
 * It rides above the home indicator on phones and floats as a pill on wider screens.
 */
export function CopyBar({ price, note, onCopy, label = "Copy this trip", secondary, className }: {
  price: string | null; note: string; onCopy: () => void; label?: string; secondary?: ReactNode; className?: string;
}) {
  const still = useReducedMotion();
  return (
    <>
      <div className="h-28" aria-hidden />
      <motion.div
        initial={{ y: 90, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={still ? { duration: 0 } : { type: "spring", stiffness: 300, damping: 32, delay: 0.4 }}
        className={cn("pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pb-[calc(env(safe-area-inset-bottom)+10px)] desk:pb-6", className)}
        role="region" aria-label={label} data-testid="copy-bar"
      >
        <div className="pointer-events-auto mx-auto flex max-w-[640px] items-center gap-3 rounded-full bg-ink p-1.5 pl-5 text-paper shadow-pop">
          <div className="min-w-0 flex-1 leading-tight">
            {price ? <div className="truncate font-display text-[22px] leading-none tnum">{price}<span className="ml-1.5 font-sans text-[12px] font-medium opacity-70">per person</span></div> : null}
            <div className={cn("truncate text-[12px] opacity-75", price && "mt-1")}>{note}</div>
          </div>
          {secondary}
          <button
            type="button" onClick={onCopy}
            className="inline-flex h-12 shrink-0 items-center gap-2 rounded-full bg-accent px-5 text-[15px] font-semibold text-accent-ink shadow-[0_1px_0_rgb(255_255_255/0.25)_inset] transition-[transform,background-color] duration-100 hover:bg-accent-deep active:scale-[0.96]"
            data-testid="copy-cta"
          >
            <Copy size={16} aria-hidden className="max-[360px]:hidden" />{label}<ArrowRight size={16} aria-hidden className="hidden min-[420px]:block" />
          </button>
        </div>
      </motion.div>
    </>
  );
}
