"use client";

/** Opens the browser's print dialog; Chrome picks up the book's A5 page size from its @page rule. */
export function PrintButton({ className }: { className?: string }) {
  return (
    <button type="button" className={className} onClick={() => window.print()}>
      Print or save as PDF
    </button>
  );
}
