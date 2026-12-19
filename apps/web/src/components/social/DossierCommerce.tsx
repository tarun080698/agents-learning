"use client";

import { ArrowRight, BedDouble } from "lucide-react";
import Link from "next/link";
import { GroupSplitSection } from "@/components/commerce/GroupSplit";
import { KooleeStatus, useKooleeTrip } from "@/components/commerce/KooleeStatus";
import { cn } from "@/lib/cn";
import { useCommerceConfig } from "@/lib/social/commerce";
import { KooleeCard, PriceBadge, TestModeLabel } from "./CommerceBits";
import { PartnerLinksFor } from "./PartnerLinks";

/**
 * What can be bought for a locked trip, under the dossier's header: the "Same price or better" badge on a copy, one
 * checkout for the stays not booked yet, and Koolee for a flight out of New York: the offer before booking, then the
 * live door-to-gate status. A group trip's cost split follows once an order is paid. Each piece hides itself when it
 * does not apply.
 */
export function DossierCommerce({ tripId, status, origin, progress }: {
  tripId: string; status: string; origin: string | null; progress: { booked: number; total: number } | null;
}) {
  const config = useCommerceConfig();
  const bookable = (status === "ready" || status === "booked") && (progress == null || progress.booked < progress.total);
  const newYork = Boolean(origin && config?.koolee.airports.includes(origin.toUpperCase()));
  const offerable = newYork && (status === "ready" || status === "booked");
  // The status is looked up for any trip leaving New York: a pickup can still be under way once the trip has started.
  const koolee = useKooleeTrip(tripId, newYork);
  const phase = koolee.progress?.phase ?? "none";
  const showStatus = newYork && (phase !== "none" || (koolee.failed && !koolee.data));
  const stopped = phase === "cancelled" || phase === "refunded";
  const showOffer = offerable && (phase === "none" || stopped);
  const kooleeCol = showStatus || showOffer;
  return (
    <div className="space-y-3" data-testid="dossier-commerce">
      <PriceBadge tripId={tripId} />
      {bookable || kooleeCol ? (
        <div className={cn("grid gap-3", bookable && kooleeCol && "desk:grid-cols-2")}>
          {bookable ? (
            <section className="flex flex-col justify-between rounded-[24px] border border-line bg-surface p-4 shadow-card desk:p-5" aria-labelledby="checkout-cta-h">
              <div className="flex items-start gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-full bg-sunken text-ink-2"><BedDouble size={20} aria-hidden /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2"><p className="eyebrow">Checkout</p>{config?.demo ? <TestModeLabel className="!px-2 !py-0.5 !text-[10px]" /> : null}</div>
                  <h2 id="checkout-cta-h" className="font-display text-[26px] leading-tight">Book the stays in one go</h2>
                  <p className="mt-1 text-[13.5px] leading-snug text-ink-2">
                    Today&apos;s price for every stay not booked yet, held while you pay. You are only charged for what gets booked.
                  </p>
                </div>
              </div>
              <Link href={`/trips/${encodeURIComponent(tripId)}/checkout`} className="mt-4 inline-flex h-11 items-center justify-center gap-1.5 self-start rounded-full bg-accent px-5 text-[14.5px] font-semibold text-accent-ink hover:bg-accent-deep" data-testid="open-checkout">
                Check prices<ArrowRight size={15} aria-hidden />
              </Link>
            </section>
          ) : null}
          {kooleeCol ? (
            <div className="space-y-3">
              {showStatus ? <KooleeStatus state={koolee} /> : null}
              {showOffer ? <KooleeCard tripId={tripId} /> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {status === "ready" || status === "booked" || status === "traveling" || status === "completed" ? (
        <GroupSplitSection tripId={tripId} demo={config?.demo} />
      ) : null}
    </div>
  );
}

/** The Booking tab's partner links: tickets, stays and extras the checkout does not cover. */
export function DossierPartnerLinks({ tripId }: { tripId: string }) {
  return <PartnerLinksFor tripId={tripId} title="Book the rest yourself" note="Tickets, stays, an eSIM and insurance on the partner's own site. Attach the confirmation afterwards and it shows up on your trip." />;
}
