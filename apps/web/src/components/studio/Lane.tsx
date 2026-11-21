"use client";

import type { Card, CrewStatus } from "@trip/protocol";
import { ArrowDown } from "lucide-react";
import { motion } from "motion/react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { scrollBehavior } from "@/lib/format";
import { CardView } from "../cards/CardView";
import { Avatar, crewRoster } from "./Crew";

const NEAR_BOTTOM = 140;

/** Never a bare spinner: say who is working and on what. */
export function TypingRow({ crew, fallback }: { crew: CrewStatus[]; fallback: string }) {
  // The Director is always "pacing the journey"; when anyone else is at work, they are the news.
  const working = useMemo(() => {
    const all = crewRoster(crew).filter((m) => m.state === "working");
    const doing = all.filter((m) => m.id !== "director");
    return doing.length > 0 ? doing : all;
  }, [crew]);
  const [i, setI] = useState(0);
  useEffect(() => {
    if (working.length < 2) return;
    const id = setInterval(() => setI((n) => n + 1), 2400);
    return () => clearInterval(id);
  }, [working.length]);
  const current = working.length > 0 ? working[i % working.length] : null;
  return (
    <div className="flex items-center gap-3 py-1" data-testid="typing-row" aria-hidden>
      <div className="flex shrink-0 -space-x-1.5">
        {working.length > 0 ? working.slice(0, 4).map((m) => <Avatar key={m.id} m={m} size={28} />) : <span className="grid size-7 place-items-center rounded-full bg-accent font-mono text-[10px] font-medium text-accent-ink">Co</span>}
      </div>
      <div className="min-w-0 flex-1 text-[13.5px] leading-snug text-ink-2">
        <span key={current?.id ?? "fallback"} className="block truncate anim-fade">
          {current ? <><b className="font-semibold text-ink">{current.name}</b>{current.note ? <> · {current.note}</> : " is working"}</> : fallback}
        </span>
      </div>
      <span className="flex shrink-0 gap-1 pr-1">
        {[0, 1, 2].map((d) => <span key={d} className="typing-dot size-1.5 rounded-full bg-ink-3" style={{ animationDelay: `${d * 160}ms` }} />)}
      </span>
    </div>
  );
}

/**
 * One card in the lane. Memoized on the card object: views keep a card's identity while its content is
 * unchanged (see `shareStructure`), so a new view re-renders only the cards that actually differ.
 */
const LaneItem = memo(function LaneItem({ card, live }: { card: Card; live: boolean }) {
  return (
    <motion.div
      id={`card-${card.id}`} tabIndex={-1} className="rounded-[22px] outline-offset-4"
      initial={live ? { opacity: 0, y: 12 } : false} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
    >
      <CardView card={card} />
    </motion.div>
  );
});

export function Lane({ feed, crew, thinking, thinkingText, isLive, className }: {
  feed: Card[]; crew: CrewStatus[]; thinking: boolean; thinkingText: string; isLive: (id: string) => boolean; className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const seen = useRef<Set<string>>(new Set());
  const mounted = useRef(false);
  const [unseen, setUnseen] = useState(0);

  const toBottom = useCallback((smooth: boolean) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? scrollBehavior() : "auto" });
  }, []);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    if (atBottom.current) setUnseen(0);
  }, []);

  // First paint: start at the newest card, no animation.
  useLayoutEffect(() => {
    if (mounted.current || feed.length === 0) return;
    mounted.current = true;
    for (const c of feed) seen.current.add(c.id);
    toBottom(false);
  }, [feed, toBottom]);

  // New cards: follow them, unless the reader scrolled up to look at something.
  useEffect(() => {
    if (!mounted.current) return;
    const fresh = feed.filter((c) => !seen.current.has(c.id));
    if (fresh.length === 0) return;
    for (const c of fresh) seen.current.add(c.id);
    const el = scroller.current;
    if (!el) return;
    if (!atBottom.current && !fresh.some((c) => c.payload.type === "user_message")) { setUnseen((n) => n + fresh.length); return; }
    requestAnimationFrame(() => {
      const first = el.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(fresh[0]!.id)}"]`);
      const tall = first ? el.scrollHeight - first.offsetTop > el.clientHeight - 24 : false;
      if (first && tall) el.scrollTo({ top: Math.max(0, first.offsetTop - 16), behavior: scrollBehavior() });
      else toBottom(true);
    });
  }, [feed, toBottom]);

  // The typing row appearing should not strand it below the fold.
  useEffect(() => {
    if (thinking && atBottom.current && mounted.current) requestAnimationFrame(() => toBottom(true));
  }, [thinking, toBottom]);

  return (
    <main className={cn("relative min-h-0", className)} aria-label="Conversation with the Concierge">
      <div ref={scroller} onScroll={onScroll} className="scroll-thin h-full overflow-y-auto overscroll-contain" data-testid="lane" id="lane" tabIndex={-1}>
        <div className="mx-auto flex w-full max-w-[720px] flex-col gap-3.5 px-3 pb-6 pt-4 desk:gap-4 desk:px-6 desk:pt-6" role="log" aria-label="Conversation">
          {feed.map((card) => <LaneItem key={card.id} card={card} live={isLive(card.id)} />)}
          {thinking ? <TypingRow crew={crew} fallback={thinkingText} /> : null}
        </div>
      </div>
      {unseen > 0 ? (
        <button
          type="button" onClick={() => { setUnseen(0); toBottom(true); }}
          className="absolute bottom-3 left-1/2 z-10 inline-flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-semibold text-paper shadow-pop anim-rise"
          data-testid="new-below"
        >
          <ArrowDown size={14} aria-hidden />{unseen === 1 ? "1 new" : `${unseen} new`}
        </button>
      ) : null}
    </main>
  );
}
