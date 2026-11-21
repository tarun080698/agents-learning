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

export function Lane({ feed, crew, thinking, thinkingText, isLive, className, actSeq = 0 }: {
  /** Goes up by one each time the traveler acts; their own action always brings the latest card into view. */
  actSeq?: number;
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

  // The traveler just acted (sent a message, answered a card): for a few seconds whatever arrives is theirs to
  // see, wherever they had scrolled to. Their own send always wins over "do not move a reader who scrolled up".
  const ownUntil = useRef(0);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (settle.current) clearTimeout(settle.current); }, []);
  useEffect(() => {
    if (actSeq === 0) return;
    ownUntil.current = Date.now() + 8000;
  }, [actSeq]);

  // New cards: follow them, unless the reader scrolled up to look at something.
  useEffect(() => {
    if (!mounted.current) return;
    const fresh = feed.filter((c) => !seen.current.has(c.id));
    if (fresh.length === 0) return;
    for (const c of fresh) seen.current.add(c.id);
    const el = scroller.current;
    if (!el) return;
    const own = fresh.some((c) => c.payload.type === "user_message") || Date.now() < ownUntil.current;
    if (!atBottom.current && !own) { setUnseen((n) => n + fresh.length); return; }
    setUnseen(0);
    atBottom.current = true;
    const follow = () => {
      if (own) { toBottom(true); return; }
      // An agent's card taller than the lane is shown from its top; anything shorter, from the end of the feed.
      // Measured against the lane itself: `offsetTop` is useless here, because a card that is animating in has a
      // transform, which makes its own wrapper the offset parent and its offsetTop 0 (that sent the lane to the top).
      const first = el.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(fresh[0]!.id)}"]`);
      if (!first) { toBottom(true); return; }
      const top = first.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
      const tall = el.scrollHeight - top > el.clientHeight - 24;
      if (tall) el.scrollTo({ top: Math.max(0, Math.min(top - 16, el.scrollHeight - el.clientHeight)), behavior: scrollBehavior() });
      else toBottom(true);
    };
    // Not cancelled when the feed changes again: a second view landing in the same frame must not lose the scroll.
    requestAnimationFrame(follow);
    // Answered cards fold to a summary about half a second later, which moves the end of the feed: settle once more.
    if (own) {
      if (settle.current) clearTimeout(settle.current);
      settle.current = setTimeout(() => { settle.current = null; if (atBottom.current) toBottom(true); }, 700);
    }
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
          className="tap absolute bottom-3 left-1/2 z-10 inline-flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-semibold text-paper shadow-pop anim-rise"
          data-testid="new-below"
        >
          New <ArrowDown size={14} aria-hidden /><span className="sr-only">{unseen === 1 ? "1 new card below" : `${unseen} new cards below`}</span>
        </button>
      ) : null}
    </main>
  );
}
