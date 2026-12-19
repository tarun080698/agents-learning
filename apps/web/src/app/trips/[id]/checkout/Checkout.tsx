"use client";

import type { KooleeOffer, OrderItemView, OrderView, TripLinks } from "@trip/protocol";
import {
  ArrowLeft, ArrowUpRight, BedDouble, Check, Clock, CreditCard, Luggage, Plane, RotateCcw, Ticket, X,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GroupSplitSection } from "@/components/commerce/GroupSplit";
import { PriceLockCard } from "@/components/commerce/PriceLockCard";
import { Stepper, TestModeBanner, TestModeLabel } from "@/components/social/CommerceBits";
import { Panel } from "@/components/social/Panel";
import { PartnerLinks } from "@/components/social/PartnerLinks";
import { Button } from "@/components/ui/Button";
import { Pill } from "@/components/ui/Bits";
import { Logo } from "@/components/ui/Logo";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { relativeTime } from "@/lib/format";
import type { Result } from "@/lib/social/api";
import {
  cancelOrder, fetchKoolee, fetchOrder, fetchOrders, fetchTripLinks, holdOrder, idempotencyKey, isZero, money, payOrder,
  quoteCheckout, useCommerceConfig,
} from "@/lib/social/commerce";
import { supabaseBrowser } from "@/lib/supabase/client";

type Problem = { message: string; code: string | null };
const OPEN: ReadonlySet<OrderView["status"]> = new Set(["quoted", "held", "paying"]);

/** The server's sentence is meant to be shown; a few codes also get a next step. */
const NEXT: Record<string, string> = {
  hold_expired: "The hold ran out. Hold the prices again to carry on.",
  expired: "This checkout ran out of time. Start again for today's prices.",
  payment_incomplete: "The card was not accepted. Nothing was charged, and the prices are still held.",
  phone_needed: "The hotel needs a phone number for the booking.",
  nothing_to_book: "Every stay on this trip is already booked, so there is nothing to check out.",
  already_booked: "These are already booked.",
  not_bookable: "Only a locked trip that has not started yet can be booked here.",
  live_refused: "Booking is switched off right now. Nothing was charged.",
  missing_key: "Booking is switched off right now. Nothing was charged.",
  live_key_refused: "Booking is switched off right now. Nothing was charged.",
  test_key_in_live: "Booking is switched off right now. Nothing was charged.",
  bad_key: "Booking is switched off right now. Nothing was charged.",
};
const problemOf = (r: Extract<Result<unknown>, { ok: false }>): Problem => ({ message: r.error || (r.code ? NEXT[r.code] : null) || "That did not go through. Nothing was charged.", code: r.code });

const KIND_ICON: Record<OrderItemView["kind"], ReactNode> = {
  stay: <BedDouble size={17} aria-hidden />, flight: <Plane size={17} aria-hidden />, activity: <Ticket size={17} aria-hidden />, koolee: <Luggage size={17} aria-hidden />,
};

function ItemStatus({ i }: { i: OrderItemView }) {
  switch (i.status) {
    case "unavailable": return <Pill tone="bad">Sold out</Pill>;
    case "held": return <Pill tone="ok"><Clock size={12} aria-hidden />Held</Pill>;
    case "confirmed": return <Pill tone="ok"><Check size={12} aria-hidden />Booked</Pill>;
    case "failed": return <Pill tone="bad">Not booked</Pill>;
    case "cancelled": return <Pill>Cancelled</Pill>;
    case "handoff": return <Pill tone="info">On Koolee</Pill>;
    default: return null;
  }
}

