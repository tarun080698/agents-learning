"use client";

import { useEffect, useRef, useState } from "react";
import { auditPlacements, measurePlacements, MIN_PRINT_PPI } from "@/lib/media/printRes";

/*
 * Measures the book's photos where they are placed, once they have loaded, and writes the result on the book's root
 * (data-images, data-low-res, data-min-ppi, then data-audit="done"). The worker reads those from the print files'
 * pages and flags small photos; on the screen book the same numbers become a note in the toolbar and in the order
 * sheet, before anyone pays for a soft page. Renders nothing on the page itself.
 */

export function ImageAudit({ chip = false }: { chip?: boolean }) {
  const mark = useRef<HTMLSpanElement>(null);
  const [low, setLow] = useState(0);

  useEffect(() => {
    const root = mark.current?.closest<HTMLElement>(".tsb");
    if (!root) return;
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      const result = measurePlacements(root);
      if (result) {
        const a = auditPlacements(result);
        root.dataset.images = String(a.images);
        root.dataset.lowRes = String(a.low);
        root.dataset.minPpi = String(a.minPpi ?? 0);
        setLow(a.low);
      }
      root.dataset.audit = "done";
      window.dispatchEvent(new Event("tsb:audit"));
    };
    const waiting = [...root.querySelectorAll("img")].filter((i) => !i.complete);
    if (waiting.length === 0) { run(); return; }
    let left = waiting.length;
    const one = () => { left -= 1; if (left <= 0) run(); };
    for (const i of waiting) { i.addEventListener("load", one, { once: true }); i.addEventListener("error", one, { once: true }); }
    // A picture that never answers must not hold the audit up.
    const t = window.setTimeout(run, 15_000);
    return () => { window.clearTimeout(t); done = true; };
  }, []);

  return (
    <>
      <span ref={mark} hidden />
      {chip && low > 0 ? (
        <span className="tsb-chip tsb-chip-warn" title={`${low === 1 ? "One photo prints" : `${low} photos print`} below ${MIN_PRINT_PPI} dpi, so it may look soft on paper. Use a larger original.`} data-testid="book-low-res">
          {low === 1 ? "1 small photo" : `${low} small photos`}
        </span>
      ) : null}
    </>
  );
}
