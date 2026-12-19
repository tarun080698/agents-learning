"use client";

import type { OfferLink, TripLinks } from "@trip/protocol";
import { ArrowUpRight, BedDouble, Info, ShieldCheck, Smartphone, Ticket } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { dayColor } from "@/lib/format";
import { fetchShareLinks, fetchTripLinks } from "@/lib/social/commerce";

/** The FTC line on a single link that can earn us money. */
export function CommissionLabel({ className }: { className?: string }) {
  return <span className={cn("inline-flex items-center rounded-full bg-info-soft px-2 py-[2px] text-[11px] font-semibold text-info", className)}>Earns Trip Studio a commission</span>;
}

const ICON: Record<OfferLink["product"], ReactNode> = {
  activity: <Ticket size={16} aria-hidden />,
  hotel: <BedDouble size={16} aria-hidden />,
  esim: <Smartphone size={16} aria-hidden />,
  insurance: <ShieldCheck size={16} aria-hidden />,
  koolee: <Ticket size={16} aria-hidden />,
};

function Row({ l }: { l: OfferLink }) {
  return (
    <li>
      <a
        href={l.href} target="_blank" rel="sponsored noopener"
        className="group flex min-h-14 items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors hover:bg-sunken"
        data-testid="partner-link" data-product={l.product} data-affiliate={l.affiliate}
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sunken text-ink-2 group-hover:bg-surface">{ICON[l.product]}</span>
        <span className="min-w-0 flex-1 leading-snug">
          <span className="block truncate text-[14.5px] font-semibold">{l.title}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-3">
            {l.label}{l.affiliate ? <CommissionLabel /> : null}
          </span>
        </span>
        <span className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-line-strong px-3 text-[13px] font-semibold group-hover:border-ink">
          Open<ArrowUpRight size={14} aria-hidden /><span className="sr-only">(opens {l.label} in a new tab)</span>
        </span>
      </a>
    </li>
  );
}

const FIRST = 5;

/**
 * Everything in the plan that can be booked on a partner's own site: tickets by day, the stays, and an eSIM and
 * insurance for a trip abroad. Every link goes through our /go/ redirect. When any link can earn money, the
 * disclosure sits above the links, and each earning link says so on its own line.
 */
export function PartnerLinks({ links, title = "Book the pieces", note, className }: { links: TripLinks; title?: string; note?: ReactNode; className?: string }) {
  const [all, setAll] = useState(false);
  const groups = useMemo(() => {
    const stays = links.links.filter((l) => l.product === "hotel");
    const extras = links.links.filter((l) => l.product === "esim" || l.product === "insurance");
    const acts = links.links.filter((l) => l.product === "activity");
    const byDay = new Map<number, OfferLink[]>();
    for (const a of acts) { const d = a.dayIndex ?? -1; byDay.set(d, [...(byDay.get(d) ?? []), a]); }
    return { stays, extras, days: [...byDay.entries()].sort((a, b) => a[0] - b[0]), acts: acts.length };
  }, [links]);
  if (links.links.length === 0) return null;
  let shown = 0;
  const cap = all ? Infinity : FIRST;
  return (
    <section className={cn("rounded-[24px] border border-line bg-surface p-4 shadow-card desk:p-5", className)} aria-labelledby="partner-h" data-testid="partner-links">
      <p className="eyebrow mb-1">On partner sites</p>
      <h2 id="partner-h" className="font-display text-[28px] leading-tight">{title}</h2>
      {note ? <p className="mt-1 text-[13.5px] leading-snug text-ink-2">{note}</p> : null}
      {links.disclosure ? (
        <p className="mt-3 flex items-start gap-2 rounded-2xl bg-info-soft/60 px-3 py-2.5 text-[12.5px] leading-snug text-ink-2" data-testid="partner-disclosure">
          <Info size={14} className="mt-0.5 shrink-0 text-info" aria-hidden />{links.disclosure}
        </p>
      ) : null}

      {groups.days.length > 0 ? (
        <div className="mt-4">
          <h3 className="eyebrow mb-1 px-3 !text-[9.5px]">Things to do · {groups.acts}</h3>
          {groups.days.map(([day, items]) => {
            const visible = items.filter(() => shown++ < cap);
            if (visible.length === 0) return null;
            return (
              <div key={day} className="mt-1">
                {day >= 0 ? <p className="flex items-center gap-1.5 px-3 pt-1.5 text-[12px] font-semibold text-ink-3"><span className="size-1.5 rounded-full" style={{ background: dayColor(day) }} aria-hidden />Day {day + 1}</p> : null}
                <ul>{visible.map((l) => <Row key={l.id} l={l} />)}</ul>
              </div>
            );
          })}
          {groups.acts > FIRST ? (
            <button type="button" onClick={() => setAll((v) => !v)} className="ml-3 mt-1 inline-flex min-h-11 items-center text-[13.5px] font-semibold text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink" aria-expanded={all}>
              {all ? "Show fewer" : `Show all ${groups.acts}`}
            </button>
          ) : null}
        </div>
      ) : null}

      {groups.stays.length > 0 ? (
        <div className="mt-3 border-t border-dashed border-line pt-3">
          <h3 className="eyebrow mb-1 px-3 !text-[9.5px]">Stays</h3>
          <ul>{groups.stays.map((l) => <Row key={l.id} l={l} />)}</ul>
        </div>
      ) : null}

      {groups.extras.length > 0 ? (
        <div className="mt-3 border-t border-dashed border-line pt-3">
          <h3 className="eyebrow mb-1 px-3 !text-[9.5px]">Before you go</h3>
          <ul>{groups.extras.map((l) => <Row key={l.id} l={l} />)}</ul>
        </div>
      ) : null}
    </section>
  );
}

export function PartnerLinksSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("rounded-[24px] border border-line bg-surface p-5 shadow-card", className)} aria-hidden>
      <div className="skeleton h-3 w-24 rounded" /><div className="skeleton mt-2 h-7 w-56 rounded-lg" />
      {[0, 1, 2].map((i) => <div key={i} className="mt-3 flex items-center gap-3"><div className="skeleton size-9 rounded-full" /><div className="flex-1 space-y-1.5"><div className="skeleton h-3.5 w-2/3 rounded" /><div className="skeleton h-3 w-1/3 rounded" /></div></div>)}
    </div>
  );
}

/**
 * Loads the links for whoever is looking (they are minted per viewer) and renders them. Nothing shows while loading
 * on a page where they are secondary (`quiet`), and nothing shows when the plan has nothing to book.
 */
export function PartnerLinksFor({ tripId, shareToken, title, note, quiet, className }: { tripId?: string; shareToken?: string; title?: string; note?: ReactNode; quiet?: boolean; className?: string }) {
  const [links, setLinks] = useState<TripLinks | null | "loading">("loading");
  useEffect(() => {
    let live = true;
    const run = tripId ? fetchTripLinks(tripId) : shareToken ? fetchShareLinks(shareToken) : null;
    if (!run) { setLinks(null); return; }
    void run.then((r) => { if (live) setLinks(r.ok ? r.data : null); });
    return () => { live = false; };
  }, [tripId, shareToken]);
  if (links === "loading") return quiet ? null : <PartnerLinksSkeleton className={className} />;
  if (!links) return null;
  return <PartnerLinks links={links} title={title} note={note} className={className} />;
}
