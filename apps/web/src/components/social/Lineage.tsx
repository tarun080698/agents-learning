"use client";

import { Copy, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useState } from "react";

const KEY = (tripId: string) => `lineage-dismissed:${tripId}`;

/**
 * A slim line under the trip bar of a copied trip: where it came from, with a way back to the original. Dismissed
 * once, it stays dismissed for that trip on this device. Shown only after reading that choice, so it never flashes.
 */
export function LineageBanner({ tripId, lineage }: { tripId: string; lineage: { shareToken: string; title: string } }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let off = false;
    try { off = localStorage.getItem(KEY(tripId)) === "1"; } catch { /* private mode: show it */ }
    setShown(!off);
  }, [tripId]);
  const dismiss = () => {
    setShown(false);
    try { localStorage.setItem(KEY(tripId), "1"); } catch { /* fine */ }
  };
  return (
    <AnimatePresence initial={false}>
      {shown ? (
        <motion.div
          key="lineage" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.2, ease: [0.2, 0.7, 0.2, 1] }} className="overflow-hidden border-b border-line bg-sunken"
          data-testid="lineage-banner"
        >
          <div className="flex min-h-11 items-center gap-2.5 pl-4 pr-1.5 text-[13px] desk:pl-6">
            <Copy size={14} className="shrink-0 text-ink-3" aria-hidden />
            <p className="min-w-0 flex-1 truncate text-ink-2">
              Copied from{" "}
              <Link href={`/share/${encodeURIComponent(lineage.shareToken)}`} className="font-semibold text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink">{lineage.title}</Link>
            </p>
            <button type="button" onClick={dismiss} aria-label="Hide where this trip was copied from" className="tap grid size-9 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-surface hover:text-ink"><X size={15} /></button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
