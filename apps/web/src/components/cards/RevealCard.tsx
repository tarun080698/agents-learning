"use client";

import type { Card, CardPayload } from "@trip/protocol";
import { ArrowRight, Check, Link2, MapPinned, Paperclip, Ticket } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { bookingLine, clock, hashString, isLockedStatus, shortTitle, statusLabel } from "@/lib/format";
import { MODE_LABEL, cityOf, journeyMode } from "@/lib/travel";
import { MODE_ICON } from "../ui/Travel";
import { useStudio } from "../studio/context";
import { useMoney } from "../ui/Money";
import { useToast } from "../ui/Toast";

type Reveal = Extract<CardPayload, { type: "reveal" }>;

const CONFETTI_COLORS = ["var(--accent)", "var(--d0)", "var(--d1)", "var(--d2)", "var(--d3)", "var(--paper)"];

function Confetti({ seed }: { seed: string }) {
  const pieces = useMemo(() => {
    const h = hashString(seed);
    return Array.from({ length: 28 }, (_, i) => {
      const r = (n: number) => ((Math.imul(h ^ (i * 2654435761), n) >>> 0) % 1000) / 1000;
      const angle = r(31) * Math.PI * 2;
      const dist = 120 + r(17) * 220;
      return { id: i, tx: Math.cos(angle) * dist, ty: Math.sin(angle) * dist * 0.7 - 60, rot: (r(7) - 0.5) * 900, delay: 380 + r(13) * 160, color: CONFETTI_COLORS[i % CONFETTI_COLORS.length], w: 5 + r(5) * 6, round: i % 3 === 0 };
    });
  }, [seed]);
  return (
    <div className="pointer-events-none absolute right-[18%] top-1/2 z-30" aria-hidden>
      {pieces.map((p) => (
        <span
          key={p.id} className="absolute block"
          style={{ width: p.w, height: p.round ? p.w : p.w * 1.8, borderRadius: p.round ? 999 : 1.5, background: p.color, opacity: 0, animation: `confetti 1100ms cubic-bezier(0.15,0.8,0.3,1) ${p.delay}ms both`, ["--tx" as string]: `${p.tx}px`, ["--ty" as string]: `${p.ty}px`, ["--rot" as string]: `${p.rot}deg` }}
        />
      ))}
    </div>
  );
}

