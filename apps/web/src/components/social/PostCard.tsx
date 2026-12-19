"use client";

import type { FeedItem } from "@trip/protocol";
import { Bookmark, Copy, Film, Images, Play } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback } from "react";
import { cn } from "@/lib/cn";
import { dateRange, plural, relativeTime } from "@/lib/format";
import { PROVIDER, count, coverOf, fromHref, perPerson, reasonAirport, spentPerPerson, toHref, travelersText } from "@/lib/social/format";
import { useSave } from "@/lib/social/hooks";
import { Photo } from "../ui/Photo";
import { useToast } from "../ui/Toast";
import { Avatar, Byline, DemoLabel, EarnsLabel, Stamp } from "./Bits";
import { RouteCodes, RouteGlyph } from "./Route";

export const loginHref = (path: string): string => `/login?next=${encodeURIComponent(path)}`;

/** Bookmark that fills at once and settles with the server; signed out, it asks to sign in first. */
export function SaveButton({ item, className, withLabel }: { item: Pick<FeedItem, "id" | "viewer">; className?: string; withLabel?: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const path = usePathname();
  const onSignedOut = useCallback(() => router.push(loginHref(path ?? "/timeline")), [router, path]);
  const { saved, pop, toggle } = useSave(item.id, item.viewer.saved, toast.error, onSignedOut);
  return (
    <button
      type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggle(); }} aria-pressed={saved} aria-label={saved ? "Saved. Tap to remove from saved trips" : "Save this trip"}
      className={cn("tap relative z-10 inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 text-[13.5px] font-semibold transition-colors desk:h-10", saved ? "text-accent" : "text-ink-2 hover:bg-sunken hover:text-ink", className)}
      data-testid="save" data-saved={saved}
    >
      <span key={pop} className={cn("inline-grid", pop > 0 && saved && "anim-pop")}><Bookmark size={19} strokeWidth={2} fill={saved ? "currentColor" : "none"} aria-hidden /></span>
      {withLabel ? <span>{saved ? "Saved" : "Save"}</span> : null}
    </button>
  );
}

/** "Copied by 38 · 9 booked", only when there is something real to say. `stacked` puts the two on their own lines. */
export function CopyStats({ stats, className, stacked }: { stats: FeedItem["stats"]; className?: string; stacked?: boolean }) {
  if (stats.copies <= 0) return null;
  if (stacked) {
    return (
      <span className={cn("flex flex-col text-[12px] leading-tight text-ink-3 tnum", className)}>
        <span className="truncate"><b className="font-semibold text-ink-2">{count(stats.copies)}</b> {stats.copies === 1 ? "copy" : "copies"}</span>
        {stats.bookedCopies > 0 ? <span className="truncate"><b className="font-semibold text-ink-2">{count(stats.bookedCopies)}</b> booked</span> : null}
      </span>
    );
  }
  return (
    <span className={cn("tnum text-[12.5px] text-ink-3", className)}>
      Copied by <b className="font-semibold text-ink-2">{count(stats.copies)}</b>{stats.bookedCopies > 0 ? <> · <b className="font-semibold text-ink-2">{count(stats.bookedCopies)}</b> booked</> : null}
    </span>
  );
}

function MediaHint({ item }: { item: FeedItem }) {
  const images = item.media.filter((m) => m.kind === "image").length;
  const clips = item.media.filter((m) => m.kind === "video").length;
  const embed = item.media.find((m) => m.kind === "embed");
  if (images + clips <= 1 && !embed) return null;
  return (
    <span className="absolute right-3 top-3 inline-flex items-center gap-2 rounded-full bg-black/55 px-2.5 py-1 text-[11.5px] font-semibold text-white backdrop-blur-sm" aria-label={[images ? plural(images, "photo") : "", clips ? plural(clips, "clip") : "", embed?.provider ? `${PROVIDER[embed.provider]} post` : ""].filter(Boolean).join(", ")}>
      {images > 1 ? <span className="inline-flex items-center gap-1 tnum"><Images size={12} aria-hidden />{images}</span> : null}
      {clips > 0 ? <span className="inline-flex items-center gap-1 tnum"><Film size={12} aria-hidden />{clips}</span> : null}
      {embed?.provider ? <span className="inline-flex items-center gap-1"><Play size={11} fill="currentColor" aria-hidden />{PROVIDER[embed.provider]}</span> : null}
    </span>
  );
}

/** Why a trip is in this feed; "From JFK" opens every trip that left from there. */
function Reason({ reason }: { reason: string }) {
  const code = reasonAirport(reason);
  if (!code) return <span className="font-medium text-ink-2">{reason}</span>;
  return <Link href={fromHref(code)} className="relative z-10 rounded-sm font-medium text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink" data-testid="reason-link">{reason}</Link>;
}

