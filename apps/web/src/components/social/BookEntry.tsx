import { BookOpen } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/cn";

/** The printed book of a published post: an A5 book to print or save as a PDF. */
export const bookHref = (shareToken: string): string => `/share/${encodeURIComponent(shareToken)}/book`;

/**
 * "Print this trip as a book", for the author only: a quiet card beside their post. `compact` drops the card and
 * leaves the link, for places that already frame it (the "It's up" sheet).
 */
export function BookEntry({ shareToken, compact, className }: { shareToken: string; compact?: boolean; className?: string }) {
  const link = (
    <Link
      href={bookHref(shareToken)}
      className={cn("inline-flex h-11 items-center gap-2 rounded-full px-4 text-[14px] font-semibold transition-colors hover:bg-sunken", compact ? "text-ink-2 hover:text-ink" : "border border-line-strong desk:h-10", compact && className)}
      data-testid="book-link"
    >
      <BookOpen size={15} aria-hidden />Print this trip as a book
    </Link>
  );
  if (compact) return link;
  return (
    <div className={cn("rounded-[22px] border border-dashed border-line-strong px-4 py-4 desk:px-5", className)} data-testid="book-card">
      <p className="eyebrow mb-1.5">Only you see this</p>
      <p className="font-display text-[24px] leading-[1.05]">Keep it on a shelf</p>
      <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">An A5 book of your photos, moments and days, with the route map. Print it at home or save it as a PDF.</p>
      <div className="mt-3">{link}</div>
    </div>
  );
}
