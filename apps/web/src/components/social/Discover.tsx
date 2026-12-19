"use client";

import type { FeedItem } from "@trip/protocol";
import { ArrowRight, Plane, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { cn } from "@/lib/cn";
import { fetchFeed, fetchTripsTo } from "@/lib/social/api";
import { useSentinel } from "@/lib/social/hooks";
import { Button } from "../ui/Button";
import { CopySheet, forkSourceOf, useCopyIntent, type ForkSource } from "./CopySheet";
import { PostCard, PostCardSkeleton } from "./PostCard";

/** A link chip in the "where they went" / "where they flew from" row. */
export interface DiscoverChip { href: string; label: string; sub?: string | null; on?: boolean }

/**
 * The split-flap board at the top of a discovery page: a code or a place name in flap tiles, the way a departures
 * board shows it. Long names fall back to plain type so the board never scrolls.
 */
function Board({ kind, word, lines }: { kind: "from" | "to"; word: string; lines: ReactNode }) {
  const letters = word.toUpperCase();
  const tiles = letters.length <= 10;
  return (
    <div className="relative overflow-hidden rounded-[20px] border border-white/10 bg-[#151513] p-3.5 text-[#f3eee4] shadow-card desk:min-w-[300px] desk:rounded-[22px] desk:p-5" data-testid="discover-board">
      <div className="flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.2em] text-[#f3eee4]/60">
        <Plane size={12} className={kind === "to" ? "rotate-45" : "-rotate-45"} aria-hidden />{kind === "from" ? "Departures" : "Arrivals"}
      </div>
      {tiles ? (
        <div className="mt-2.5 flex flex-wrap gap-1 desk:mt-3" aria-hidden>
          {[...letters].map((ch, i) => (
            <span
              key={`${ch}-${i}`}
              className={cn("flap relative grid h-[40px] w-[30px] place-items-center rounded-[6px] bg-[#262622] font-mono text-[24px] font-medium leading-none desk:h-[58px] desk:w-[42px] desk:text-[36px]", ch === " " && "bg-transparent")}
              style={{ animationDelay: `${120 + i * 70}ms` }}
            >
              {ch === " " ? "" : ch}
              {ch === " " ? null : <span className="absolute inset-x-0 top-1/2 h-px bg-black/60" />}
            </span>
          ))}
        </div>
      ) : (
        <p className="mt-3 font-mono text-[26px] font-medium uppercase leading-tight tracking-[0.06em] desk:text-[32px]" aria-hidden>{letters}</p>
      )}
      <div className="mt-2.5 border-t border-dashed border-white/15 pt-2 font-mono text-[11px] uppercase tracking-[0.12em] text-[#f3eee4]/75 desk:mt-3 desk:pt-2.5 desk:text-[11.5px]">{lines}</div>
    </div>
  );
}

function Chips({ label, chips }: { label: string; chips: DiscoverChip[] }) {
  if (chips.length === 0) return null;
  return (
    <nav aria-label={label} className="mb-6 desk:mb-8">
      <p className="eyebrow mb-2.5">{label}</p>
      <ul className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 no-scrollbar desk:mx-0 desk:flex-wrap desk:overflow-visible desk:px-0">
        {chips.map((c) => (
          <li key={c.href} className="shrink-0">
            <Link
              href={c.href} aria-current={c.on ? "page" : undefined}
              className={cn("inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-full border px-4 text-[14px] font-semibold transition-colors desk:h-10", c.on ? "border-ink bg-ink text-paper" : "border-line-strong bg-surface text-ink hover:bg-sunken")}
              data-testid="discover-chip"
            >
              {c.label}
              {c.sub ? <span className={cn("font-mono text-[11.5px] font-medium", c.on ? "text-paper/70" : "text-ink-3")}>{c.sub}</span> : null}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * A public discovery page (/from/JFK, /to/lisbon): the board, the chips that cross to the other kind of page, and
 * every matching trip as a grid of passes. With `airport`, more trips page in from the feed as the reader scrolls.
 */
export function DiscoverPage({
  kind, eyebrow, title, lede, board, chipsLabel, chips, items: first, next: firstNext, airport, destination, signedIn, viewerAirport, empty, footer,
}: {
  kind: "from" | "to"; eyebrow: string; title: ReactNode; lede: ReactNode;
  board: { word: string; lines: ReactNode };
  chipsLabel: string; chips: DiscoverChip[];
  items: FeedItem[]; next: string | null; airport?: string | null;
  /** On "Trips to …": the place, and the airport the list is narrowed to, for loading more. */
  destination?: { slug: string; from: string | null };
  signedIn: boolean; viewerAirport: string | null;
  empty: { title: string; body: ReactNode; actions: ReactNode };
  footer?: ReactNode;
}) {
  const [items, setItems] = useState(first);
  const [next, setNext] = useState(firstNext);
  const [status, setStatus] = useState<"ready" | "more" | "error">("ready");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setItems(first); setNext(firstNext); setStatus("ready"); }, [first, firstNext]);

  const [copying, setCopying] = useState<ForkSource | null>(null);
  const [intent, clearIntent] = useCopyIntent(signedIn);
  useEffect(() => { if (intent) setCopying(intent); }, [intent]);

  const busy = useRef(false);
  const canMore = Boolean((airport || destination) && next);
  const loadMore = useCallback(() => {
    if (!(airport || destination) || !next || busy.current) return;
    busy.current = true;
    setStatus("more");
    const more = destination ? fetchTripsTo(destination.slug, destination.from, next) : fetchFeed("airport", next, airport ?? null);
    void more.then((r) => {
      busy.current = false;
      if (!r.ok) { setStatus("error"); setError(r.error); return; }
      setItems((list) => { const seen = new Set(list.map((i) => i.id)); return [...list, ...r.data.items.filter((i) => !seen.has(i.id))]; });
      setNext(r.data.next);
      setStatus("ready");
    });
  }, [airport, destination, next]);
  const sentinel = useRef<HTMLDivElement>(null);
  useSentinel(sentinel, loadMore, status === "ready" && canMore);

  return (
    <div className="min-h-dvh overflow-x-clip" data-testid={`discover-${kind}`}>
      <AppHeader signedIn={signedIn} />
      <main className="mx-auto max-w-[1080px] px-4 pb-16 desk:px-8">
        <header className="grid grid-cols-1 gap-5 pb-6 pt-7 desk:grid-cols-[minmax(0,1fr)_auto] desk:items-end desk:gap-10 desk:pb-10 desk:pt-12">
          <div className="min-w-0">
            <p className="eyebrow mb-2">{eyebrow}</p>
            <h1 className="font-display text-[50px] leading-[0.94] tracking-[-0.02em] desk:text-[84px]" data-testid="discover-title">{title}</h1>
            <p className="mt-3 max-w-[52ch] text-[15px] leading-relaxed text-ink-2">{lede}</p>
          </div>
          <Board kind={kind} word={board.word} lines={board.lines} />
        </header>

        <Chips label={chipsLabel} chips={chips} />

        {items.length === 0 ? (
          <div className="anim-rise rounded-[26px] border border-dashed border-line-strong px-5 py-10 text-center desk:px-10 desk:py-14" data-testid="discover-empty">
            <div className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-accent-soft text-accent-deep" aria-hidden><Plane size={20} /></div>
            <h2 className="font-display text-[30px] leading-[1.05] desk:text-[36px]">{empty.title}</h2>
            <div className="mx-auto mt-2.5 max-w-[44ch] text-[14.5px] leading-relaxed text-ink-2">{empty.body}</div>
            <div className="mt-5 flex flex-wrap justify-center gap-2">{empty.actions}</div>
          </div>
        ) : (
          <section aria-labelledby="discover-trips" aria-busy={status === "more"}>
            <h2 id="discover-trips" className="sr-only">Trips</h2>
            <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 desk:grid-cols-3" data-testid="discover-list">
              {items.map((item, i) => (
                <li key={item.id} className="anim-rise" style={{ animationDelay: `${Math.min(i % 12, 8) * 45}ms` }}>
                  <PostCard item={item} variant="grid" eager={i < 3} onCopy={(it) => setCopying(forkSourceOf(it))} className="h-full" />
                </li>
              ))}
              {status === "more" ? [0, 1, 2].map((i) => <li key={`s${i}`}><PostCardSkeleton variant="grid" /></li>) : null}
            </ul>
            <div ref={sentinel} aria-hidden />
            {status === "error" ? (
              <div className="flex flex-wrap items-center justify-center gap-3 py-6 text-[14px] text-ink-2" role="alert">
                {error ?? "More trips did not load."}
                <Button variant="outline" className="max-desk:h-11" icon={<RefreshCw size={14} />} onClick={() => { setStatus("ready"); loadMore(); }}>Try again</Button>
              </div>
            ) : null}
            {canMore && status === "ready" ? (
              <div className="flex justify-center pt-8"><Button variant="outline" className="max-desk:h-11" onClick={loadMore}>More trips</Button></div>
            ) : null}
          </section>
        )}

        {footer ? <div className="mt-12 border-t border-line pt-8">{footer}</div> : null}
      </main>
      <CopySheet open={copying != null} source={copying} onClose={() => { setCopying(null); clearIntent(); }} signedIn={signedIn} viewerAirport={viewerAirport} />
    </div>
  );
}

/** "Trips to Vietnam →": a quiet link to another discovery page. */
export function DiscoverLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="inline-flex min-h-11 items-center gap-1.5 text-[14px] font-semibold text-ink-2 underline decoration-line-strong underline-offset-[3px] hover:text-ink">
      {children}<ArrowRight size={14} aria-hidden />
    </Link>
  );
}