/** One ticket field: an eyebrow label over a value in tabular figures. */
function Field({ label, value, sub, className }: { label: string; value: string; sub?: string | null; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="eyebrow !text-[9.5px]">{label}</div>
      <div className="mt-0.5 truncate font-display text-[25px] leading-none tnum">{value}</div>
      {sub ? <div className="mt-1 truncate text-[11.5px] text-ink-3 tnum">{sub}</div> : null}
    </div>
  );
}

/**
 * A whole trip as a boarding pass: who went and why it is here, the cover with its title, then the stub that tears off
 * (route, nights, people, cost per person) with the verified stamp pressed across the tear.
 */
export function PostCard({ item, onCopy, variant = "feed", showAuthor = true, eager, className }: {
  item: FeedItem; onCopy?: (item: FeedItem) => void; variant?: "feed" | "grid"; showAuthor?: boolean; eager?: boolean; className?: string;
}) {
  const s = item.summary;
  const dates = dateRange(s.start, s.end);
  const pp = perPerson(s);
  // the card only says "Spent" when the figure covers the whole plan; a log or some bookings are not what it cost
  const spent = s.cost.spentComplete === true ? spentPerPerson(s) : null;
  const href = `/share/${encodeURIComponent(item.shareToken)}`;
  const grid = variant === "grid";
  // the place opens every trip there; a stored summary that lost its destination says "Trip", which is no place
  const place = s.destination && s.destination !== "Trip" ? s.destination : s.country;
  const placeTo = place ? toHref(place) : null;
  return (
    <article
      className={cn("group relative flex flex-col overflow-hidden rounded-[24px] border border-line bg-surface shadow-card transition-transform duration-200 ease-out hover:-translate-y-0.5", className)}
      data-post={item.id} data-testid="post-card"
    >
      {showAuthor ? (
        <div className={cn("flex items-center gap-2.5 px-4", grid ? "py-2.5" : "pb-3 pt-3.5")}>
          <Link href={`/u/${item.author.handle}`} className="relative z-10 shrink-0 rounded-full" tabIndex={-1} aria-hidden><Avatar person={item.author} size={grid ? 28 : 36} /></Link>
          <div className="min-w-0 flex-1 leading-tight">
            <Byline person={item.author} className="text-[14px]" />
            {!grid ? (
              <p className="mt-0.5 truncate text-[12px] text-ink-3" suppressHydrationWarning>
                {relativeTime(item.visibleFrom)}{item.reason ? <> · <Reason reason={item.reason} /></> : null}
              </p>
            ) : null}
          </div>
          {item.demo ? <DemoLabel className="relative z-10" /> : null}
        </div>
      ) : null}

      {/* cover: photo, a scrim strong enough for white type on any photo, labels, and the title */}
      <div className={cn("relative overflow-hidden", grid ? "aspect-[16/10]" : "aspect-[4/3] desk:aspect-[2/1]", !showAuthor && "rounded-t-[23px]")}>
        <Photo src={coverOf(item)} alt="" seed={s.title} kind="trip" bare eager={eager} className="absolute inset-0 transition-transform duration-500 ease-out group-hover:scale-[1.025]" />
        <div className="absolute inset-0 bg-[linear-gradient(to_top,rgb(0_0_0/0.82)_0%,rgb(0_0_0/0.5)_30%,rgb(0_0_0/0.1)_58%,transparent_78%)]" aria-hidden />
        <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
          {item.earns ? <EarnsLabel onPhoto /> : null}
          {!showAuthor && item.demo ? <DemoLabel /> : null}
        </div>
        <MediaHint item={item} />
        <div className="absolute inset-x-0 bottom-0 px-4 pb-6 text-white [text-shadow:0_1px_12px_rgb(0_0_0/0.35)]">
          {dates || placeTo ? (
            <p className="truncate font-mono text-[11px] uppercase tracking-[0.14em] opacity-85">
              {dates}{dates && placeTo ? " · " : ""}
              {placeTo ? <Link href={placeTo} className="relative z-10 rounded-sm underline-offset-[3px] hover:underline" title={`More trips to ${place}`}>{place}</Link> : null}
            </p>
          ) : null}
          <h3 className={cn("mt-1 font-display leading-[1.02] tracking-[-0.01em]", grid ? "text-[26px]" : "text-[31px] desk:text-[36px]")}>
            <Link href={href} className="relative z-10 rounded-md" data-testid="post-link">{s.title}</Link>
          </h3>
        </div>
      </div>

      {/* the tear, with the stamp pressed across it */}
      <div className="relative h-0" aria-hidden>
        <span className="ticket-notch left-0 top-0" />
        <span className="ticket-notch left-full top-0" />
        <div className="perf-x absolute inset-x-5 top-0 -translate-y-1/2" />
      </div>
      <div className="relative z-[2] h-0">
        <span className="absolute right-4 top-0 -translate-y-1/2"><Stamp level={item.verified} size={grid ? "sm" : "md"} animate={!grid} /></span>
      </div>

      <div className={cn("flex flex-1 flex-col px-4", grid ? "gap-2.5 pb-3 pt-3" : "gap-3 pb-3 pt-4")}>
        <div className="flex items-center gap-3">
          <RouteCodes summary={s} className="min-w-0 flex-1 text-ink-2" max={grid ? 2 : 3} />
          {!grid ? <RouteGlyph summary={s} width={64} height={30} /> : null}
        </div>
        <div className={cn("grid grid-cols-[0.8fr_1fr_1.3fr] gap-3 border-t border-dashed border-line pt-3", grid && "pt-2.5")}>
          <Field label="Nights" value={String(s.nights)} />
          <Field label={s.travelers.adults + s.travelers.children > 1 ? "Travelers" : "Traveler"} value={String(s.travelers.adults + s.travelers.children)} sub={!grid && s.travelers.children > 0 ? travelersText(s) : null} />
          <Field label="Per person" value={pp ?? "—"} sub={spent ? `Spent ${spent}` : pp ? (s.cost.unpriced > 0 ? `+${plural(s.cost.unpriced, "unpriced item")}` : "Planned") : "Not priced"} />
        </div>
        {!grid && item.caption ? <p className="line-clamp-3 whitespace-pre-line text-[14.5px] leading-relaxed text-ink-2">{item.caption}</p> : null}
        <div className={cn("mt-auto flex items-center gap-2", !grid && "-mx-1 pt-0.5")}>
          {item.viewer.self ? (
            <span className="relative z-10 inline-flex h-10 items-center rounded-full bg-sunken px-3.5 text-[13px] font-semibold text-ink-2">Your trip</span>
          ) : onCopy ? (
            <button
              type="button" onClick={(e) => { e.preventDefault(); onCopy(item); }}
              className={cn("relative z-10 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full font-semibold transition-[transform,background-color] duration-100 active:scale-[0.96]", grid ? "h-11 px-3.5 text-[13px] desk:h-9" : "h-11 px-4 text-[14px] desk:h-10", item.viewer.copied ? "border border-line-strong text-ink hover:bg-sunken" : "bg-accent text-accent-ink hover:bg-accent-deep")}
              data-testid="copy-trip"
            >
              <Copy size={14} aria-hidden />{item.viewer.copied ? "Copy again" : "Copy this trip"}
            </button>
          ) : null}
          <CopyStats stats={item.stats} stacked className="min-w-0 pl-1" />
          <SaveButton item={item} className="ml-auto" />
        </div>
      </div>
      {/* the whole card opens the trip; its buttons and links sit above this */}
      <Link href={href} tabIndex={-1} aria-hidden className="absolute inset-0 z-[1] rounded-[24px]" />
    </article>
  );
}

