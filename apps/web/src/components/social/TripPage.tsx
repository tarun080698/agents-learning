"use client";

import type { Dossier, FeedItem, PostDetail } from "@trip/protocol";
import { ArrowRight, Flag, GitFork, Share2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Storyboard } from "@/components/dossier/Storyboard";
import { ShareKitSheet } from "@/components/share-kit";
import { diffDays, plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { recordEvent, recordView } from "@/lib/social/api";
import { airportCode, coverOf, fromHref, perPerson, toHref, tripMeta } from "@/lib/social/format";
import { rememberVia } from "@/lib/social/via";
import { Mark } from "../ui/Logo";
import { Photo } from "../ui/Photo";
import { Avatar, Byline, DemoLabel, EarnsLabel, Stamp } from "./Bits";
import { CopyBar } from "./CopyBar";
import { CopySheet, forkSourceOf, useCopyIntent, type ForkSource } from "./CopySheet";
import { CopyStats, PostCard, SaveButton } from "./PostCard";
import { Questions } from "./Questions";
import { PartnerLinksFor } from "./PartnerLinks";
import { ReportSheet } from "./Report";
import { RouteCodes } from "./Route";
import { ChangeNotes, CostCard, Gallery, Moments } from "./TripParts";
import { TwinCard } from "./Twin";
import { BookEntry } from "./BookEntry";

function sourceFrom(post: PostDetail | null, dossier: Dossier | null, shareToken: string): ForkSource {
  const b = dossier?.brief;
  const nights = post?.summary.nights ?? (b?.dates.start && b.dates.end ? diffDays(b.dates.start, b.dates.end) : 0);
  return {
    shareToken,
    title: post?.summary.title ?? dossier?.title ?? "This trip",
    start: post?.summary.start ?? b?.dates.start ?? null,
    end: post?.summary.end ?? b?.dates.end ?? null,
    nights,
    travelers: post?.summary.travelers ?? b?.travelers ?? { adults: 2, children: 0 },
    origin: post?.summary.origin ?? b?.origin?.airport ?? b?.origin?.city ?? null,
    budgetLevel: b?.budget.level ?? null,
  };
}

/** Each visit is counted once per tab session; the author's own visits are not counted. */
function useViewOnce(postId: string, self: boolean): void {
  useEffect(() => {
    if (self) return;
    const key = `viewed:${postId}`;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, "1"); } catch { /* count it anyway */ }
    recordView(postId);
  }, [postId, self]);
}

/** A tap on "Copy this trip", counted once per tab session like a view, so the two make a fair rate. */
function tapCopyOnce(postId: string): void {
  const key = `copy-tap:${postId}`;
  try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, "1"); } catch { /* count it anyway */ }
  recordEvent(postId, { kind: "copy_tap" });
}

/**
 * The public trip page, version 2: the post around the plan. Cover, who went and how real it is, what it cost,
 * their photos and notes, then the whole itinerary, questions, and trips like it, with "Copy this trip" always in reach.
 */
