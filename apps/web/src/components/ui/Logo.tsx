import Link from "next/link";
import { cn } from "@/lib/cn";

/** The mark: a lantern-red sun over a horizon line. */
export function Mark({ size = 26, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden>
      <circle cx="16" cy="14" r="9" fill="var(--accent)" />
      <path d="M3 22.5h26" stroke="var(--ink)" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M8 27h16" stroke="var(--ink)" strokeWidth="2.2" strokeLinecap="round" opacity=".45" />
    </svg>
  );
}

export function Logo({ href = "/", compact, className }: { href?: string; compact?: boolean; className?: string }) {
  return (
    <Link href={href} className={cn("inline-flex items-center gap-2 rounded-lg", className)} aria-label="Trip Studio home">
      <Mark />
      {compact ? null : <span className="display text-[22px] leading-none">Trip Studio</span>}
    </Link>
  );
}