/** The one celebratory moment: the plan becomes a boarding pass and gets its stamp. */
export function RevealCard({ card, payload }: { card: Card; payload: Reveal }) {
  const { view, fixture, isLive, act, openBookings } = useStudio();
  const m = useMoney();
  const total = m.dual(payload.total, payload.currency);
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const live = isLive(card.id);

  const flight = Object.values(view.options).find((o) => o.data.kind === "flights" && o.status === "chosen");
  const route = Object.values(view.options).find((o) => o.data.kind === "route" && o.status === "chosen");
  // A flight is two airport codes on a boarding pass; a train, a coach, the car or a ferry is two cities on a ticket.
  const mode = flight?.data.kind === "flights" ? journeyMode(flight.data) : "flight";
  const air = mode === "flight";
  const WayIcon = MODE_ICON[mode];
  const from = flight?.data.kind === "flights" ? (air ? flight.data.outbound.from : cityOf(flight.data.outbound.from)) : view.trip.brief.origin?.airport ?? null;
  const to = flight?.data.kind === "flights" ? (air ? flight.data.outbound.to : cityOf(flight.data.outbound.to)) : route?.data.kind === "route" ? route.data.entryAirport : null;
  // "Planned in" is the first lock only: a later version's clock would count the days in between.
  const elapsed = card.shownAt && payload.version <= 1 ? (Date.parse(card.shownAt) - Date.parse(view.trip.createdAt)) / 1000 : null;
  // Fixture pages link to the fixture dossier of the same trip.
  const fixtureTrip = fixture && view.trip.id === "fixture-boston" ? "boston" : null;
  const dossierBase = fixture ? "/dev/dossier" : `/trips/${view.trip.id}/dossier`;
  const dossierLink = (tab?: string): string => { const q = [fixtureTrip ? `trip=${fixtureTrip}` : "", tab ? `tab=${tab}` : ""].filter(Boolean).join("&"); return q ? `${dossierBase}?${q}` : dossierBase; };
  const dossierHref = dossierLink();
  const token = payload.shareToken ?? view.trip.shareToken;
  const sharePath = token ? (fixture ? `/dev/share${fixtureTrip ? `?trip=${fixtureTrip}` : ""}` : `/share/${token}`) : null;

  // What comes after the lock belongs to the newest pass only: an older version's card stays a plain record.
  const latest = [...view.feed].reverse().find((c) => c.payload.type === "reveal")?.id === card.id;
  const locked = isLockedStatus(view.trip.status);
  const status = latest && locked ? statusLabel(view.trip.status, view.trip.version) : `Ready · v${payload.version}`;
  const booking = bookingLine(view.bookingProgress);
  const canReturn = view.debrief?.available === true && !view.debrief.done && !view.feed.some((c) => c.payload.type === "debrief");

  const copy = async () => {
    if (!sharePath) return;
    const url = `${window.location.origin}${sharePath}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.ok("Share link copied");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy the share link", url);
    }
  };

  return (
    <section aria-label={`${payload.title} is ready`} className="relative" data-testid="reveal">
      {live ? <Confetti seed={card.id} /> : null}
      <div className="relative overflow-hidden rounded-[26px] bg-ink text-paper shadow-pop">
        <div className="pointer-events-none absolute -right-14 -top-16 size-40 rounded-full bg-accent" aria-hidden />
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
          <div className="absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/10 to-transparent" style={{ animation: live ? "sheen 1400ms ease-out 700ms both" : undefined, transform: "translateX(-120%)" }} />
        </div>
        <div className="relative grid desk:grid-cols-[1fr_auto]">
          <div className="p-5 desk:p-7">
            <div className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.16em] opacity-75"><WayIcon size={12} aria-hidden />{air ? "Boarding pass" : mode === "drive" ? "Road trip" : `${MODE_LABEL[mode]} ticket`} · Trip Studio</div>
            <h3 className="mt-3 font-display text-[44px] leading-[0.98] tracking-[-0.015em] desk:text-[58px]">{shortTitle(payload.title, payload.subtitle.split(" · ")[0])}</h3>
            <div className="mt-3 flex items-end justify-between gap-4">
              <div className="min-w-0">
                <p className="text-[15px] opacity-75">{payload.subtitle}</p>
                {from && to ? (
                  <div className={cn("mt-4 flex items-center gap-3", air ? "font-mono" : "font-display")} data-testid="reveal-journey" data-mode={mode}>
                    <span className={cn("font-medium", air ? "text-[24px] tracking-wide" : "min-w-0 truncate text-[22px]")}>{from}</span>
                    <span className={cn("relative h-px shrink-0 bg-paper/35", air ? "w-16 desk:w-28" : "w-10 desk:w-20")}><WayIcon size={14} className={cn("absolute left-1/2 top-1/2 box-content -translate-x-1/2 -translate-y-1/2 bg-ink px-1", air && "rotate-45")} aria-hidden /></span>
                    <span className={cn("font-medium", air ? "text-[24px] tracking-wide" : "min-w-0 truncate text-[22px]")}>{to}</span>
                  </div>
                ) : null}
              </div>
              <div className={`pointer-events-none relative grid size-[88px] shrink-0 place-items-center rounded-full border-[3px] border-accent-ink/90 bg-accent text-center text-accent-ink ${live ? "anim-stamp" : "-rotate-[9deg]"}`} data-testid="stamp" aria-hidden>
                <span className="absolute inset-[5px] rounded-full border border-dashed border-accent-ink/60" />
                <span className="font-mono text-[9px] uppercase leading-tight tracking-[0.18em]">Plan<br /><b className="font-display text-[22px] font-normal normal-case tracking-normal">Locked</b><br />v{payload.version}</span>
              </div>
            </div>
          </div>
          <div className="relative flex items-stretch desk:w-[230px]">
            <div className="absolute inset-x-5 top-0 border-t border-dashed border-paper/30 desk:inset-x-auto desk:inset-y-5 desk:left-0 desk:border-l desk:border-t-0" aria-hidden />
            <span className="absolute -left-3 -top-3 size-6 rounded-full bg-paper desk:left-[-12px] desk:top-[-12px]" aria-hidden />
            <span className="absolute -right-3 -top-3 size-6 rounded-full bg-paper desk:bottom-[-12px] desk:left-[-12px] desk:right-auto desk:top-auto" aria-hidden />
            <div className="relative flex w-full flex-row items-end justify-between gap-4 p-5 desk:flex-col desk:items-start desk:justify-between desk:p-7">
              <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-3 desk:grid-cols-1">
                <div><dt className="font-mono text-[10px] uppercase tracking-[0.16em] opacity-75">Status</dt><dd className={`whitespace-nowrap font-display leading-tight ${status.length > 11 ? "text-[20px] desk:text-[24px]" : "text-[24px]"}`} data-testid="reveal-status">{status}</dd></div>
                <div><dt className="font-mono text-[10px] uppercase tracking-[0.16em] opacity-75">Total</dt><dd className="font-display text-[24px] leading-tight tnum" title={m.title(payload.total, payload.currency)} data-testid="reveal-total">{total.primary}{total.secondary ? <span className="block font-sans text-[11.5px] tracking-normal opacity-75">{total.secondary}</span> : null}</dd></div>
                {elapsed != null && elapsed > 0 && elapsed < 3600 ? <div className="hidden desk:block"><dt className="font-mono text-[10px] uppercase tracking-[0.16em] opacity-75">Planned in</dt><dd className="font-mono text-[15px] tnum">{clock(elapsed)}</dd></div> : null}
              </dl>
              <div className="barcode h-9 w-24 shrink-0 opacity-70 desk:w-full" aria-hidden />
            </div>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Link href={dossierHref} className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-5 text-[14.5px] font-semibold text-accent-ink transition-transform duration-100 hover:bg-accent-deep active:scale-[0.96]" data-testid="open-dossier">
          Open the dossier <ArrowRight size={16} aria-hidden />
        </Link>
        {/* phones have no map in the Studio: once the plan is locked it lives in the dossier */}
        <Link href={dossierLink("itinerary")} className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong px-4 text-[14px] font-semibold hover:bg-sunken active:scale-[0.96] desk:hidden" data-testid="open-map">
          <MapPinned size={15} aria-hidden />See it on the map
        </Link>
        {sharePath ? (
          <button type="button" onClick={() => void copy()} className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong px-4 text-[14px] font-semibold transition-transform duration-100 hover:bg-sunken active:scale-[0.96]" data-testid="copy-share">
            {copied ? <Check size={15} aria-hidden /> : <Link2 size={15} aria-hidden />}{copied ? "Copied" : "Copy share link"}
          </button>
        ) : null}
        <span className="hidden flex-wrap gap-1.5 desk:flex">
          {[["Itinerary", "itinerary"], ["Calendar", "itinerary"], ["Checklist", "checklist"], ["Taxi sheet", "taxi"], ["Packing", "packing"]].map(([label, tab]) => (
            <Link key={label} href={dossierLink(tab)} className="tap inline-flex h-8 items-center rounded-full bg-sunken px-3 text-[12.5px] font-medium text-ink-2 hover:text-ink">{label}</Link>
          ))}
        </span>
      </div>

      {latest && locked ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-2xl border border-line bg-surface/70 py-2 pl-3.5 pr-2" data-testid="after-plan">
          <span className="inline-flex min-w-0 basis-full items-center gap-2 whitespace-nowrap pt-1 text-[14px] font-semibold text-ink tnum desk:flex-1 desk:basis-auto desk:pt-0" data-testid="reveal-booking">
            <Ticket size={15} className="shrink-0 text-ink-3" aria-hidden />{booking ?? "Bookings"}
          </span>
          <button type="button" onClick={openBookings} className="inline-flex h-11 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[13.5px] font-semibold transition-transform duration-100 hover:bg-sunken active:scale-[0.96] desk:h-9" data-testid="attach-confirmation">
            <Paperclip size={14} aria-hidden />Attach a confirmation
          </button>
          {canReturn ? (
            <button type="button" onClick={() => void act({ type: "debrief_start" })} className="inline-flex h-11 items-center rounded-full px-3.5 text-[13.5px] font-semibold text-ink-2 underline decoration-line-strong underline-offset-[3px] transition-transform duration-100 hover:text-ink active:scale-[0.96] desk:h-9" title="Back from the trip? Three quick questions about how it went" data-testid="im-back">
              I&apos;m back
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
