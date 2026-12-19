"use client";

import type { Moment, PostDetail, PostMedia } from "@trip/protocol";
import { ChevronLeft, ChevronRight, ExternalLink, Info, Play, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { dayColor, plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { PROVIDER, costDelta, party } from "@/lib/social/format";
import { useHydrated } from "@/lib/useHydrated";
import { Photo } from "../ui/Photo";

/* ------------------------------------------------------------------ the real cost card */

/**
 * Planned against spent, per person, as two fields on a ticket. Only real numbers: a spent figure appears when the
 * bookings or the traveler's own log produced one, never estimated.
 */
export function CostCard({ post, className }: { post: Pick<PostDetail, "summary" | "spend" | "author" | "verified">; className?: string }) {
  const c = post.summary.cost;
  const people = party(post.summary);
  const spent = c.spentPerPerson != null && c.spentPerPerson > 0 ? c.spentPerPerson : null;
  // Only a figure that covers the whole plan is compared with it. A log alone, or some of the bookings, is shown as
  // what it is, with no bars and no "under". Older summaries without a basis: a "planned" post can only have a log.
  const basis = c.spentBasis ?? (post.verified === "planned" ? "log" : null);
  const complete = c.spentComplete === true;
  const logOnly = basis === "log";
  const spentLabel = complete ? "Spent" : logOnly ? "Logged on the trip" : "Booked so far";
  const delta = spent != null && complete ? costDelta(c.perPerson, spent, c.currency) : null;
  const max = Math.max(c.perPerson, spent ?? 0, 1);
  const logged = post.spend.reduce((a, l) => a + l.amount, 0);
  return (
    <section className={cn("relative overflow-hidden rounded-[24px] border border-line bg-surface shadow-card", className)} aria-labelledby="cost-h" data-testid="cost-card">
      <div className="px-5 pb-4 pt-4">
        <h2 id="cost-h" className="eyebrow">What it cost · per person</h2>
        <div className={cn("mt-3 grid gap-4", spent != null ? "grid-cols-[1fr_2px_1fr]" : "grid-cols-1")}>
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-ink-3">Planned</div>
            <div className="mt-0.5 font-display text-[40px] leading-none tnum" data-testid="cost-planned">{c.perPerson > 0 ? formatMoney(c.perPerson, c.currency) : "—"}</div>
          </div>
          {spent != null ? <div className="perf self-stretch" aria-hidden /> : null}
          {spent != null ? (
            <div className="min-w-0">
              <div className="text-[12px] font-semibold text-ink-3">{spentLabel}</div>
              <div className="mt-0.5 font-display text-[40px] leading-none tnum" data-testid="cost-spent">{formatMoney(spent, c.currency)}</div>
            </div>
          ) : null}
        </div>
        {spent != null && complete ? (
          <div className="mt-4 space-y-1.5" aria-hidden>
            <div className="h-2 overflow-hidden rounded-full bg-sunken"><div className="h-full origin-left rounded-full bg-ink-3" style={{ transform: `scaleX(${c.perPerson / max})` }} /></div>
            <div className="h-2 overflow-hidden rounded-full bg-sunken"><div className={cn("h-full origin-left rounded-full", delta?.tone === "over" ? "bg-accent" : "bg-ok")} style={{ transform: `scaleX(${spent / max})` }} /></div>
          </div>
        ) : null}
        {delta ? <p className={cn("mt-2.5 text-[13.5px] font-semibold tnum", delta.tone === "over" ? "text-accent-deep" : delta.tone === "under" ? "text-ok" : "text-ink-2")}>{delta.text}</p> : null}
        {spent == null && post.verified !== "planned" ? <p className="mt-2 text-[13px] text-ink-3">The traveler has not logged what they spent.</p> : null}
        {spent != null && !complete ? (
          <p className="mt-2.5 text-[13px] leading-snug text-ink-3">
            {logOnly ? "Extra spending they wrote down, on top of the plan. No bookings are attached, so there is no total to compare." : "Some of the bookings are attached, not all of them, so this is not compared with the plan yet."}
          </p>
        ) : null}
      </div>

      {post.spend.length > 0 ? (
        <div className="border-t border-dashed border-line px-5 py-3.5">
          <h3 className="eyebrow mb-2 !text-[9.5px]">From their spend log</h3>
          <ul className="space-y-1.5 text-[13.5px]">
            {post.spend.map((l, i) => <li key={`${l.label}-${i}`} className="flex items-baseline gap-2"><span className="min-w-0 flex-1 truncate text-ink-2">{l.label}</span><span className="tnum font-semibold">{formatMoney(l.amount, c.currency)}</span></li>)}
            <li className="flex items-baseline gap-2 border-t border-line pt-1.5"><span className="flex-1 text-ink-3">Logged</span><span className="tnum font-semibold">{formatMoney(logged, c.currency)}</span></li>
          </ul>
        </div>
      ) : null}

      <div className="flex items-start gap-2 border-t border-dashed border-line bg-paper/50 px-5 py-3 text-[12.5px] leading-snug text-ink-3">
        <Info size={13} className="mt-0.5 shrink-0" aria-hidden />
        <p>
          {c.total > 0 ? <>{formatMoney(c.total, c.currency)} planned for {people === 1 ? "one" : plural(people, "traveler")}. </> : null}
          {c.unpriced > 0 ? <>{plural(c.unpriced, "item")} had no price and {c.unpriced === 1 ? "is" : "are"} not counted. </> : null}
          From the locked plan{spent != null ? (logOnly ? " and their own log" : basis === "bookings" ? " and the bookings they attached" : ", the bookings they attached and their own log") : ""}. Booking codes, names and receipts are never shown.
        </p>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ moments and notes */

export function Moments({ moments }: { moments: Moment[] }) {
  if (moments.length === 0) return null;
  return (
    <section aria-labelledby="moments-h">
      <h2 id="moments-h" className="eyebrow mb-3">Moments</h2>
      <ol className="space-y-3">
        {moments.map((m, i) => (
          <li key={`${m.title}-${i}`} className="relative flex gap-4 rounded-[20px] border border-line bg-surface p-4 shadow-card">
            <span className="font-mono text-[12px] font-medium text-ink-3 tnum" aria-hidden>{String(i + 1).padStart(2, "0")}</span>
            <div className="min-w-0">
              {m.dayIndex != null ? <span className="mb-1 inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-ink-2"><span className="size-2 rounded-full" style={{ background: dayColor(m.dayIndex) }} aria-hidden />Day {m.dayIndex + 1}</span> : null}
              <h3 className="font-display text-[24px] leading-[1.1]">{m.title}</h3>
              {m.note ? <p className="mt-1.5 text-[14.5px] leading-relaxed text-ink-2">{m.note}</p> : null}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function ChangeNotes({ notes, name }: { notes: string; name: string }) {
  if (!notes.trim()) return null;
  return (
    <section aria-labelledby="change-h" className="relative rounded-[24px] bg-accent-soft/60 px-5 py-5 desk:px-7 desk:py-6">
      <h2 id="change-h" className="eyebrow mb-2 !text-accent-deep">What I&apos;d change</h2>
      <blockquote className="border-l-2 border-accent pl-4 font-display text-[23px] italic leading-[1.25] text-ink desk:text-[27px]">
        <p className="whitespace-pre-line">{notes.trim()}</p>
      </blockquote>
      <p className="mt-3 pl-4 text-[13px] text-ink-2">— {name}</p>
    </section>
  );
}

/* ------------------------------------------------------------------ media */

const FRAME_HOSTS = new Set(["www.youtube-nocookie.com", "www.tiktok.com", "www.instagram.com"]);

/**
 * The player source the server checked when the link was added. Checked again here so a bad row can never put an
 * unknown origin in an iframe. Null: the post can only be opened at its own site.
 */
export function frameOf(m: Pick<PostMedia, "embed">): string | null {
  const f = m.embed?.frame;
  if (!f) return null;
  try { const u = new URL(f); return u.protocol === "https:" && FRAME_HOSTS.has(u.hostname) ? u.toString() : null; } catch { return null; }
}

const PROVIDER_WASH: Record<NonNullable<PostMedia["provider"]>, string> = {
  instagram: "linear-gradient(135deg,#f9a03f 0%,#e1306c 45%,#833ab4 100%)",
  tiktok: "linear-gradient(135deg,#111 0%,#1d1d1f 55%,#25f4ee 140%)",
  youtube: "linear-gradient(135deg,#ff3b30 0%,#b3001b 100%)",
  link: "linear-gradient(135deg,#57524a 0%,#1b1915 100%)",
};

/**
 * Third-party posts load nothing from their site until the reader asks: the facade shows the provider, title and
 * author (from when the link was added), and the player only arrives on tap. A thumbnail is shown only when it is
 * served from this app.
 */
export function EmbedFacade({ media, className }: { media: PostMedia; className?: string }) {
  const [on, setOn] = useState(false);
  // An expired or removed thumbnail (the refresh job has not caught up yet) falls back to the provider's card.
  const [broken, setBroken] = useState(false);
  const provider = media.provider ?? "link";
  const src = frameOf(media);
  const label = PROVIDER[provider];
  // same-origin only (the server proxies thumbnails), so nothing reaches the other site before a tap
  const thumb = media.embed?.thumbnail && media.embed.thumbnail.startsWith("/") && !media.embed.thumbnail.startsWith("//") ? media.embed.thumbnail : null;
  // vertical players keep their 9:16 shape but never run taller than most of the screen
  const shape = provider === "youtube" || provider === "link" ? "aspect-video" : "mx-auto aspect-[9/16] max-h-[80vh] max-w-[calc(80vh*9/16)]";
  if (on && src) {
    return (
      <div className={cn("relative w-full overflow-hidden rounded-[18px] bg-black", shape, className)}>
        <iframe
          src={src} title={media.embed?.title ?? `${label} post`} className="absolute inset-0 size-full"
          allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen loading="lazy" referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
        />
      </div>
    );
  }
  const body = (
    <>
      {thumb && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumb} alt="" loading="lazy" onError={() => setBroken(true)} className="absolute inset-0 size-full object-cover" />
      ) : <div className="absolute inset-0" style={{ background: PROVIDER_WASH[provider] }} aria-hidden />}
      <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-black/20" aria-hidden />
      <span className="absolute left-3 top-3 rounded-full bg-black/45 px-2.5 py-1 text-[11.5px] font-semibold text-white backdrop-blur-sm">{label}</span>
      <span className="absolute left-1/2 top-1/2 grid size-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white/92 text-black shadow-pop transition-transform duration-150 group-hover:scale-105 group-active:scale-95" aria-hidden>
        {src ? <Play size={24} fill="currentColor" className="translate-x-0.5" /> : <ExternalLink size={22} />}
      </span>
      <span className="absolute inset-x-0 bottom-0 p-3.5 text-left text-white">
        {media.embed?.title ? <span className="line-clamp-2 block text-[14px] font-semibold leading-snug">{media.embed.title}</span> : null}
        <span className="mt-0.5 block text-[12px] opacity-80">{media.embed?.author ? `${media.embed.author} · ` : ""}{src ? `Tap to load from ${label}` : `Opens ${label}`}</span>
      </span>
    </>
  );
  const cls = cn("group relative block w-full overflow-hidden rounded-[18px] bg-sunken", shape, className);
  return src ? (
    <button type="button" onClick={() => setOn(true)} className={cls} data-testid="embed-facade" data-provider={provider}><span className="sr-only">Play: </span>{body}</button>
  ) : media.url ? (
    <a href={media.url} target="_blank" rel="noopener noreferrer nofollow" className={cls} data-testid="embed-facade" data-provider={provider}>{body}</a>
  ) : null;
}

/** Photos open full screen; arrow keys and swipes move between them; Escape closes. */
function Lightbox({ images, index, onClose, onMove }: { images: PostMedia[]; index: number | null; onClose: () => void; onMove: (i: number) => void }) {
  const still = useReducedMotion();
  const hydrated = useHydrated();
  const n = images.length;
  const go = useCallback((d: number) => { if (index != null) onMove((index + d + n) % n); }, [index, n, onMove]);
  useEffect(() => {
    if (index == null) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); if (e.key === "ArrowRight") go(1); if (e.key === "ArrowLeft") go(-1); };
    document.addEventListener("keydown", key);
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", key); document.body.style.overflow = overflow; };
  }, [index, go, onClose]);
  if (!hydrated) return null;
  const m = index != null ? images[index] : null;
  return createPortal(
    <AnimatePresence>
      {m ? (
        <motion.div className="fixed inset-0 z-[85] flex flex-col bg-black/94 text-white" role="dialog" aria-modal="true" aria-label="Photos" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: still ? 0 : 0.18 }}>
          <div className="flex items-center justify-between px-3 pt-[calc(env(safe-area-inset-top)+8px)]">
            <span className="px-2 font-mono text-[12px] tnum opacity-75">{(index ?? 0) + 1} / {n}</span>
            <button type="button" onClick={onClose} aria-label="Close" autoFocus className="grid size-11 place-items-center rounded-full hover:bg-white/10"><X size={20} /></button>
          </div>
          <motion.div
            key={m.id} className="relative min-h-0 flex-1 touch-pan-y"
            initial={still ? false : { opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.2 }}
            drag={n > 1 ? "x" : false} dragConstraints={{ left: 0, right: 0 }} dragElastic={0.4}
            onDragEnd={(_e, info) => { if (info.offset.x < -70) go(1); else if (info.offset.x > 70) go(-1); }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={m.src ?? ""} alt={m.alt} draggable={false} className="absolute inset-0 m-auto max-h-full max-w-full object-contain p-2" />
          </motion.div>
          <div className="flex items-center justify-between gap-3 px-3 pb-[calc(env(safe-area-inset-bottom)+12px)] pt-2">
            {n > 1 ? <button type="button" onClick={() => go(-1)} aria-label="Previous photo" className="grid size-11 place-items-center rounded-full bg-white/10 hover:bg-white/20"><ChevronLeft size={20} /></button> : <span />}
            <p className="min-w-0 flex-1 text-center text-[13px] opacity-80">{m.alt}</p>
            {n > 1 ? <button type="button" onClick={() => go(1)} aria-label="Next photo" className="grid size-11 place-items-center rounded-full bg-white/10 hover:bg-white/20"><ChevronRight size={20} /></button> : <span />}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

/** Photos, clips and pasted posts, in the order the traveler set. The first leads, wide. */
export function Gallery({ media, title }: { media: PostMedia[]; title: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const images = media.filter((m) => m.kind === "image" && m.src);
  if (media.length === 0) return null;
  return (
    <section aria-labelledby="gallery-h">
      <h2 id="gallery-h" className="eyebrow mb-3">Photos and clips</h2>
      <ul className="grid grid-cols-2 gap-2 desk:grid-cols-3 desk:gap-3">
        {media.map((m, i) => {
          const lead = i === 0;
          const span = lead || m.kind === "embed" ? "col-span-2 desk:col-span-2" : "";
          return (
            <li key={m.id} className={cn(span, m.kind === "embed" && !lead && "desk:col-span-1")}>
              {m.kind === "image" && m.src ? (
                <button type="button" onClick={() => setOpen(images.findIndex((x) => x.id === m.id))} className={cn("group relative block w-full overflow-hidden rounded-[18px]", lead ? "aspect-[16/10]" : "aspect-square")} aria-label={`Open photo${m.alt ? `: ${m.alt}` : ""}`}>
                  <Photo src={m.src} alt={m.alt || `${title}, photo ${i + 1}`} seed={`${title}-${i}`} className="absolute inset-0 transition-transform duration-500 group-hover:scale-[1.03]" eager={lead} />
                  {m.dayIndex != null ? <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/50 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm"><span className="size-1.5 rounded-full" style={{ background: dayColor(m.dayIndex) }} aria-hidden />Day {m.dayIndex + 1}</span> : null}
                </button>
              ) : m.kind === "video" && m.src ? (
                <video src={m.src} controls playsInline preload="metadata" className={cn("w-full rounded-[18px] bg-black object-cover", lead ? "aspect-[16/10]" : "aspect-square")} aria-label={m.alt || "Clip from the trip"} />
              ) : m.kind === "embed" ? (
                <EmbedFacade media={m} />
              ) : null}
            </li>
          );
        })}
      </ul>
      <Lightbox images={images} index={open} onClose={() => setOpen(null)} onMove={setOpen} />
    </section>
  );
}