export function PublicTrip({ post, dossier, signedIn, viewerAirport, more, mapMode = "auto" }: {
  post: PostDetail; dossier: Dossier | null; signedIn: boolean; viewerAirport: string | null; more: FeedItem[]; mapMode?: "auto" | "static";
}) {
  const s = post.summary;
  const self = post.viewer.self;
  const source = useMemo(() => sourceFrom(post, dossier, post.shareToken), [post, dossier]);
  const [copying, setCopying] = useState<ForkSource | null>(null);
  const [sharing, setSharing] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [intent, clearIntent] = useCopyIntent(signedIn, source);
  useEffect(() => { if (intent) setCopying(intent); }, [intent]);
  useViewOnce(post.id, self);
  // A visit from a story card or reel link (?via=) is remembered, so a copy made after signing in is traced to it.
  useEffect(() => { if (post.shareToken) rememberVia(post.shareToken, window.location.search); }, [post.shareToken]);

  const pp = perPerson(s);
  const lead = coverOf(post);
  const toTrips = s.destination && s.destination !== "Trip" ? toHref(s.destination) : null;
  const origin = airportCode(s.origin);

  return (
    <div className="min-h-dvh overflow-x-clip" data-testid="public-trip" data-post={post.id} data-verified={post.verified}>
      {post.status !== "published" ? (
        <div className="bg-ink px-4 py-2.5 text-center text-[13px] text-paper" role="status" data-testid="preview-banner">
          {post.status === "draft" ? "Preview. Only you can see this until you publish it." : "This post is hidden from everyone but you."}
        </div>
      ) : null}

      <header className="relative isolate flex min-h-[min(80dvh,780px)] flex-col justify-between overflow-hidden text-white">
        <Photo src={lead} alt="" seed={s.title} kind="trip" bare eager className="absolute inset-0 -z-10" />
        <div className="absolute inset-0 -z-10 bg-[linear-gradient(to_top,rgb(0_0_0/0.86)_0%,rgb(0_0_0/0.6)_32%,rgb(0_0_0/0.18)_62%,rgb(0_0_0/0.42)_100%)]" aria-hidden />
        <div className="mx-auto flex w-full max-w-[1080px] items-center justify-between gap-3 px-4 pt-[calc(env(safe-area-inset-top)+12px)] desk:px-8 desk:pt-6">
          <Link href="/timeline" className="inline-flex min-h-11 items-center gap-2 rounded-full font-display text-[21px]"><Mark size={24} className="[&>path]:stroke-white" />Trip Studio</Link>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => setSharing(true)} className="inline-flex h-11 items-center gap-2 rounded-full bg-white/15 px-4 text-[14px] font-semibold backdrop-blur-md transition-colors hover:bg-white/25 desk:h-10" data-testid="share-open"><Share2 size={15} aria-hidden />Share</button>
            {!self ? <button type="button" onClick={() => setReporting(true)} aria-label="Report this trip" title="Report this trip" className="grid size-11 place-items-center rounded-full bg-white/15 backdrop-blur-md transition-colors hover:bg-white/25 desk:size-10"><Flag size={15} aria-hidden /></button> : null}
          </div>
        </div>
        <div className="mx-auto w-full max-w-[1080px] px-4 pb-14 [text-shadow:0_1px_16px_rgb(0_0_0/0.35)] desk:px-8 desk:pb-16">
          {post.demo || post.earns ? <div className="mb-4 flex flex-wrap gap-1.5">{post.demo ? <DemoLabel /> : null}{post.earns ? <EarnsLabel onPhoto /> : null}</div> : null}
          <p className="font-mono text-[12px] font-medium uppercase tracking-[0.16em] opacity-95">{tripMeta(s)}</p>
          <h1 className="mt-3 max-w-[14ch] font-display text-[60px] leading-[0.92] tracking-[-0.02em] desk:max-w-[16ch] desk:text-[112px]" data-testid="share-title">{s.title}</h1>
          <div className="mt-6 inline-flex max-w-full rounded-full border border-white/35 bg-black/15 px-4 py-2 backdrop-blur-sm">
            <RouteCodes summary={s} className="text-[12.5px] text-white" max={4} />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1080px] px-4 desk:px-8">
        {/* the stamp, pressed across the cover's edge */}
        <div className="relative z-10 h-0">
          <div className="absolute right-1 top-0 -translate-y-1/2 desk:right-2"><Stamp level={post.verified} size="lg" /></div>
        </div>
        <div className="grid grid-cols-1 gap-8 pb-10 pt-9 desk:grid-cols-[minmax(0,1fr)_340px] desk:gap-x-14 desk:pb-14 desk:pt-12">
          <div className="min-w-0 space-y-6">
            <div className="flex items-center gap-3" data-testid="author-strip">
              <Link href={`/u/${post.author.handle}`} className="shrink-0 rounded-full" tabIndex={-1} aria-hidden><Avatar person={post.author} size={52} /></Link>
              <div className="min-w-0 flex-1 leading-tight">
                <Byline person={post.author} className="text-[15.5px]" />
                <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-3">
                  {post.stats.copies > 0 ? <CopyStats stats={post.stats} /> : <span>{self ? "Your trip" : "Be the first to copy it"}</span>}
                  {post.stats.saves > 0 ? <span className="tnum">· {plural(post.stats.saves, "save")}</span> : null}
                </div>
              </div>
              {!self ? <SaveButton item={post} withLabel className="shrink-0 border border-line-strong" /> : null}
            </div>
            {post.lineage ? (
              <p className="flex items-center gap-2 text-[13.5px] text-ink-2">
                <GitFork size={14} className="shrink-0 text-ink-3" aria-hidden />
                <span className="min-w-0">Copied from {post.lineage.shareToken ? <Link href={`/share/${encodeURIComponent(post.lineage.shareToken)}`} className="font-semibold text-ink underline decoration-line-strong underline-offset-2">{post.lineage.title}</Link> : <b className="font-semibold text-ink">{post.lineage.title}</b>}{post.lineage.handle ? <> by <Link href={`/u/${post.lineage.handle}`} className="font-semibold text-ink">@{post.lineage.handle}</Link></> : null}</span>
              </p>
            ) : null}
            {post.caption ? <p className="max-w-[60ch] whitespace-pre-line text-[17px] leading-[1.6] text-ink" data-testid="caption">{post.caption}</p> : null}
          </div>

          <aside className="desk:col-start-2 desk:row-span-2 desk:row-start-1" aria-label="Cost">
            <div className="desk:sticky desk:top-6">
              <CostCard post={post} />
              {!self && post.status === "published" ? <TwinCard post={post} signedIn={signedIn} /> : null}
              {self && post.status === "published" && post.shareToken ? <BookEntry shareToken={post.shareToken} className="mt-4" /> : null}
            </div>
          </aside>

          {post.moments.length > 0 || post.changeNotes.trim() ? (
            <div className="min-w-0 space-y-8">
              <Moments moments={post.moments} />
              <ChangeNotes notes={post.changeNotes} name={post.author.name.split(" ")[0] ?? post.author.name} />
            </div>
          ) : null}
        </div>

        {post.media.length > 0 ? <div className="border-t border-line py-10 desk:py-14"><Gallery media={post.media} title={s.title} /></div> : null}
      </main>

      {dossier ? (
        <section aria-label="The whole plan" className="border-t border-line">
          <div className="mx-auto max-w-[1080px] px-4 pt-10 desk:px-8 desk:pt-14">
            <p className="eyebrow mb-1.5">The whole plan</p>
            <h2 className="font-display text-[38px] leading-[1.02] desk:text-[52px]">Every day, as they planned it</h2>
            <p className="mt-2 max-w-[56ch] text-[14.5px] text-ink-2">Copy it and the route, stays and days come with it. Only what you change is planned again.</p>
          </div>
          <Storyboard dossier={dossier} mapMode={mapMode} showCover={false} showClosing={false} embedded />
        </section>
      ) : null}

      {/* partner links for the bookable pieces (they hide themselves when there are none) */}
      {post.shareToken ? <div className="mx-auto max-w-[760px] px-4 pt-2 pb-10 desk:px-8"><PartnerLinksFor shareToken={post.shareToken} title="Book the pieces yourself" note="The tickets, stays and extras in this plan, each on the partner's own site." quiet /></div> : null}

      <div className="border-t border-line">
        <div className="mx-auto max-w-[760px] px-4 py-10 desk:px-8 desk:py-14"><Questions post={post} signedIn={signedIn} /></div>
      </div>

      {more.length > 0 ? (
        <section aria-labelledby="more-h" className="border-t border-line bg-sunken/40">
          <div className="mx-auto max-w-[1080px] px-4 py-10 desk:px-8 desk:py-14">
            <div className="mb-5 flex items-end justify-between gap-3">
              <div><p className="eyebrow mb-1.5">More like this</p><h2 id="more-h" className="font-display text-[34px] leading-[1.02] desk:text-[42px]">Other trips to {s.destination}</h2></div>
              {toTrips ? <Link href={toTrips} className="hidden shrink-0 items-center gap-1 text-[13.5px] font-semibold text-ink-2 hover:text-ink desk:inline-flex">All trips to {s.destination} <ArrowRight size={13} aria-hidden /></Link> : null}
            </div>
            <ul className="-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-2 no-scrollbar desk:mx-0 desk:grid desk:grid-cols-3 desk:overflow-visible desk:px-0">
              {more.slice(0, 6).map((it) => <li key={it.id} className="w-[min(300px,82vw)] shrink-0 snap-start desk:w-auto"><PostCard item={it} variant="grid" onCopy={(x) => setCopying(forkSourceOf(x))} className="h-full" /></li>)}
            </ul>
          </div>
        </section>
      ) : null}

      {toTrips || origin ? (
        <nav aria-label="More trips like this" className="mx-auto flex max-w-[1080px] flex-wrap items-center gap-2 px-4 pt-8 desk:px-8">
          <span className="eyebrow mr-1 w-full desk:w-auto">Keep looking</span>
          {toTrips ? <Link href={toTrips} className="inline-flex h-11 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[13.5px] font-semibold hover:bg-sunken desk:h-9" data-testid="to-link">Trips to {s.destination}<ArrowRight size={13} aria-hidden /></Link> : null}
          {origin ? <Link href={fromHref(origin)} className="inline-flex h-11 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[13.5px] font-semibold hover:bg-sunken desk:h-9" data-testid="from-link">Trips from {origin}<ArrowRight size={13} aria-hidden /></Link> : null}
        </nav>
      ) : null}

      <footer className="mx-auto max-w-[1080px] px-4 py-8 text-[13px] text-ink-3 desk:px-8">
        Planned in Trip Studio. <Link href="/" className="font-semibold text-ink underline decoration-line-strong underline-offset-[3px]">Plan your own in five minutes</Link>
      </footer>

      {self ? (
        <CopyBar price={pp} note="Your trip, as others see it" label="Share" onCopy={() => setSharing(true)} />
      ) : (
        <CopyBar price={pp} note={post.viewer.copied ? "You copied this before" : `${plural(s.nights, "night")} · keep what works, change the rest`} label={post.viewer.copied ? "Copy again" : "Copy this trip"} onCopy={() => { tapCopyOnce(post.id); setCopying(source); }} />
      )}
      <CopySheet open={copying != null} source={copying} onClose={() => { setCopying(null); clearIntent(); }} signedIn={signedIn} viewerAirport={viewerAirport} />
      <ShareKitSheet open={sharing} onClose={() => setSharing(false)} post={post} />
      {!self ? <ReportSheet open={reporting} onClose={() => setReporting(false)} postId={post.id} /> : null}
    </div>
  );
}

