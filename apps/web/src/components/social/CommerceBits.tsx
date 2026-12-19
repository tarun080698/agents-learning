"use client";

import type { KooleeOffer, PriceComparison } from "@trip/protocol";
import { ArrowRight, ArrowUpRight, BadgeCheck, FlaskConical, Luggage, Minus, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { shortDate } from "@/lib/format";
import { fetchComparison, fetchKoolee, money, useCommerceConfig } from "@/lib/social/commerce";
import { Panel } from "./Panel";
import { CommissionLabel } from "./PartnerLinks";

/** Shown wherever money could seem real while it is not: mock and sandbox never charge a card. */
export function TestModeLabel({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full bg-warn-soft px-2.5 py-1 text-[11.5px] font-bold uppercase tracking-wider text-warn", className)} data-testid="test-mode">
      <FlaskConical size={12} aria-hidden />Test mode
    </span>
  );
}

export function TestModeBanner({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-start gap-2.5 rounded-2xl border border-warn/30 bg-warn-soft px-3.5 py-3 text-[13.5px] leading-snug text-ink", className)} role="note" data-testid="test-mode-banner">
      <FlaskConical size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden />
      <p><b className="font-semibold">Test mode.</b> No real money moves and nothing is really booked. Confirmation codes start with TEST-.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ same price or better */

/**
 * On a copied trip: the plan costs the same or less per person than it cost the traveler who made it. Tapping it
 * shows the item-by-item comparison. Shown only when the server says the badge is earned.
 */
export function PriceBadge({ tripId, className }: { tripId: string; className?: string }) {
  const [c, setC] = useState<PriceComparison | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    void fetchComparison(tripId).then((r) => { if (live && r.ok) setC(r.data); });
    return () => { live = false; };
  }, [tripId]);
  if (!c?.badge) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cn("inline-flex min-h-9 items-center gap-1.5 rounded-full bg-ok-soft px-3 text-[12.5px] font-semibold text-ok hover:brightness-95", className)} data-testid="price-badge">
        <BadgeCheck size={14} aria-hidden />Same price or better
      </button>
      <Panel open={open} onClose={() => setOpen(false)} title="Same price or better" eyebrow="Your copy, compared" testId="price-compare">
        <div className="pb-3">
          {c.source && c.copy ? (
            <div className="grid grid-cols-[1fr_2px_1fr] gap-4 rounded-2xl border border-line bg-paper/60 p-4">
              <div><p className="text-[12px] font-semibold text-ink-3">What they paid</p><p className="mt-0.5 font-display text-[34px] leading-none tnum">{money(c.source.perPerson)}</p></div>
              <div className="perf self-stretch" aria-hidden />
              <div><p className="text-[12px] font-semibold text-ink-3">Your copy today</p><p className="mt-0.5 font-display text-[34px] leading-none tnum">{money(c.copy.perPerson)}</p></div>
            </div>
          ) : null}
          <p className="mt-2 text-[12.5px] text-ink-3">Per person, stays and activities.{c.source ? ` Their prices are from when they locked the trip, ${shortDate(c.source.capturedAt)}.` : ""}</p>
          {c.items.length > 0 ? (
            <table className="mt-4 w-full text-[13.5px]">
              <thead><tr className="text-left font-mono text-[10px] uppercase tracking-[0.1em] text-ink-3"><th className="py-1.5 font-medium">Item</th><th className="py-1.5 text-right font-medium">Theirs</th><th className="py-1.5 text-right font-medium">Yours</th></tr></thead>
              <tbody className="divide-y divide-line">
                {c.items.map((i) => (
                  <tr key={i.itemRef} className={cn(!i.counted && "text-ink-3")}>
                    <td className="py-2 pr-2">{i.label}{!i.counted ? <span className="block text-[11.5px]">Not counted: fares change too often</span> : null}</td>
                    <td className="py-2 text-right tnum">{money(i.source)}</td>
                    <td className="py-2 text-right tnum">
                      {money(i.copy)}
                      {i.diff && i.diff.minor !== 0 ? <span className={cn("block text-[11.5px] font-semibold", i.diff.minor < 0 ? "text-ok" : "text-accent-deep")}>{money(i.diff, { signed: true })}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {c.fx ? <p className="mt-3 text-[12.5px] text-ink-3">Their trip was priced in {c.fx.from}; converted at {c.fx.rate} {c.fx.to} per {c.fx.from}.</p> : null}
        </div>
      </Panel>
    </>
  );
}

/* ------------------------------------------------------------------ Koolee door to gate */

export function Stepper({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (n: number) => void; label: string }) {
  return (
    <div className="inline-flex items-center gap-1 rounded-full border border-line-strong p-1" role="group" aria-label={label}>
      <button type="button" disabled={value <= min} onClick={() => onChange(value - 1)} aria-label={`Fewer ${label.toLowerCase()}`} className="tap grid size-9 place-items-center rounded-full hover:bg-sunken disabled:opacity-35"><Minus size={15} /></button>
      <span className="w-7 text-center text-[15px] font-semibold tnum" aria-live="polite">{value}</span>
      <button type="button" disabled={value >= max} onClick={() => onChange(value + 1)} aria-label={`More ${label.toLowerCase()}`} className="tap grid size-9 place-items-center rounded-full hover:bg-sunken disabled:opacity-35"><Plus size={15} /></button>
    </div>
  );
}

/**
 * Koolee picks the bags up at home and checks them in at the airport. Offered only for a locked trip flying out of a
 * New York airport that has not left yet; the booking and the payment happen on Koolee's own page.
 */
export function KooleeCard({ tripId, className, showCheckout = true }: { tripId: string; className?: string; showCheckout?: boolean }) {
  const config = useCommerceConfig();
  const [offer, setOffer] = useState<KooleeOffer | null>(null);
  const [bags, setBags] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    setBusy(bags != null);
    void fetchKoolee(tripId, bags ?? undefined).then((r) => {
      if (n !== seq.current) return;
      setBusy(false);
      if (r.ok) { setOffer(r.data); if (bags == null) setBags(r.data.bags); }
    });
  }, [tripId, bags]);
  if (!offer?.eligible || !offer.price) return null;
  return (
    <section className={cn("relative overflow-hidden rounded-[24px] border border-line bg-surface shadow-card", className)} aria-labelledby="koolee-h" data-testid="koolee-card">
      <div className="flex items-start gap-3 p-4 desk:p-5">
        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-deep"><Luggage size={20} aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <p className="eyebrow mb-0.5">Door to gate · Koolee</p>
          <h2 id="koolee-h" className="font-display text-[26px] leading-tight">Skip the bag drop at {offer.airport}</h2>
          <p className="mt-1 text-[13.5px] leading-snug text-ink-2">
            Koolee collects your bags at home{offer.pickupDate ? <> on <b className="font-semibold text-ink">{shortDate(offer.pickupDate)}</b></> : null} and checks them in for you. You walk into the airport with just a carry-on.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-dashed border-line px-4 py-3.5 desk:px-5">
        <div className="flex items-center gap-2.5">
          <Stepper value={bags ?? offer.bags} min={1} max={12} onChange={setBags} label="Bags" />
          <span className="text-[13px] text-ink-2">{(bags ?? offer.bags) === 1 ? "bag" : "bags"}</span>
        </div>
        <div className={cn("ml-auto text-right leading-tight transition-opacity", busy && "opacity-50")} aria-busy={busy}>
          <p className="font-display text-[28px] leading-none tnum" data-testid="koolee-total">{money(offer.price.total)}</p>
          <p className="mt-0.5 text-[11.5px] text-ink-3">{money(offer.price.base)} + {money(offer.price.perBag)} a bag</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line bg-paper/50 px-4 py-3 desk:px-5">
        {offer.href ? (
          <a href={offer.href} target="_blank" rel="sponsored noopener" className="inline-flex h-11 items-center gap-1.5 rounded-full bg-ink px-4 text-[14px] font-semibold text-paper desk:h-10">
            Book on Koolee<ArrowUpRight size={15} aria-hidden /><span className="sr-only">(opens Koolee in a new tab)</span>
          </a>
        ) : null}
        {showCheckout ? (
          <Link href={`/trips/${encodeURIComponent(tripId)}/checkout?koolee=1&bags=${bags ?? offer.bags}`} className="inline-flex h-11 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[14px] font-semibold hover:bg-sunken desk:h-10">
            Add to checkout<ArrowRight size={15} aria-hidden />
          </Link>
        ) : null}
        <span className="flex w-full flex-wrap items-center gap-2 text-[12px] text-ink-3 min-[520px]:ml-auto min-[520px]:w-auto">Booked and paid on Koolee&apos;s site{config?.partners.koolee?.affiliate ? <CommissionLabel /> : null}</span>
      </div>
    </section>
  );
}
