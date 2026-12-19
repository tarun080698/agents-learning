"use client";

import type { PriceLockItem, PriceLockState, PriceLockView } from "@trip/protocol";
import { CircleCheck, Clock, Hourglass, LockKeyhole, ShieldCheck } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TestModeLabel } from "@/components/social/CommerceBits";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { idempotencyKey, money, useCommerceConfig } from "@/lib/social/commerce";
import { buyPriceLock, confirmPriceLock, fetchPriceLock } from "@/lib/social/commerceTrip";
import { useNow, useSlow } from "./hooks";
import { announceBand, countdown, coverLeft, lockScreen, termsLines, tickEvery } from "./logic";

const SHELL = "rounded-[22px] border border-line bg-surface shadow-card";
const LABEL = "font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-ink-3";

/** "Sat, Dec 21, 3:42 PM EST": the end of a lock, in the traveler's own time. */
const until = (iso: string | null): string => {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(d);
};
const day = (iso: string | null): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d) : "";
};

function Head({ icon, tone, eyebrow, title, children, demo }: { icon: ReactNode; tone: "accent" | "ok" | "neutral"; eyebrow: ReactNode; title: string; children?: ReactNode; demo?: boolean }) {
  return (
    <div className="flex items-start gap-3">
      <span className={cn("grid size-11 shrink-0 place-items-center rounded-full", tone === "ok" ? "bg-ok-soft text-ok" : tone === "accent" ? "bg-accent-soft text-accent-deep" : "bg-sunken text-ink-2")}>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2"><p className="eyebrow">{eyebrow}</p>{demo ? <TestModeLabel className="!px-2 !py-0.5 !text-[10px]" /> : null}</div>
        <h2 className="font-display text-[26px] leading-tight desk:text-[28px]">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function Items({ items, label }: { items: PriceLockItem[]; label: string }) {
  if (items.length === 0) return null;
  return (
    <ul className="divide-y divide-line rounded-2xl border border-line bg-paper/40" aria-label={label}>
      {items.map((i) => (
        <li key={i.itemRef} className="flex items-baseline justify-between gap-3 px-3.5 py-2.5 text-[14px]" data-testid="lock-item">
          <span className="min-w-0 truncate">{i.label}</span>
          <span className="shrink-0 font-mono font-medium tnum">{money(i.price)}</span>
        </li>
      ))}
    </ul>
  );
}

function Fact({ label, value, note, big }: { label: string; value: string; note?: string; big?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className={LABEL}>{label}</dt>
      <dd className={cn("mt-1 leading-none tnum", big ? "font-display text-[34px]" : "font-display text-[28px]")}>{value}</dd>
      {note ? <dd className="mt-1 text-[12px] leading-snug text-ink-3">{note}</dd> : null}
    </div>
  );
}

/**
 * Price Lock on a copy of someone's trip, in checkout: a fee holds today's prices for a few days; booked through
 * checkout in that time, any rise is covered and the fee counts toward the booking. Shows the offer, the active lock
 * with its countdown, or how it ended. Renders nothing when Price Lock does not apply to the trip.
 */
export function PriceLockCard({ tripId, onStart, starting, canStart, orderState, refreshKey, className }: {
  tripId: string;
  /** Begin checkout (get today's prices): what "book at the locked prices" does. */
  onStart?: () => void;
  starting?: boolean;
  /** Checkout is at its first step, so it can be started from here. */
  canStart?: boolean;
  /** The open order, if any: whether the lock is applied to it yet. */
  orderState?: { status: string; priceLockId: string | null } | null;
  /** Changes when an order is paid or cancelled, so a used lock reads as used. */
  refreshKey?: string | number | null;
  className?: string;
}) {
  const config = useCommerceConfig();
  const reduce = useReducedMotion();
  const [state, setState] = useState<PriceLockState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"buy" | "confirm" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const n = ++seq.current;
    const r = await fetchPriceLock(tripId);
    if (n !== seq.current) return;
    setLoading(false);
    if (r.ok) { setState(r.data); setLoadError(null); } else setLoadError(r.error);
  }, [tripId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshKey is the trigger
  useEffect(() => { void load(); }, [load, refreshKey]);

  const active = state?.lock?.status === "active";
  const now = useNow(active, (n) => tickEvery((state?.lock?.expiresAt ? new Date(state.lock.expiresAt).getTime() : n) - n));
  const screen = useMemo(() => lockScreen(state, now), [state, now]);
  const left = screen.kind === "active" ? countdown(screen.lock?.expiresAt, now) : null;
  const slow = useSlow(loading);

  // The clock ran out: ask the server, which marks it ended.
  const ran = useRef<string | null>(null);
  useEffect(() => {
    if (screen.kind === "expired" && screen.lock?.status === "active" && ran.current !== screen.lock.id) { ran.current = screen.lock.id; void load(); }
  }, [screen, load]);

  const buy = async () => {
    setBusy("buy"); setError(null);
    const r = await buyPriceLock(tripId, { idempotencyKey: idempotencyKey() });
    if (!r.ok) { setBusy(null); setError(r.error); if (r.code === "already_locked" || r.code === "not_available") void load(); return; }
    let lock: PriceLockView = r.data;
    // Sandbox: the test payment is confirmed on the server. Mock pays at once.
    if (lock.status === "pending" && config?.mode === "sandbox") {
      const c = await confirmPriceLock(lock.id, { testCard: true });
      if (c.ok) lock = c.data; else setError(c.error);
    }
    setState((s) => (s ? { ...s, lock } : s));
    setBusy(null);
    void load();
  };
  const confirm = async () => {
    const lock = state?.lock;
    if (!lock) return;
    setBusy("confirm"); setError(null);
    const c = await confirmPriceLock(lock.id, { testCard: config?.mode === "sandbox" ? true : undefined });
    setBusy(null);
    if (!c.ok) { setError(c.error); return; }
    setState((s) => (s ? { ...s, lock: c.data } : s));
    void load();
  };

  if (loading) return slow ? <div className={cn("skeleton h-36", SHELL, className)} role="status" aria-label="Loading Price Lock" /> : null;
  if (loadError && !state) {
    return (
      <div className={cn("flex items-center justify-between gap-3 rounded-[22px] border border-dashed border-line-strong px-4 py-3.5 text-[14px] text-ink-2", className)} role="alert" data-testid="price-lock-error">
        <span>{loadError}</span>
        <button type="button" onClick={() => { setLoading(true); void load(); }} className="inline-flex h-11 shrink-0 items-center rounded-full border border-line-strong px-4 text-[13.5px] font-semibold hover:bg-sunken desk:h-10">Try again</button>
      </div>
    );
  }
  if (screen.kind === "hidden" || !state) return null;

  const demo = Boolean(config?.demo || screen.lock?.demo);
  const quote = state.quote;
  const lock = screen.lock;
  const appears = reduce ? { opacity: 0 } : { opacity: 0, y: 8 };

  const offer = screen.canBuy && quote.fee && quote.total && quote.cover ? (
    <motion.section key="offer" initial={appears} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className={cn(SHELL, "p-4 desk:p-5")} aria-labelledby="lock-offer-h" data-testid="price-lock" data-state="offer">
      <Head icon={<LockKeyhole size={20} aria-hidden />} tone="accent" eyebrow="Price Lock" demo={demo} title={`Hold today's prices for ${quote.hours} hours`}>
        <p id="lock-offer-h" className="sr-only">Price Lock offer</p>
        <p className="mt-1 text-[14px] leading-snug text-ink-2">If a stay costs more when you book here, we pay the rise, up to {money(quote.cover)}. The fee counts toward your booking.</p>
      </Head>
      <dl className="mt-5 grid grid-cols-3 gap-3 border-y border-dashed border-line py-4">
        <Fact label="Fee" value={money(quote.fee, { exact: true })} big />
        <Fact label="We cover up to" value={money(quote.cover)} />
        <Fact label="Locks" value={money(quote.total)} note={`${quote.items.length} ${quote.items.length === 1 ? "stay" : "stays"}`} />
      </dl>
      <div className="mt-4 space-y-1.5">
        <p className={LABEL}>What is locked</p>
        <Items items={quote.items} label="What a Price Lock holds" />
      </div>
      <div className="mt-4 rounded-2xl bg-paper/70 p-3.5" data-testid="lock-terms">
        <div className="flex items-baseline justify-between gap-3"><p className={LABEL}>The terms</p><p className="font-mono text-[10.5px] text-ink-3">Version {quote.termsVersion}</p></div>
        <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed text-ink-2">
          {termsLines(quote.terms).map((t) => <li key={t}>{t}</li>)}
        </ul>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="primary" size="lg" className="w-full min-[520px]:w-auto" icon={<LockKeyhole size={16} />} disabled={busy != null} onClick={() => void buy()} data-testid="lock-buy">
          {busy === "buy" ? "Locking…" : `Pay ${money(quote.fee, { exact: true })} and lock prices`}
        </Button>
        <p className="text-[12.5px] leading-snug text-ink-3">{demo && config?.payments === "mock" ? "Test mode: no card is charged. " : ""}By paying you accept these terms.</p>
      </div>
      {error ? <p className="mt-3 rounded-2xl border border-bad/30 bg-bad-soft px-3.5 py-2.5 text-[13.5px]" role="alert" data-testid="lock-error">{error}</p> : null}
    </motion.section>
  ) : null;

  let main: ReactNode = null;
  if (screen.kind === "active" && lock && left) {
    const inOrder = orderState && (orderState.status === "quoted" || orderState.status === "held");
    main = (
      <motion.section key="active" initial={appears} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className={cn(SHELL, "p-4 desk:p-5")} aria-labelledby="lock-active-h" data-testid="price-lock" data-state="active">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="min-w-0 flex-1 basis-[260px]">
            <Head icon={<ShieldCheck size={20} aria-hidden />} tone="ok" eyebrow="Price Lock" demo={demo} title="Your prices are locked">
              <p id="lock-active-h" className="sr-only">Active Price Lock</p>
              <p className="mt-1 text-[14px] leading-snug text-ink-2">Book these through checkout before it ends. A price that rose is covered; the fee counts toward the booking.</p>
            </Head>
          </div>
          <div className={cn("rounded-2xl px-4 py-2.5", left.urgent ? "bg-accent-soft text-accent-deep" : "bg-ok-soft text-ok")} role="timer" aria-label="Time left on your Price Lock" data-testid="lock-countdown">
            <p className="font-mono text-[10px] font-medium uppercase tracking-[0.1em]">Time left</p>
            <p className="flex items-center gap-1.5 font-mono text-[24px] font-medium leading-tight tnum"><Clock size={17} aria-hidden /><span>{left.short}</span></p>
          </div>
        </div>
        <p className="sr-only" role="status" aria-live="polite">{announceBand(left.ms)}</p>
        <p className="mt-3 text-[13px] text-ink-2">Ends <span className="font-mono font-medium text-ink">{until(lock.expiresAt)}</span></p>
        <dl className="mt-4 grid grid-cols-2 gap-3 border-y border-dashed border-line py-4">
          <Fact label="Fee paid" value={money(lock.fee, { exact: true })} note="Counts toward your booking" />
          <Fact label="Cover left" value={money({ minor: coverLeft(lock), currency: lock.cover.currency })} note={`of ${money(lock.cover)} for price rises`} />
        </dl>
        <div className="mt-4 space-y-1.5"><p className={LABEL}>Locked prices</p><Items items={lock.items} label="Locked prices" /></div>
        {inOrder ? (
          <p className="mt-4 text-[13.5px] text-ink-2" data-testid="lock-in-order">
            {orderState.priceLockId === lock.id ? "Your lock is applied to the order below." : "Your lock is applied when you hold the prices below."}
          </p>
        ) : canStart && onStart ? (
          <div className="mt-4">
            <Button variant="primary" size="lg" className="w-full min-[520px]:w-auto" disabled={starting} onClick={onStart} data-testid="lock-book">{starting ? "Checking prices…" : "Book at the locked prices"}</Button>
          </div>
        ) : null}
        {error ? <p className="mt-3 rounded-2xl border border-bad/30 bg-bad-soft px-3.5 py-2.5 text-[13.5px]" role="alert">{error}</p> : null}
      </motion.section>
    );
  } else if (screen.kind === "pending" && lock) {
    const stripe = config?.mode !== "sandbox";
    main = (
      <motion.section key="pending" initial={appears} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className={cn(SHELL, "p-4 desk:p-5")} aria-labelledby="lock-pending-h" data-testid="price-lock" data-state="pending">
        <Head icon={<Hourglass size={20} aria-hidden />} tone="neutral" eyebrow="Price Lock" demo={demo} title="Waiting for the fee">
          <p id="lock-pending-h" className="sr-only">Price Lock payment pending</p>
          <p className="mt-1 text-[14px] leading-snug text-ink-2">The {money(lock.fee, { exact: true })} fee has not gone through yet. The lock starts when it does. An unpaid lock is cancelled after an hour.</p>
        </Head>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button variant="solid" size="lg" disabled={busy != null || stripe} onClick={() => void confirm()} data-testid="lock-confirm">{busy === "confirm" ? "Confirming…" : "Confirm the payment"}</Button>
          {stripe ? <p className="text-[12.5px] text-ink-3">The card step is not available in this build.</p> : null}
        </div>
        {error ? <p className="mt-3 rounded-2xl border border-bad/30 bg-bad-soft px-3.5 py-2.5 text-[13.5px]" role="alert">{error}</p> : null}
      </motion.section>
    );
  } else if (screen.kind === "used" && lock) {
    main = (
      <motion.section key="used" initial={appears} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className={cn(SHELL, "p-4 desk:p-5")} aria-labelledby="lock-used-h" data-testid="price-lock" data-state="used">
        <Head icon={<CircleCheck size={20} aria-hidden />} tone="ok" eyebrow="Price Lock" demo={demo} title="Your lock was used">
          <p id="lock-used-h" className="sr-only">Price Lock used</p>
          <p className="mt-1 text-[14px] leading-snug text-ink-2">
            {lock.usedAt ? `Used ${day(lock.usedAt)}. ` : ""}
            {lock.covered.minor > 0 ? <>It covered <b className="font-semibold text-ok">{money(lock.covered, { exact: true })}</b> of price rises, and the fee counted toward your booking.</> : "No price went up, so there was nothing to cover. The fee counted toward your booking."}
          </p>
        </Head>
      </motion.section>
    );
  } else if (screen.kind === "expired" && lock) {
    main = (
      <motion.section key="expired" initial={appears} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className={cn("rounded-[22px] border border-line bg-sunken p-4 desk:p-5")} aria-labelledby="lock-expired-h" data-testid="price-lock" data-state="expired">
        <Head icon={<Hourglass size={20} aria-hidden />} tone="neutral" eyebrow="Price Lock" demo={demo} title="Your lock ended">
          <p id="lock-expired-h" className="sr-only">Price Lock ended</p>
          <p className="mt-1 text-[14px] leading-snug text-ink-2">It ended {until(lock.expiresAt)}. The {money(lock.fee, { exact: true })} fee was kept, as the terms say. Prices are back to today&apos;s.</p>
        </Head>
      </motion.section>
    );
  }

  return (
    <div className={cn("space-y-3", className)}>
      <AnimatePresence initial={false}>{main}</AnimatePresence>
      <AnimatePresence initial={false}>{offer}</AnimatePresence>
    </div>
  );
}