/** A shared plan with no post behind it: the existing storyboard, and it can still be copied. */
export function SharedPlan({ dossier, shareToken, signedIn, viewerAirport, mapMode = "auto" }: { dossier: Dossier; shareToken: string; signedIn: boolean; viewerAirport: string | null; mapMode?: "auto" | "static" }) {
  const source = useMemo(() => sourceFrom(null, dossier, shareToken), [dossier, shareToken]);
  const [open, setOpen] = useState(false);
  const [intent, clearIntent] = useCopyIntent(signedIn, source);
  useEffect(() => { if (intent) setOpen(true); }, [intent]);
  const people = Math.max(1, dossier.brief.travelers.adults + dossier.brief.travelers.children);
  const pp = dossier.budget.total > 0 ? formatMoney(dossier.budget.total / people, dossier.budget.currency) : null;
  return (
    <>
      <Storyboard dossier={dossier} mapMode={mapMode} />
      <CopyBar price={pp} note={`${plural(source.nights || dossier.days.length, source.nights ? "night" : "day")} · keep what works, change the rest`} onCopy={() => setOpen(true)} />
      <CopySheet open={open} source={source} onClose={() => { setOpen(false); clearIntent(); }} signedIn={signedIn} viewerAirport={viewerAirport} />
    </>
  );
}