function ItemRow({ i }: { i: OrderItemView }) {
  const off = i.status === "unavailable" || i.status === "failed" || i.status === "cancelled";
  return (
    <li className="py-3.5" data-testid="order-item" data-status={i.status} data-kind={i.kind}>
      <div className="flex items-start gap-3">
        <span className={cn("grid size-10 shrink-0 place-items-center rounded-full", off ? "bg-sunken text-ink-3" : "bg-accent-soft text-accent-deep")}>{KIND_ICON[i.kind]}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn("text-[15px] font-semibold leading-snug", off && "text-ink-3")}>{i.label}</span>
            <ItemStatus i={i} />
          </div>
          {i.detail ? <p className="mt-0.5 text-[13px] text-ink-3">{i.detail}</p> : null}
          {i.error ? <p className="mt-1 text-[13px] text-bad" role="note">{i.error}</p> : null}
          {i.confirmationCode ? <p className="mt-1 text-[12.5px] text-ink-2">Confirmation <span className="font-mono font-medium tracking-wide text-ink">{i.confirmationCode}</span></p> : null}
          {i.authorPrice ? (
            <p className="mt-1 text-[12.5px] text-ink-3">
              The traveler who made this trip paid {money(i.authorPrice)}.
              {i.matchCredit && !isZero(i.matchCredit) ? <> You get <b className="font-semibold text-ok">{money(i.matchCredit)}</b> back as demo credit{i.status === "confirmed" ? "" : " once it is booked"}.</> : null}
            </p>
          ) : null}
          {i.lockCredit && !isZero(i.lockCredit) ? (
            <p className="mt-1 text-[12.5px] text-ok" data-testid="item-lock-credit">Price Lock covers <b className="font-semibold tnum">{money(i.lockCredit)}</b> of the rise{i.status === "confirmed" ? "" : " once it is booked"}.</p>
          ) : null}
          {i.payOn === "partner" ? (
            <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
              Paid on Koolee&apos;s site, not here.
              {i.partnerHref && i.status !== "cancelled" ? <a href={i.partnerHref} target="_blank" rel="sponsored noopener" className="inline-flex h-9 items-center gap-1 rounded-full bg-ink px-3 text-[12.5px] font-semibold text-paper">Finish on Koolee<ArrowUpRight size={13} aria-hidden /><span className="sr-only">(opens Koolee in a new tab)</span></a> : null}
            </p>
          ) : null}
        </div>
        <div className="shrink-0 text-right">
          <p className={cn("text-[15px] font-semibold tnum", off && "text-ink-3 line-through")}>{money(i.price)}</p>
          {i.priceChanged ? <p className="text-[12px] text-ink-3 tnum"><span className="sr-only">was </span><s>{money(i.quoted)}</s></p> : null}
          {i.priceChanged ? <p className={cn("text-[11.5px] font-semibold", i.price.minor > i.quoted.minor ? "text-accent-deep" : "text-ok")}>{i.price.minor > i.quoted.minor ? "Went up" : "Went down"}</p> : null}
        </div>
      </div>
    </li>
  );
}

