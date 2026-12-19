"use client";

import type { NotificationItem } from "@trip/protocol";
import {
  Banknote, Bell, CheckCheck, CircleDollarSign, Crown, HandCoins, Lock, Copy, Luggage, MessageCircleQuestion, MessageCircleReply, ShieldCheck, Sparkles,
  Ticket, TrendingDown, Users, Vote, type LucideIcon,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { Avatar } from "@/components/social/Bits";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { relativeTime } from "@/lib/format";
import { fetchNotifications, markRead } from "@/lib/social/api";
import { pingNotifications, useSentinel } from "@/lib/social/hooks";

type Tone = "accent" | "ok" | "info" | "warn" | "ink";
const KIND: Record<NotificationItem["kind"], { icon: LucideIcon; tone: Tone; label: string }> = {
  copied: { icon: Copy, tone: "accent", label: "Copied your trip" },
  booked_copy: { icon: Ticket, tone: "ok", label: "Booked a copy" },
  new_post: { icon: Sparkles, tone: "ink", label: "New trip" },
  question: { icon: MessageCircleQuestion, tone: "info", label: "Question" },
  answer: { icon: MessageCircleReply, tone: "info", label: "Answer" },
  tick: { icon: ShieldCheck, tone: "accent", label: "Tick" },
  credit: { icon: CircleDollarSign, tone: "ok", label: "Travel credit" },
  koolee: { icon: Luggage, tone: "warn", label: "Bag pickup" },
  group_join: { icon: Users, tone: "info", label: "Group" },
  group_vote: { icon: Vote, tone: "info", label: "Group vote" },
  price_drop: { icon: TrendingDown, tone: "ok", label: "Price drop" },
  booking: { icon: Ticket, tone: "ok", label: "Booking" },
  payout: { icon: Banknote, tone: "ok", label: "Payout" },
  price_lock: { icon: Lock, tone: "info", label: "Price lock" },
  plus: { icon: Crown, tone: "accent", label: "Plus" },
  settlement: { icon: HandCoins, tone: "info", label: "Settled up" },
};
const TONE: Record<Tone, string> = {
  accent: "bg-accent-soft text-accent-deep",
  ok: "bg-ok-soft text-ok",
  info: "bg-info-soft text-info",
  warn: "bg-warn-soft text-warn",
  ink: "bg-sunken text-ink",
};
const kindOf = (k: string) => KIND[k as NotificationItem["kind"]] ?? { icon: Bell, tone: "ink" as Tone, label: "Update" };

function groupOf(iso: string): "Today" | "This week" | "Earlier" {
  const t = new Date(iso).getTime();
  const start = new Date(); start.setHours(0, 0, 0, 0);
  if (t >= start.getTime()) return "Today";
  if (Date.now() - t < 7 * 86_400_000) return "This week";
  return "Earlier";
}

function Row({ n, onOpen }: { n: NotificationItem; onOpen: (n: NotificationItem) => void }) {
  const k = kindOf(n.kind);
  const Icon = k.icon;
  const body = (
    <>
      <span className="relative mt-0.5 shrink-0">
        {n.actor ? <Avatar person={n.actor} size={44} /> : <span className={cn("grid size-11 place-items-center rounded-full", TONE[k.tone])}><Icon size={19} aria-hidden /></span>}
        {n.actor ? <span className={cn("absolute -bottom-1 -right-1 grid size-[22px] place-items-center rounded-full ring-2 ring-surface", TONE[k.tone])} aria-hidden><Icon size={12} /></span> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block text-[14.5px] leading-snug", n.read ? "text-ink-2" : "text-ink")}>{n.text}</span>
        <span className="mt-1 block text-[12.5px] text-ink-3"><span className="sr-only">{k.label}, </span><time dateTime={n.createdAt} suppressHydrationWarning>{relativeTime(n.createdAt)}</time>{n.read ? "" : <span className="sr-only">, unread</span>}</span>
      </span>
      {n.read ? null : <span className="mt-2 size-2.5 shrink-0 rounded-full bg-accent" aria-hidden />}
    </>
  );
  const cls = cn("flex w-full items-start gap-3 rounded-2xl px-3 py-3 text-left transition-colors", n.read ? "hover:bg-sunken" : "bg-accent-soft/45 hover:bg-accent-soft/70");
  return n.href ? (
    <Link href={n.href} onClick={() => onOpen(n)} className={cls} data-testid="notification" data-read={n.read}>{body}</Link>
  ) : (
    <button type="button" onClick={() => onOpen(n)} className={cls} data-testid="notification" data-read={n.read}>{body}</button>
  );
}

function Skeleton() {
  return (
    <ul className="space-y-1" aria-hidden>
      {[0, 1, 2, 3, 4].map((i) => (
        <li key={i} className="flex items-start gap-3 px-3 py-3">
          <span className="skeleton size-11 shrink-0 rounded-full" />
          <span className="flex-1 space-y-2 pt-1"><span className="skeleton block h-3.5 w-[85%] rounded" /><span className="skeleton block h-3.5 w-[55%] rounded" /><span className="skeleton block h-3 w-16 rounded" /></span>
        </li>
      ))}
    </ul>
  );
}

type State = { status: "loading" | "ready" | "more" | "error" | "guest"; items: NotificationItem[]; next: string | null; unread: number; message?: string };

/**
 * What happened to the trips you posted: copies, bookings of copies, questions, ticks and credit. Tapping one marks it
 * read and opens what it is about. `initial` is for fixtures; the live page loads its own.
 */
export function Notifications({ initial }: { initial?: { items: NotificationItem[]; next: string | null } }) {
  const toast = useToast();
  const still = useReducedMotion();
  const [s, setS] = useState<State>(() => initial ? { status: "ready", items: initial.items, next: initial.next, unread: initial.items.filter((n) => !n.read).length } : { status: "loading", items: [], next: null, unread: 0 });
  const sentinel = useRef<HTMLDivElement>(null);

  const load = useCallback(async (cursor: string | null) => {
    setS((p) => ({ ...p, status: cursor ? "more" : "loading" }));
    const res = await fetchNotifications(cursor);
    if (!res.ok) {
      setS((p) => ({ ...p, status: res.code === "guest" ? "guest" : "error", message: res.error }));
      return;
    }
    setS((p) => ({ status: "ready", items: cursor ? [...p.items, ...res.data.items.filter((n) => !p.items.some((x) => x.id === n.id))] : res.data.items, next: res.data.next, unread: res.data.unread }));
  }, []);
  useEffect(() => { if (!initial) void load(null); }, [initial, load]);
  useSentinel(sentinel, () => { if (s.status === "ready" && s.next) void load(s.next); }, s.status === "ready" && s.next != null);

  const open = (n: NotificationItem) => {
    if (n.read) return;
    setS((p) => ({ ...p, items: p.items.map((x) => (x.id === n.id ? { ...x, read: true } : x)), unread: Math.max(0, p.unread - 1) }));
    if (initial) return;
    void markRead([n.id]).then((r) => { if (r.ok) pingNotifications(); });
  };
  const heading = useRef<HTMLHeadingElement>(null);
  const [said, setSaid] = useState("");
  const readAll = async () => {
    const before = s;
    setS((p) => ({ ...p, items: p.items.map((x) => ({ ...x, read: true })), unread: 0 }));
    // the button goes away once nothing is unread: keep the keyboard on the page, and say what happened
    heading.current?.focus();
    setSaid("All notifications marked as read");
    if (initial) return;
    const r = await markRead();
    if (!r.ok) { setS(before); setSaid(""); toast.error(r.error); return; }
    pingNotifications();
  };

  const groups = useMemo(() => {
    const out: { label: string; items: NotificationItem[] }[] = [];
    for (const n of s.items) {
      const g = groupOf(n.createdAt);
      const last = out[out.length - 1];
      if (last?.label === g) last.items.push(n); else out.push({ label: g, items: [n] });
    }
    return out;
  }, [s.items]);

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn tab={null} />
      <main className="mx-auto w-full max-w-[640px] px-4 pb-16 pt-6 desk:pt-10" data-testid="notifications">
        <div className="mb-5 flex items-end justify-between gap-3">
          <div>
            <p className="eyebrow mb-1.5">{s.unread > 0 ? `${s.unread} new` : "All caught up"}</p>
            <h1 ref={heading} tabIndex={-1} className="font-display text-[44px] leading-none tracking-[-0.02em] outline-none desk:text-[56px]">Notifications</h1>
          </div>
          {s.unread > 0 ? <Button variant="outline" size="sm" icon={<CheckCheck size={15} />} className="max-desk:h-11" onClick={() => void readAll()}>Mark all read</Button> : null}
        </div>

        <p className="sr-only" role="status">{said}</p>
        {s.status === "loading" ? <div role="status" aria-label="Loading notifications"><Skeleton /></div> : null}

        {s.status === "guest" ? (
          <div className="rounded-[22px] border border-line bg-surface p-6 text-center shadow-card">
            <h2 className="font-display text-[28px]">Notifications come with an account</h2>
            <p className="mx-auto mt-1.5 max-w-[40ch] text-[14.5px] text-ink-2">Save your trips to an account and you hear when someone copies, books or asks about one you posted.</p>
            <Link href="/login?next=%2Fnotifications" className="mt-4 inline-flex h-11 items-center rounded-full bg-accent px-5 text-[14px] font-semibold text-accent-ink">Create an account</Link>
          </div>
        ) : null}

        {s.status === "error" && s.items.length === 0 ? (
          <div className="rounded-[22px] border border-line bg-surface p-6 text-center shadow-card" role="alert">
            <p className="text-[15px] text-ink-2">{s.message ?? "Notifications did not load."}</p>
            <Button variant="solid" className="mt-3 max-desk:h-11" onClick={() => void load(null)}>Try again</Button>
          </div>
        ) : null}

        {s.status !== "loading" && s.status !== "guest" && !(s.status === "error" && s.items.length === 0) && s.items.length === 0 ? (
          <div className="rounded-[22px] border border-dashed border-line-strong px-6 py-10 text-center" data-testid="notifications-empty">
            <span className="mx-auto grid size-14 place-items-center rounded-full bg-sunken text-ink-2"><Bell size={22} aria-hidden /></span>
            <h2 className="mt-3 font-display text-[28px] leading-tight">Nothing yet</h2>
            <p className="mx-auto mt-1.5 max-w-[42ch] text-[14.5px] leading-relaxed text-ink-2">When someone copies a trip you posted, books their copy or asks you about it, you hear about it here.</p>
            <Link href="/trips" className="mt-4 inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[14px] font-semibold hover:border-ink">Post one of your trips</Link>
          </div>
        ) : null}

        {groups.map((g, gi) => (
          <section key={g.label} aria-labelledby={`ng-${gi}`} className="mb-5">
            <h2 id={`ng-${gi}`} className="eyebrow mb-1.5 px-3">{g.label}</h2>
            <ul className="space-y-1">
              {g.items.map((n, i) => (
                <motion.li key={n.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={still ? { duration: 0 } : { duration: 0.22, delay: Math.min(i, 8) * 0.03 }}>
                  <Row n={n} onOpen={open} />
                </motion.li>
              ))}
            </ul>
          </section>
        ))}

        {s.next ? <div ref={sentinel} className="h-px" aria-hidden /> : null}
        {s.status === "more" ? <div role="status" aria-label="Loading more"><Skeleton /></div> : null}
        {s.status === "error" && s.items.length > 0 ? (
          <div className="mt-2 flex items-center justify-center gap-3 text-[13.5px] text-ink-2" role="alert">
            {s.message ?? "More did not load."}
            <Button variant="outline" size="sm" className="max-desk:h-11" onClick={() => void load(s.next)}>Retry</Button>
          </div>
        ) : null}
      </main>
    </div>
  );
}
