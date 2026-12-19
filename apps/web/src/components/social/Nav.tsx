"use client";

import { Bell, Compass, Luggage, Sparkles, UserRound, type LucideIcon } from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { useUnread } from "@/lib/social/hooks";

/* ------------------------------------------------------------------ segmented control */

/**
 * Tabs that look like a segmented switch: the highlight slides to the chosen one (a shared layout animation,
 * instant under reduced motion). Arrow keys move between them, as tabs should.
 */
export function Segmented<T extends string>({ options, value, onChange, label, className, idPrefix, controls }: {
  options: { id: T; label: ReactNode; title?: string }[]; value: T; onChange: (id: T) => void; label: string; className?: string;
  /** With `controls`, the tabs name the panel they switch: give the panel `id={controls}`, role="tabpanel" and `aria-labelledby={`${idPrefix}-${value}`}`. */
  idPrefix?: string; controls?: string;
}) {
  const generated = useId();
  const group = idPrefix ?? generated;
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const n = options.length;
    const j = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + n) % n;
    const next = options[j];
    if (!next) return;
    onChange(next.id);
    document.getElementById(`${group}-${next.id}`)?.focus();
  };
  return (
    <LayoutGroup id={group}>
      <div role="tablist" aria-label={label} className={cn("grid auto-cols-fr grid-flow-col gap-0.5 rounded-full border border-line bg-sunken/70 p-1", className)}>
        {options.map((o, i) => {
          const on = o.id === value;
          return (
            <button
              key={o.id} id={`${group}-${o.id}`} type="button" role="tab" aria-selected={on} aria-controls={controls} tabIndex={on ? 0 : -1} title={o.title}
              onClick={() => onChange(o.id)} onKeyDown={(e) => onKey(e, i)}
              className={cn("relative h-11 min-w-0 rounded-full px-3 text-[13.5px] font-semibold transition-colors duration-150 desk:h-10", on ? "text-paper" : "text-ink-2 hover:text-ink")}
              data-tab={o.id}
            >
              {on ? <motion.span layoutId="seg" className="absolute inset-0 rounded-full bg-ink shadow-[0_1px_2px_rgb(0_0_0/0.15)]" transition={{ type: "spring", stiffness: 520, damping: 40 }} aria-hidden /> : null}
              <span className="relative block truncate">{o.label}</span>
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}

/* ------------------------------------------------------------------ the bottom tab bar (phones) */

export type TabId = "timeline" | "plan" | "trips" | "you";
const TABS: { id: TabId; href: string; label: string; icon: LucideIcon }[] = [
  { id: "timeline", href: "/timeline", label: "Timeline", icon: Compass },
  { id: "plan", href: "/", label: "Plan", icon: Sparkles },
  { id: "trips", href: "/trips", label: "Trips", icon: Luggage },
  { id: "you", href: "/u/me", label: "You", icon: UserRound },
];

export function tabFor(pathname: string | null): TabId | null {
  if (!pathname) return null;
  if (pathname === "/") return "plan";
  if (pathname.startsWith("/timeline")) return "timeline";
  if (pathname === "/trips") return "trips";
  if (pathname === "/me" || pathname === "/u/me" || pathname === "/notifications") return "you";
  return null;
}

/** Phones only: the four top-level places, thumb-high, clear of the home indicator. */
export function TabBar({ active }: { active?: TabId | null }) {
  const pathname = usePathname();
  const current = active === undefined ? tabFor(pathname) : active;
  return (
    <nav
      aria-label="Sections" data-tabbar
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/92 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur-md desk:hidden"
    >
      <LayoutGroup id="tabbar">
        <ul className="mx-auto grid h-16 max-w-[520px] grid-cols-4">
          {TABS.map(({ id, href, label, icon: Icon }) => {
            const on = current === id;
            return (
              <li key={id} className="min-w-0">
                <Link href={href} aria-current={on ? "page" : undefined} className={cn("relative flex h-full flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors", on ? "text-ink" : "text-ink-3 hover:text-ink-2")} data-tab={id}>
                  <span className="relative grid h-8 w-14 place-items-center">
                    {on ? <motion.span layoutId="tab-pill" className="absolute inset-0 rounded-full bg-accent-soft" transition={{ type: "spring", stiffness: 520, damping: 42 }} aria-hidden /> : null}
                    <Icon size={20} strokeWidth={on ? 2.3 : 1.9} className={cn("relative", on && "text-accent-deep")} aria-hidden />
                  </span>
                  {label}
                </Link>
              </li>
            );
          })}
        </ul>
      </LayoutGroup>
    </nav>
  );
}

/* ------------------------------------------------------------------ the bell */

/** Unread count on a bell. Checked on focus and once a minute; silent if anything goes wrong. */
export function NotificationBell({ className }: { className?: string }) {
  const [unread] = useUnread(true);
  const pathname = usePathname();
  const on = pathname === "/notifications";
  return (
    <Link
      href="/notifications" aria-current={on ? "page" : undefined}
      aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} title="Notifications"
      className={cn("relative grid size-11 shrink-0 place-items-center rounded-full transition-colors desk:size-9", on ? "bg-ink text-paper" : "text-ink-2 hover:bg-sunken hover:text-ink", className)}
      data-testid="bell"
    >
      <Bell size={17} aria-hidden />
      {unread > 0 ? (
        <span key={unread} className="anim-pop absolute right-1 top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 font-mono text-[10px] font-medium leading-none text-accent-ink ring-2 ring-paper tnum desk:-right-0.5 desk:-top-0.5" aria-hidden data-testid="bell-count">
          {unread > 9 ? "9+" : unread}
        </span>
      ) : null}
    </Link>
  );
}