/** Seconds left on the earliest hold. */
function useCountdown(order: OrderView | null): number | null {
  const until = useMemo(() => {
    if (!order || order.status !== "held") return null;
    const t = order.items.filter((i) => i.status === "held" && i.holdExpiresAt).map((i) => new Date(i.holdExpiresAt!).getTime());
    return t.length > 0 ? Math.min(...t) : null;
  }, [order]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until == null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  return until == null ? null : Math.max(0, Math.round((until - now) / 1000));
}

const field = "h-12 w-full rounded-xl border border-line-strong bg-paper/60 px-3.5 text-[15px] outline-none focus:border-ink aria-[invalid=true]:border-bad";

function Totals({ o }: { o: OrderView }) {
  const done = o.status === "confirmed" || o.status === "partial" || o.status === "failed" || o.status === "cancelled";
  const row = (label: ReactNode, value: string, cls?: string, testId?: string) => (
    <div className={cn("flex items-baseline justify-between gap-3 py-1", cls)} data-testid={testId}><dt className="text-ink-2">{label}</dt><dd className="font-semibold tnum">{value}</dd></div>
  );
  // A receipt: every line shows its cents, so the lines read as one column.
  const m = (v: OrderView["totals"]["items"]) => money(v, { exact: true });
  return (
    <dl className="text-[14px]">
      {row("Everything in this order", m(o.totals.items))}
      {!isZero(o.totals.partner) ? row("Paid on Koolee's site", m(o.totals.partner), "text-ink-3") : null}
      {o.totals.lockCredit && !isZero(o.totals.lockCredit) ? row("Price Lock covered the rise", m({ minor: -o.totals.lockCredit.minor, currency: o.totals.lockCredit.currency }), "text-ok", "total-lock-credit") : null}
      {o.totals.feeCredit && !isZero(o.totals.feeCredit) ? row("Price Lock fee counted", m({ minor: -o.totals.feeCredit.minor, currency: o.totals.feeCredit.currency }), "text-ok", "total-fee-credit") : null}
      <div className="my-2 border-t border-dashed border-line" />
      {done ? row("Charged to your card", m(o.totals.captured), "text-[16px]", "total-captured") : row(o.status === "quoted" ? "To pay here" : "Charged when you pay", m(o.totals.charge), "text-[16px]", "total-charge")}
      {!isZero(o.totals.refunded) ? row("Not charged", m(o.totals.refunded), "text-ok", "total-refunded") : null}
      {!isZero(o.totals.matchCredit) ? row(<>Demo credit to your wallet{done ? "" : " (once booked)"}</>, m(o.totals.matchCredit), "text-ok") : null}
    </dl>
  );
}

function Outcome({ o, tripId }: { o: OrderView; tripId: string }) {
  const failed = o.items.filter((i) => i.status === "failed" || i.status === "unavailable").length;
  const map: Partial<Record<OrderView["status"], { tone: string; title: string; body: string }>> = {
    confirmed: { tone: "border-ok/30 bg-ok-soft", title: "You're booked", body: "Every stay is booked and written onto your trip. The confirmations are in the dossier." },
    partial: { tone: "border-warn/30 bg-warn-soft", title: "Some of it is booked", body: `${failed === 1 ? "One item" : `${failed} items`} could not be booked. You were not charged for ${failed === 1 ? "it" : "them"}${isZero(o.totals.refunded) ? "" : ` (${money(o.totals.refunded)})`}.` },
    failed: { tone: "border-bad/30 bg-bad-soft", title: "Nothing was booked", body: "None of the stays could be booked, and nothing was charged. You can try again, or book them on the partner sites below." },
    cancelled: { tone: "border-line bg-sunken", title: "Cancelled", body: isZero(o.totals.refunded) ? "The holds were released. Nothing was charged." : `${money(o.totals.refunded)} is on its way back to your card.` },
    expired: { tone: "border-line bg-sunken", title: "This checkout ran out", body: "Holds last a few minutes. Start again for today's prices." },
  };
  const m = map[o.status];
  if (!m) return null;
  return (
    <div className={cn("rounded-[22px] border p-4 desk:p-5", m.tone)} role="status" data-testid="order-outcome" data-status={o.status}>
      <h2 className="font-display text-[30px] leading-tight">{m.title}</h2>
      <p className="mt-1 text-[14.5px] leading-snug text-ink-2">{m.body}</p>
      {(o.status === "confirmed" || o.status === "partial") && o.items.some((i) => i.payOn === "partner" && i.status === "handoff") ? <p className="mt-2 text-[14px] font-semibold">One more step: finish Koolee on their site, below.</p> : null}
      {o.status === "confirmed" || o.status === "partial" ? <Link href={`/trips/${encodeURIComponent(tripId)}/dossier?tab=booking`} className="mt-3 inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Open the dossier</Link> : null}
    </div>
  );
}

/**
 * One checkout for the whole trip: today's price for every stay not booked yet, held for a few minutes, then booked
 * together and charged only for what was confirmed. Activities, the eSIM and insurance stay on partner sites, and
 * Koolee is finished on Koolee's own page.
 */
export function Checkout({ tripId, kooleeOn: kooleeStart, bags: bagsStart }: { tripId: string; kooleeOn: boolean; bags: number | null }) {
  const toast = useToast();
  const config = useCommerceConfig();
  const [orders, setOrders] = useState<OrderView[] | null>(null);
  const [loadError, setLoadError] = useState<Problem | null>(null);
  const [current, setCurrent] = useState<OrderView | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [koolee, setKoolee] = useState<KooleeOffer | null>(null);
  const [kooleeOn, setKooleeOn] = useState(kooleeStart);
  const [bags, setBags] = useState<number | null>(bagsStart);
  const [links, setLinks] = useState<TripLinks | null>(null);
  const [busy, setBusy] = useState<"quote" | "hold" | "pay" | "cancel" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [holder, setHolder] = useState({ firstName: "", lastName: "", email: "", phone: "" });
  const [tried, setTried] = useState(false);
  const phoneRef = useRef<HTMLInputElement>(null);
  const problemRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (problem && problem.code !== "phone_needed") problemRef.current?.scrollIntoView({ block: "nearest" }); }, [problem]);
  const id = encodeURIComponent(tripId);

  const load = useCallback(async () => {
    setLoadError(null);
    const r = await fetchOrders(tripId);
    if (!r.ok) { setLoadError(problemOf(r)); setOrders([]); return; }
    setOrders(r.data.orders);
    // Carry on with an open checkout; otherwise show the last bookings, if the last checkout booked anything.
    const latest = r.data.orders[0];
    setCurrent((c) => c ?? r.data.orders.find((o) => OPEN.has(o.status)) ?? (latest && (latest.status === "confirmed" || latest.status === "partial") ? latest : null));
  }, [tripId]);

  useEffect(() => {
    void load();
    void fetchTripLinks(tripId).then((r) => { if (r.ok) setLinks(r.data); });
    void fetch(`/api/trips/${id}/dossier`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d: { title?: string } | null) => { if (d?.title) setTitle(d.title); }).catch(() => {});
    void supabaseBrowser().auth.getSession().then(({ data }) => {
      const email = data.session?.user?.email;
      if (email) setHolder((h) => (h.email ? h : { ...h, email }));
    }).catch(() => {});
  }, [load, tripId, id]);

  // Koolee: the offer for this many bags (one per adult to start).
  useEffect(() => {
    let live = true;
    void fetchKoolee(tripId, bags ?? undefined).then((r) => {
      if (!live || !r.ok) return;
      setKoolee(r.data);
      if (bags == null && r.data.eligible) setBags(r.data.bags);
    });
    return () => { live = false; };
  }, [tripId, bags]);

  // While the providers are booking, look again every two seconds.
  useEffect(() => {
    if (current?.status !== "paying") return;
    const t = setInterval(() => {
      void fetchOrder(current.id).then((r) => { if (r.ok) adopt(r.data); });
    }, 2000);
    return () => clearInterval(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.status]);

  const adopt = (o: OrderView) => {
    setCurrent(o);
    setOrders((list) => [o, ...(list ?? []).filter((x) => x.id !== o.id)]);
  };

  const fail = (r: Extract<Result<unknown>, { ok: false }>) => {
    const p = problemOf(r);
    setProblem(p);
    if (p.code === "expired") setCurrent((c) => (c ? { ...c, status: "expired" } : c));
    if (p.code === "phone_needed") phoneRef.current?.focus();
    if (p.code === "bad_state" && current) void fetchOrder(current.id).then((x) => { if (x.ok) adopt(x.data); });
  };

  const quote = async () => {
    setBusy("quote"); setProblem(null);
    const r = await quoteCheckout(tripId, { koolee: kooleeOn && koolee?.eligible ? { bags: bags ?? koolee.bags } : null, idempotencyKey: idempotencyKey() });
    setBusy(null);
    if (!r.ok) { fail(r); return; }
    adopt(r.data);
  };
  const hold = async () => {
    if (!current) return;
    setBusy("hold"); setProblem(null);
    const r = await holdOrder(current.id);
    setBusy(null);
    if (!r.ok) { fail(r); return; }
    adopt(r.data);
    if (r.data.status === "failed") setProblem({ message: "None of the stays could be held. Nothing was charged.", code: null });
  };
  const holderOk = holder.firstName.trim() && holder.lastName.trim() && /\S+@\S+\.\S+/.test(holder.email);
  const pay = async () => {
    if (!current) return;
    setTried(true);
    if (!holderOk) return;
    setBusy("pay"); setProblem(null);
    const r = await payOrder(current.id, {
      holder: { firstName: holder.firstName.trim(), lastName: holder.lastName.trim(), email: holder.email.trim(), ...(holder.phone.trim() ? { phone: holder.phone.trim() } : {}) },
      ...(config?.mode === "sandbox" ? { testCard: true } : {}),
    });
    setBusy(null);
    if (!r.ok) { fail(r); return; }
    adopt(r.data);
  };
  const cancel = async () => {
    if (!current) return;
    setBusy("cancel"); setProblem(null);
    const r = await cancelOrder(current.id);
    setBusy(null);
    setConfirmCancel(false);
    if (!r.ok) { fail(r); return; }
    adopt(r.data);
    toast.ok(r.data.status === "cancelled" ? "Cancelled. Nothing more will be charged." : "Updated.");
  };

  const left = useCountdown(current);
  const holdRanOut = left === 0;
  const demo = Boolean(config?.demo || current?.demo);
  const browserStep = current?.status === "held" && current.payment?.clientSecret != null && config?.mode !== "sandbox";
  const bookedLater = current && (current.status === "confirmed" || current.status === "partial");
  const past = (orders ?? []).filter((o) => o.id !== current?.id);
  const partnerLinks = links ? { ...links, links: links.links.filter((l) => l.product !== "hotel") } : null;
  const step = !current || current.status === "expired" || current.status === "cancelled" || current.status === "failed" ? "start" : current.status;

  const cta = (() => {
    if (step === "start") return <Button variant="primary" size="lg" className="w-full desk:w-auto" disabled={busy != null || orders == null} onClick={() => void quote()} data-testid="checkout-quote">{busy === "quote" ? "Checking prices…" : current ? "Start again" : "Check today's prices"}</Button>;
    if (step === "quoted") return <Button variant="primary" size="lg" className="w-full desk:w-auto" disabled={busy != null || isZero(current!.totals.charge)} onClick={() => void hold()} data-testid="checkout-hold">{busy === "hold" ? "Holding…" : `Hold ${money(current!.totals.charge)}`}</Button>;
    if (step === "held") {
      if (holdRanOut) return <Button variant="primary" size="lg" icon={<RotateCcw size={16} />} className="w-full desk:w-auto" disabled={busy != null} onClick={() => void hold()} data-testid="checkout-rehold">{busy === "hold" ? "Holding…" : "Hold again"}</Button>;
      if (browserStep) return <Button variant="primary" size="lg" className="w-full desk:w-auto" disabled>Card step not available</Button>;
      return <Button variant="primary" size="lg" icon={<CreditCard size={16} />} className="w-full desk:w-auto" disabled={busy != null} onClick={() => void pay()} data-testid="checkout-pay">{busy === "pay" ? "Booking…" : `Pay ${money(current!.totals.charge)}`}</Button>;
    }
    if (step === "paying") return <Button variant="primary" size="lg" className="w-full desk:w-auto" disabled>Booking…</Button>;
    if (step === "partial") return <Button variant="primary" size="lg" icon={<RotateCcw size={16} />} className="w-full desk:w-auto" disabled={busy != null} onClick={() => void quote()} data-testid="checkout-retry">{busy === "quote" ? "Checking prices…" : "Try the rest again"}</Button>;
    return null;
  })();

  return (
    <div className="min-h-dvh" data-testid="checkout" data-step={step}>
      <header className="sticky top-0 z-30 border-b border-line bg-paper/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1180px] items-center justify-between gap-3 px-3 desk:px-8">
          <Link href={`/trips/${id}/dossier?tab=booking`} className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-[13.5px] font-semibold text-ink-2 hover:bg-sunken hover:text-ink"><ArrowLeft size={15} aria-hidden />Dossier</Link>
          {demo ? <TestModeLabel /> : <Logo compact />}
        </div>
      </header>

      <main className="mx-auto grid max-w-[1180px] gap-6 px-4 pb-36 pt-6 desk:grid-cols-[minmax(0,1fr)_380px] desk:gap-10 desk:px-8 desk:pb-16 desk:pt-10">
        <div className="min-w-0 space-y-4">
          <div>
            <p className="eyebrow mb-2">Checkout{title ? ` · ${title}` : ""}</p>
            <h1 className="font-display text-[42px] leading-[0.98] tracking-[-0.02em] desk:text-[58px]">
              {bookedLater ? "Your bookings" : <>Book the stays in <span className="italic">one go</span></>}
            </h1>
            {!bookedLater ? <p className="mt-2.5 max-w-[56ch] text-[15px] leading-relaxed text-ink-2">We check today&apos;s price for every stay that is not booked yet and hold it for a few minutes. When you pay, each one is booked, and you are only charged for what goes through.</p> : null}
          </div>

          {demo ? <TestModeBanner /> : null}

          {problem ? (
            <div ref={problemRef} className="flex scroll-mt-20 items-start gap-3 rounded-2xl border border-bad/30 bg-bad-soft px-3.5 py-3 text-[14px]" role="alert" data-testid="checkout-problem" data-code={problem.code ?? ""}>
              <p className="min-w-0 flex-1 leading-snug">{problem.message}{problem.code && NEXT[problem.code] && NEXT[problem.code] !== problem.message ? <span className="mt-0.5 block text-[13px] text-ink-2">{NEXT[problem.code]}</span> : null}</p>
              <button type="button" onClick={() => setProblem(null)} aria-label="Dismiss" className="tap grid size-8 shrink-0 place-items-center rounded-full hover:bg-surface/60"><X size={14} /></button>
            </div>
          ) : null}
          {loadError ? <div className="rounded-2xl border border-dashed border-line-strong p-4 text-[14px] text-ink-2" role="alert">{loadError.message} <button type="button" className="font-semibold underline" onClick={() => void load()}>Try again</button></div> : null}

          {current && (current.status === "confirmed" || current.status === "partial" || current.status === "failed" || current.status === "cancelled" || current.status === "expired") ? <Outcome o={current} tripId={tripId} /> : null}

          {orders != null ? (
            <PriceLockCard
              tripId={tripId} canStart={step === "start" && busy == null} starting={busy === "quote"} onStart={() => void quote()}
              orderState={current ? { status: current.status, priceLockId: current.priceLockId ?? null } : null}
              refreshKey={current ? `${current.id}:${current.status}` : "none"}
            />
          ) : null}

          {orders == null ? (
            <div className="space-y-3" aria-label="Loading checkout" role="status"><div className="skeleton h-24 rounded-[22px]" /><div className="skeleton h-40 rounded-[22px]" /></div>
          ) : step === "start" ? (
            koolee?.eligible && koolee.price ? (
              <section className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-5" aria-labelledby="koolee-add-h">
                <button type="button" role="switch" aria-checked={kooleeOn} onClick={() => setKooleeOn((v) => !v)} className="flex w-full items-start gap-3 text-left" data-testid="koolee-toggle">
                  <span className={cn("relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition-colors duration-150", kooleeOn ? "bg-ok" : "bg-line-strong")} aria-hidden>
                    <span className={cn("absolute top-0.5 size-6 rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.3)] transition-transform duration-150", kooleeOn ? "translate-x-[22px]" : "translate-x-0.5")} />
                  </span>
                  <span className="min-w-0 flex-1 leading-snug">
                    <span id="koolee-add-h" className="block text-[15px] font-semibold">Add Koolee door to gate</span>
                    <span className="mt-0.5 block text-[13px] text-ink-3">Your bags picked up at home{koolee.pickupDate ? ` on ${new Date(`${koolee.pickupDate}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}` : ""} and checked in at {koolee.airport}. Booked and paid on Koolee&apos;s site.</span>
                  </span>
                  <span className="shrink-0 font-display text-[22px] leading-none tnum">{money(koolee.price.total)}</span>
                </button>
                {kooleeOn ? <div className="mt-3 flex items-center gap-2.5 pl-[60px]"><Stepper value={bags ?? koolee.bags} min={1} max={12} onChange={setBags} label="Bags" /><span className="text-[13px] text-ink-2">{(bags ?? koolee.bags) === 1 ? "bag" : "bags"}</span></div> : null}
              </section>
            ) : null
          ) : null}

          {orders != null && current && current.status !== "expired" && current.status !== "cancelled" ? (
            <section className="rounded-[22px] border border-line bg-surface px-4 shadow-card desk:px-5" aria-label="Your order">
              <ul className="divide-y divide-line">{current.items.map((i) => <ItemRow key={i.id} i={i} />)}</ul>
              <div className="border-t border-line py-3 desk:hidden"><Totals o={current} /></div>
            </section>
          ) : null}

          {current && (current.status === "confirmed" || current.status === "partial" || current.status === "cancelled") ? (
            <GroupSplitSection tripId={tripId} orderId={current.id} refreshKey={`${current.id}:${current.status}`} demo={current.demo} title="Splitting the cost" />
          ) : null}

          {current?.status === "held" ? (
            <section className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-5" aria-labelledby="holder-h">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="holder-h" className="text-[15.5px] font-semibold">Who is the booking for</h2>
                {left != null ? <span className={cn("inline-flex items-center gap-1 text-[13px] font-semibold tnum", left < 120 ? "text-accent-deep" : "text-ink-2")} role="timer" aria-live="off" data-testid="hold-countdown"><Clock size={13} aria-hidden />{holdRanOut ? "The hold ran out" : `Held for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`}</span> : null}
              </div>
              <div className="grid gap-2.5 min-[520px]:grid-cols-2">
                <label className="block"><span className="mb-1 block text-[12.5px] font-semibold text-ink-2">First name</span><input className={field} value={holder.firstName} onChange={(e) => setHolder({ ...holder, firstName: e.target.value })} autoComplete="given-name" aria-invalid={tried && !holder.firstName.trim()} /></label>
                <label className="block"><span className="mb-1 block text-[12.5px] font-semibold text-ink-2">Last name</span><input className={field} value={holder.lastName} onChange={(e) => setHolder({ ...holder, lastName: e.target.value })} autoComplete="family-name" aria-invalid={tried && !holder.lastName.trim()} /></label>
                <label className="block"><span className="mb-1 block text-[12.5px] font-semibold text-ink-2">Email</span><input className={field} type="email" value={holder.email} onChange={(e) => setHolder({ ...holder, email: e.target.value })} autoComplete="email" inputMode="email" aria-invalid={tried && !/\S+@\S+\.\S+/.test(holder.email)} /></label>
                <label className="block"><span className="mb-1 block text-[12.5px] font-semibold text-ink-2">Phone{problem?.code === "phone_needed" ? "" : <span className="font-normal text-ink-3"> (optional)</span>}</span><input ref={phoneRef} className={field} type="tel" value={holder.phone} onChange={(e) => setHolder({ ...holder, phone: e.target.value })} autoComplete="tel" inputMode="tel" aria-invalid={problem?.code === "phone_needed" && !holder.phone.trim()} /></label>
              </div>
              {tried && !holderOk ? <p className="mt-2 text-[13px] text-bad" role="alert">Add a first name, a last name and an email for the booking.</p> : null}
              {browserStep ? <p className="mt-3 rounded-2xl bg-sunken px-3.5 py-3 text-[13.5px] text-ink-2" role="note">The card step is not available in this build, so this order cannot be paid here yet. Nothing has been charged. You can cancel to release the holds.</p> : null}
              {demo && config?.payments === "mock" ? <p className="mt-3 text-[12.5px] text-ink-3">No card needed in test mode. To try a declined card, use an email with +decline@ in it.</p> : null}
            </section>
          ) : null}

          {partnerLinks && partnerLinks.links.length > 0 ? (
            <PartnerLinks links={partnerLinks} title="The rest, on partner sites" note="Tickets, the eSIM and insurance are not in this checkout. Book them on the partner's own site." />
          ) : null}

          {past.length > 0 ? (
            <section aria-labelledby="past-h" className="pt-2">
              <h2 id="past-h" className="eyebrow mb-2 px-1">Earlier checkouts</h2>
              <ul className="divide-y divide-line rounded-[22px] border border-line bg-surface px-4 shadow-card">
                {past.slice(0, 8).map((o) => (
                  <li key={o.id}>
                    <button type="button" onClick={() => { setCurrent(o); setProblem(null); window.scrollTo({ top: 0 }); }} className="flex min-h-14 w-full items-center gap-3 py-2 text-left">
                      <span className="min-w-0 flex-1 text-[14px]"><span className="font-semibold capitalize">{o.status}</span><span className="text-ink-3"> · {relativeTime(o.createdAt)} · {o.items.length} {o.items.length === 1 ? "item" : "items"}</span></span>
                      <span className="text-[14px] font-semibold tnum">{money(o.totals.captured.minor > 0 ? o.totals.captured : o.totals.items)}</span>
                      {o.demo ? <TestModeLabel className="!px-2 !py-0.5 !text-[10px]" /> : null}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>

        <aside className="hidden desk:block" aria-label="Summary">
          <div className="sticky top-20 space-y-3 rounded-[24px] border border-line bg-surface p-5 shadow-card">
            <p className="eyebrow">Summary</p>
            {current && step !== "start" ? <Totals o={current} /> : <p className="text-[14px] leading-snug text-ink-2">Prices appear once we check them with the hotels. Nothing is charged until you pay.</p>}
            {cta ? <div className="pt-1">{cta}</div> : null}
            {current && (current.status === "quoted" || current.status === "held" || bookedLater) ? (
              <button type="button" onClick={() => setConfirmCancel(true)} className="inline-flex min-h-11 items-center text-[13.5px] font-semibold text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink" data-testid="checkout-cancel">{bookedLater ? "Cancel these bookings" : "Cancel and release the holds"}</button>
            ) : null}
          </div>
        </aside>
      </main>

      {/* phones: totals and the one next step, always in reach */}
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 px-4 pb-[calc(env(safe-area-inset-bottom)+12px)] pt-3 backdrop-blur-md desk:hidden">
        {current && step !== "start" ? (
          <div className="mb-2 flex items-baseline justify-between text-[13.5px]">
            <span className="text-ink-2">{bookedLater ? "Charged" : "To pay here"}</span>
            <span className="font-display text-[24px] leading-none tnum">{money(bookedLater ? current.totals.captured : current.totals.charge)}</span>
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          {cta ? <div className="min-w-0 flex-1">{cta}</div> : null}
          {current && (current.status === "quoted" || current.status === "held" || bookedLater) ? (
            <Button variant="outline" size="lg" className={cn("!px-4", !cta && "w-full")} onClick={() => setConfirmCancel(true)} aria-label={bookedLater ? "Cancel these bookings" : "Cancel and release the holds"} data-testid="checkout-cancel-phone">{cta ? "Cancel" : "Cancel bookings"}</Button>
          ) : null}
        </div>
      </div>

      <Panel open={confirmCancel} onClose={() => setConfirmCancel(false)} title={bookedLater ? "Cancel these bookings?" : "Cancel this checkout?"} testId="cancel-confirm"
        footer={<div className="flex gap-2"><Button variant="outline" size="lg" className="flex-1" onClick={() => setConfirmCancel(false)}>Keep {bookedLater ? "them" : "it"}</Button><Button variant="danger" size="lg" className="flex-1" disabled={busy != null} onClick={() => void cancel()}>{busy === "cancel" ? "Cancelling…" : bookedLater ? "Cancel bookings" : "Release the holds"}</Button></div>}
      >
        <p className="pb-2 text-[15px] leading-relaxed text-ink-2">
          {bookedLater
            ? "Each booking is cancelled with the hotel, and whatever they give back is refunded to your card. Some rates are not refundable; the hotel decides."
            : "The held prices are released and nothing is charged."}
        </p>
      </Panel>
    </div>
  );
}
