"use client";

import type { FeedItem, FeedTab } from "@trip/protocol";
import { ArrowRight, Copy, Plane, RefreshCw, Users } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { AirportSetter } from "@/components/social/AirportSetter";
import { CopySheet, forkSourceOf, useCopyIntent, type ForkSource } from "@/components/social/CopySheet";
import { Segmented } from "@/components/social/Nav";
import { PostCard, PostCardSkeleton } from "@/components/social/PostCard";
import { Button } from "@/components/ui/Button";
import { airportByCode } from "@/lib/airports";
import { cn } from "@/lib/cn";
import { readLocalAirport, useFeed, useSentinel } from "@/lib/social/hooks";
import { TimelineRail } from "./Rail";

/** The empty and first-run states: what this tab is for, and the one thing to do about it. */
function Empty({ icon, title, children, action }: { icon: React.ReactNode; title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="anim-rise rounded-[26px] border border-dashed border-line-strong px-5 py-10 text-center desk:px-10 desk:py-12" data-testid="timeline-empty">
      <div className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-accent-soft text-accent-deep" aria-hidden>{icon}</div>
      <h2 className="font-display text-[30px] leading-[1.05] desk:text-[34px]">{title}</h2>
      <div className="mx-auto mt-2.5 max-w-[42ch] text-[14.5px] leading-relaxed text-ink-2">{children}</div>
      {action ? <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

export function Timeline({ signedIn, hasProfile, homeAirport, initialTab, initial }: {
  signedIn: boolean; hasProfile: boolean; homeAirport: string | null; initialTab: FeedTab;
  initial: { tab: FeedTab; items: FeedItem[]; next: string | null } | null;
}) {
  const still = useReducedMotion();
  const [tab, setTab] = useState<FeedTab>(initialTab);
  const [airport, setAirport] = useState<string | null>(homeAirport);
  const [changing, setChanging] = useState(false);
  const [copying, setCopying] = useState<ForkSource | null>(null);
  const [intent, clearIntent] = useCopyIntent(signedIn);
  useEffect(() => { if (intent) setCopying(intent); }, [intent]);

  // Without a profile, this browser may remember an airport from before.
  useEffect(() => { if (!homeAirport) { const local = readLocalAirport(); if (local) setAirport(local); } }, [homeAirport]);

  // the tab bar sticks to the top: what takes focus, or is scrolled to, must stop below it rather than under it
  useEffect(() => {
    const root = document.documentElement;
    const before = root.style.scrollPaddingTop;
    root.style.scrollPaddingTop = "84px";
    return () => { root.style.scrollPaddingTop = before; };
  }, []);

  const state = useFeed(tab, airport, initial);
  const sentinel = useRef<HTMLDivElement>(null);
  useSentinel(sentinel, state.loadMore, state.status === "ready" && Boolean(state.next));

  const choose = useCallback((t: FeedTab) => {
    setTab(t);
    setChanging(false);
    const url = new URL(window.location.href);
    if (t === "for_you") url.searchParams.delete("tab"); else url.searchParams.set("tab", t);
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
  }, []);

  const city = airportByCode(airport)?.city;
  const options = useMemo(() => [
    { id: "for_you" as const, label: "For you" },
    { id: "following" as const, label: "Following", title: "Trips from people whose trips you copied" },
    { id: "airport" as const, label: airport ? `From ${airport}` : "Your airport", title: city ? `Trips that left from ${city}` : "Trips from your home airport" },
  ], [airport, city]);

  const loading = state.status === "loading";
  const empty = !loading && state.status !== "error" && state.items.length === 0;
  const askAirport = tab === "airport" && (!airport || changing);

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn={signedIn} tab="timeline" />
      <div className="mx-auto grid max-w-[1080px] gap-10 px-4 pb-16 desk:grid-cols-[minmax(0,640px)_300px] desk:justify-center desk:px-8">
        <main className="min-w-0" aria-labelledby="timeline-title">
          <div className="pb-4 pt-6 desk:pb-5 desk:pt-10">
            <p className="eyebrow mb-2">Timeline</p>
            <h1 id="timeline-title" className="font-display text-[44px] leading-[0.95] tracking-[-0.02em] desk:text-[64px]">Trips people <span className="italic">actually</span> took</h1>
            <p className="mt-3 max-w-[46ch] text-[15px] leading-relaxed text-ink-2">The route, the days and what it really cost. Copy one, change what is different for you, and the rest is already planned.</p>
          </div>

          <div className="sticky top-0 z-20 pb-3 pt-2">
            <Segmented label="Timeline" idPrefix="tl-tab" controls="tl-panel" options={options} value={tab} onChange={choose} className="bg-sunken shadow-card" />
          </div>

          {/* one short line for a screen reader; the cards themselves are not a live region */}
          <p className="sr-only" role="status" data-testid="timeline-status">
            {loading ? "Loading trips" : state.status === "more" ? "Loading more trips" : state.status === "ready" ? `${state.items.length} ${state.items.length === 1 ? "trip" : "trips"} shown` : ""}
          </p>
          <section id="tl-panel" role="tabpanel" aria-labelledby={`tl-tab-${tab}`} aria-busy={loading || state.status === "more"} className="mt-2 space-y-5" data-testid="timeline" data-tab={tab}>
            <h2 className="sr-only">{options.find((o) => o.id === tab)?.label ?? "Trips"}</h2>
            {askAirport ? (
              <div className="anim-rise rounded-[26px] border border-line bg-surface p-5 shadow-card desk:p-6" data-testid="airport-ask">
                <div className="mb-3 flex items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-deep" aria-hidden><Plane size={18} /></span>
                  <div>
                    <h2 className="font-display text-[26px] leading-[1.05]">{airport ? "Change your airport" : "Where do you usually fly from?"}</h2>
                    <p className="mt-1 text-[14px] leading-relaxed text-ink-2">This tab shows trips that started there, so every one of them works from your door.{hasProfile ? "" : " This browser will remember it."}</p>
                  </div>
                </div>
                <AirportSetter current={airport} canSave={hasProfile} autoFocus={changing} onSaved={(c) => { setAirport(c); setChanging(false); }} onCancel={airport ? () => setChanging(false) : undefined} />
              </div>
            ) : null}

            {!askAirport && loading ? [0, 1, 2].map((i) => <PostCardSkeleton key={i} />) : null}

            {!askAirport && state.status === "error" ? (
              <div className="rounded-[26px] border border-dashed border-line-strong px-5 py-10 text-center" role="alert">
                <p className="font-display text-[28px]">The timeline did not load</p>
                <p className="mx-auto mt-2 max-w-sm text-[14.5px] text-ink-2">{state.error ?? "Try again in a moment."}</p>
                <Button variant="solid" className="mt-4 max-desk:h-11" icon={<RefreshCw size={15} />} onClick={state.retry}>Try again</Button>
              </div>
            ) : null}

            {!askAirport && empty && tab === "following" ? (
              signedIn ? (
                <Empty icon={<Copy size={20} />} title="Copying a trip follows its author" action={<Button variant="solid" className="max-desk:h-11" onClick={() => choose("for_you")}>Find a trip to copy</Button>}>
                  There is no follow button here. When you copy someone&apos;s trip and lock your copy, you follow them and they get a star. Their next trips land in this tab.
                </Empty>
              ) : (
                <Empty icon={<Users size={20} />} title="Trips from people you follow" action={<Link href="/login?next=%2Ftimeline%3Ftab%3Dfollowing" className="inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Sign in</Link>}>
                  Sign in to see new trips from the travelers whose trips you copied.
                </Empty>
              )
            ) : null}
            {!askAirport && empty && tab === "airport" && airport ? (
              <Empty icon={<Plane size={20} />} title={`No trips from ${airport} yet`} action={<><Button variant="solid" className="max-desk:h-11" onClick={() => choose("for_you")}>See all trips</Button><Button variant="outline" className="max-desk:h-11" onClick={() => setChanging(true)}>Change airport</Button></>}>
                Nobody has posted a trip that left from {city ?? airport} so far. Trips from anywhere can still be copied: your airport goes in when you copy.
              </Empty>
            ) : null}
            {!askAirport && empty && tab === "for_you" ? (
              <Empty icon={<Plane size={20} />} title="The first trips are on their way" action={<Link href="/" className="inline-flex h-11 items-center gap-1.5 rounded-full bg-accent px-5 text-[14px] font-semibold text-accent-ink hover:bg-accent-deep">Plan a trip <ArrowRight size={15} aria-hidden /></Link>}>
                Trips show up here when travelers post them, after they are home. Plan one, take it, and yours could be among the first.
              </Empty>
            ) : null}

            {!askAirport && state.items.length > 0 ? (
              <ol className="space-y-5" data-testid="feed-list">
                {state.items.map((item, i) => {
                  const fresh = i >= state.pageStart;
                  return (
                    <motion.li
                      key={item.id}
                      initial={fresh ? { opacity: 0, y: 18 } : false}
                      animate={{ opacity: 1, y: 0 }}
                      transition={still ? { duration: 0 } : { duration: 0.32, ease: [0.22, 1, 0.36, 1], delay: fresh ? Math.min(i - state.pageStart, 5) * 0.06 : 0 }}
                    >
                      <PostCard item={item} eager={i === 0} onCopy={(it) => setCopying(forkSourceOf(it))} />
                    </motion.li>
                  );
                })}
              </ol>
            ) : null}

            {!askAirport && state.status === "more" ? <PostCardSkeleton /> : null}
            {!askAirport && state.status === "more-error" ? (
              <div className="flex items-center justify-center gap-3 py-4 text-[14px] text-ink-2" role="alert">
                {state.error ?? "More trips did not load."}
                <Button size="sm" variant="outline" className="max-desk:h-11" onClick={state.retry}>Try again</Button>
              </div>
            ) : null}
            <div ref={sentinel} aria-hidden className="h-px" />
            {!askAirport && state.status === "ready" && !state.next && state.items.length > 2 ? (
              <p className={cn("py-6 text-center text-[13.5px] text-ink-3")}>That is every trip here for now. <Link href="/" className="font-semibold text-ink underline decoration-line-strong underline-offset-[3px]">Plan your own</Link></p>
            ) : null}
          </section>
        </main>

        <TimelineRail signedIn={signedIn} hasProfile={hasProfile} airport={airport} onChangeAirport={() => { choose("airport"); setChanging(true); }} />
      </div>

      <CopySheet open={copying != null} source={copying} onClose={() => { setCopying(null); clearIntent(); }} signedIn={signedIn} viewerAirport={airport} />
    </div>
  );
}