/** The card's outline while its trip is on the way: same shape, so nothing jumps when it lands. */
export function PostCardSkeleton({ variant = "feed" }: { variant?: "feed" | "grid" }) {
  const grid = variant === "grid";
  return (
    <div className="overflow-hidden rounded-[24px] border border-line bg-surface" aria-hidden data-testid="post-skeleton">
      <div className={cn("flex items-center gap-2.5 px-4", grid ? "py-2.5" : "pb-3 pt-3.5")}>
        <div className={cn("skeleton shrink-0 rounded-full", grid ? "size-7" : "size-9")} />
        <div className="flex-1 space-y-1.5"><div className="skeleton h-3 w-32 rounded-full" /><div className="skeleton h-2.5 w-20 rounded-full" /></div>
      </div>
      <div className={cn("skeleton", grid ? "aspect-[16/10]" : "aspect-[4/3] desk:aspect-[2/1]")} />
      <div className="space-y-3 px-4 pb-4 pt-4">
        <div className="skeleton h-3 w-44 rounded-full" />
        <div className="grid grid-cols-3 gap-3 border-t border-dashed border-line pt-3">
          {[0, 1, 2].map((i) => <div key={i} className="space-y-1.5"><div className="skeleton h-2 w-12 rounded-full" /><div className="skeleton h-6 w-14 rounded-md" /></div>)}
        </div>
        {!grid ? <div className="flex items-center gap-2 pt-1"><div className="skeleton h-10 w-36 rounded-full" /><div className="skeleton ml-auto size-10 rounded-full" /></div> : null}
      </div>
    </div>
  );
}
