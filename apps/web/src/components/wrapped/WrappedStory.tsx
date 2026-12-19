"use client";

import { ChevronLeft, ChevronRight, Download, Pause, Play, Share, X } from "lucide-react";
import { useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { loadFaces } from "../share-kit/assets";
import type { Faces } from "../share-kit/paint";
import { toPng, useShareActions } from "../share-kit/share";
import { DONE, paintWrapped, TONE_BG, WRAPPED_SECONDS, WRAPPED_SETTLED, wrappedCardModel, wrappedSlides, type WrappedSlide } from "../share-kit/wrapped";
import type { Wrapped } from "./model";

export interface WrappedStoryProps {
  wrapped: Wrapped;
  handle: string | null;
  /** Years the picker offers (the one shown included). One year or none: no picker. */
  years: number[];
  onYear: (year: number) => void;
  closeHref: string;
}

/** A press shorter than this is a tap; held longer, it pauses the story until it is let go. */
const HOLD_MS = 220;
const SWIPE_PX = 48;

const fileName = (year: number, i: number, s: WrappedSlide): string => `trip-wrapped-${year}-${String(i + 1).padStart(2, "0")}-${s.key.toLowerCase()}.png`;

/**
 * Trip Wrapped as a full-screen story: a canvas per slide, drawn live; tap the right of it (or swipe, or press the
 * arrow keys) to go on, the left to go back, and hold to pause. With reduced motion each slide is a still, and
 * nothing moves on by itself.
 */
export function WrappedStory({ wrapped, handle, years, onYear, closeHref }: WrappedStoryProps) {
  const router = useRouter();
  const prefersReduced = useReducedMotion();
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  // The server cannot know the setting: the first render assumes motion, so hydration matches, then this corrects it.
  const reduced = Boolean(origin) && Boolean(prefersReduced);
  const model = useMemo(() => wrappedCardModel(wrapped, handle, origin || "https://tripstudio.app"), [wrapped, handle, origin]);
  const slides = useMemo(() => wrappedSlides(model), [model]);
  const last = slides.length - 1;

  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [faces, setFaces] = useState<Faces | null>(null);
  const [files, setFiles] = useState<Map<number, File>>(() => new Map());
  const [box, setBox] = useState({ w: 0, h: 0 });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fillRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const tRef = useRef(0);
  const pausedRef = useRef(false);
  const heldRef = useRef(false);
  pausedRef.current = paused;
  heldRef.current = held;

  const { shareable, share, download } = useShareActions({ title: `My ${wrapped.year} in trips`, url: null });

  useEffect(() => {
    let alive = true;
    void loadFaces().then((f) => { if (alive) setFaces(f); });
    return () => { alive = false; };
  }, []);

  // The stage is the largest 9:16 box that fits the space between the bars.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      const w = Math.floor(Math.min(width, (height * 9) / 16));
      setBox({ w, h: Math.floor((w * 16) / 9) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Moving while paused stays paused, and shows the slide finished rather than at its blank first frame.
  const go = useCallback((i: number) => {
    tRef.current = pausedRef.current ? WRAPPED_SETTLED : 0;
    setIndex(Math.max(0, Math.min(last, i)));
  }, [last]);
  const next = useCallback(() => { if (index < last) go(index + 1); else tRef.current = Math.max(tRef.current, WRAPPED_SECONDS); }, [go, index, last]);
  const prev = useCallback(() => { if (index > 0) go(index - 1); else tRef.current = pausedRef.current ? WRAPPED_SETTLED : 0; }, [go, index]);
  const close = useCallback(() => router.push(closeHref), [router, closeHref]);

  // The loop: advance the clock unless paused or held, draw the slide at that moment, fill its progress segment.
  useEffect(() => {
    const canvas = canvasRef.current;
    const slide = slides[index];
    if (!faces || !canvas || !slide) return;
    fillRefs.current.forEach((el, i) => { if (el && i !== index) el.style.transform = `scaleX(${i < index ? 1 : 0})`; });
    let raf = 0;
    let before = performance.now();
    let drawn = -1;
    const tick = (now: number): void => {
      const dt = Math.min(0.1, (now - before) / 1000);
      before = now;
      const running = !reduced && !pausedRef.current && !heldRef.current && !document.hidden;
      if (running) tRef.current += dt;
      const t = reduced ? DONE : Math.min(tRef.current, WRAPPED_SECONDS);
      if (t !== drawn) { paintWrapped(canvas, slide, faces, t); drawn = t; }
      const fill = fillRefs.current[index];
      if (fill) fill.style.transform = `scaleX(${reduced ? 1 : Math.min(1, tRef.current / WRAPPED_SECONDS)})`;
      if (running && index < last && tRef.current >= WRAPPED_SECONDS) { go(index + 1); return; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [faces, slides, index, last, reduced, go]);

  // Every slide as a finished PNG, made ahead of time: Safari only opens the share sheet straight from a tap.
  useEffect(() => {
    if (!faces || !origin) return;
    let cancelled = false;
    const off = document.createElement("canvas");
    void (async () => {
      const made = new Map<number, File>();
      for (let i = 0; i < slides.length; i++) {
        await new Promise((r) => setTimeout(r, 40));
        if (cancelled) return;
        paintWrapped(off, slides[i]!, faces, DONE);
        const file = await toPng(off, fileName(wrapped.year, i, slides[i]!));
        if (cancelled) return;
        if (file) { made.set(i, file); setFiles(new Map(made)); }
      }
    })();
    return () => { cancelled = true; };
  }, [faces, origin, slides, wrapped.year]);

  const fileFor = useCallback(async (i: number): Promise<File | null> => {
    const ready = files.get(i);
    if (ready || !faces || !slides[i]) return ready ?? null;
    const off = document.createElement("canvas");
    paintWrapped(off, slides[i]!, faces, DONE);
    return toPng(off, fileName(wrapped.year, i, slides[i]!));
  }, [files, faces, slides, wrapped.year]);

  const send = useCallback(async (i: number) => {
    setPaused(true);
    const file = await fileFor(i);
    if (!file) return;
    if (shareable) await share(file); else download(file);
  }, [fileFor, shareable, share, download]);

  // Keys: arrows move, Space or K pauses, Home and End jump, Escape closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName ?? "";
      if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
      switch (e.key) {
        case "ArrowRight": next(); break;
        case "ArrowLeft": prev(); break;
        case "Home": go(0); break;
        case "End": go(last); break;
        case " ": if (tag === "BUTTON" || tag === "A") return; setPaused((p) => !p); break;
        case "k": case "K": setPaused((p) => !p); break;
        case "Escape": close(); break;
        default: return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, go, last, close]);

  // Pointer: tap left or right, swipe across to move, swipe down to close, hold to pause.
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const onDown = (e: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    press.current = { x: e.clientX, y: e.clientY, timer: window.setTimeout(() => setHeld(true), HOLD_MS) };
  };
  const onUp = (e: ReactPointerEvent<HTMLCanvasElement>): void => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    window.clearTimeout(p.timer);
    const wasHeld = heldRef.current;
    setHeld(false);
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy)) { if (dx < 0) next(); else prev(); return; }
    if (dy > SWIPE_PX * 2.5 && dy > Math.abs(dx) * 1.5) { close(); return; }
    if (wasHeld || Math.hypot(dx, dy) > 12) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX - rect.left < rect.width * 0.3) prev(); else next();
  };
  const onCancel = (): void => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
    setHeld(false);
  };

  const slide = slides[index];
  if (!slide) return null;
  const tone = slide.tone;
  const onLight = tone === "paper";
  const isLast = index === last;
  const ShareIcon = shareable ? Share : Download;
  const shareWord = shareable ? "Share" : "Download";
  const stopped = paused || reduced;

  return (
    <main
      className={cn(
        "fixed inset-0 flex select-none flex-col overflow-hidden bg-[var(--slide-bg)] transition-colors duration-500 dark:bg-[#0c0b0a] dark:text-[#f3ede1]",
        onLight ? "text-[#1b1915]" : "text-[#fffaf4]",
      )}
      style={{ "--slide-bg": TONE_BG[tone] } as CSSProperties}
      aria-label={`Trip Wrapped ${wrapped.year}`}
    >
      <h1 className="sr-only">Your {wrapped.year} in trips</h1>

      <header className={cn("relative z-10 shrink-0 px-3 pt-[max(8px,env(safe-area-inset-top))] transition-opacity duration-200", held && "opacity-0")}>
        <div className="mx-auto flex max-w-[560px] gap-1" aria-hidden>
          {slides.map((s, i) => (
            <span key={s.key} className="h-[3px] flex-1 overflow-hidden rounded-full bg-current/25">
              <span ref={(el) => { fillRefs.current[i] = el; }} className="block h-full origin-left rounded-full bg-current" style={{ transform: "scaleX(0)" }} />
            </span>
          ))}
        </div>
        <div className="mx-auto mt-1 flex h-12 max-w-[560px] items-center gap-1">
          <p className="min-w-0 truncate text-[13.5px] font-semibold">
            <span className="sr-only">Slide {index + 1} of {slides.length}: </span>{slide.label}
          </p>
          {years.length > 1 ? (
            <label className="ml-1 inline-flex items-center">
              <span className="sr-only">Year</span>
              <select
                value={wrapped.year}
                onChange={(e) => onYear(Number(e.target.value))}
                className="tap h-8 cursor-pointer rounded-full border border-current/35 bg-transparent px-2.5 text-[13px] font-semibold tnum text-current outline-offset-2 focus-visible:outline-2 focus-visible:outline-current"
              >
                {years.map((y) => <option key={y} value={y} className="text-[#1b1915]">{y}</option>)}
              </select>
            </label>
          ) : null}
          <span className="flex-1" />
          {reduced ? null : (
            <IconButton label={paused ? "Play" : "Pause"} onClick={() => setPaused((p) => !p)} testId="wrapped-pause">
              {paused ? <Play size={19} /> : <Pause size={19} />}
            </IconButton>
          )}
          <IconButton label={`${shareWord} this slide`} onClick={() => void send(index)} testId="wrapped-share-slide">
            <ShareIcon size={19} />
          </IconButton>
          <Link href={closeHref} aria-label="Close Wrapped" className="tap grid size-10 place-items-center rounded-full hover:bg-current/10 focus-visible:outline-2 focus-visible:outline-current">
            <X size={21} aria-hidden />
          </Link>
        </div>
      </header>

      <div ref={stageRef} className="relative min-h-0 flex-1 desk:px-4 desk:py-2">
        <div
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[14px] dark:shadow-[0_24px_60px_-20px_rgb(0_0_0/0.9)]"
          style={{ width: box.w || undefined, height: box.h || undefined, visibility: box.w ? "visible" : "hidden", backgroundColor: TONE_BG[tone] }}
        >
          <canvas
            ref={canvasRef}
            width={1080}
            height={1920}
            role="img"
            aria-label={slide.alt}
            data-testid="wrapped-canvas"
            data-slide={slide.key}
            className="block size-full touch-none [-webkit-touch-callout:none]"
            onPointerDown={onDown}
            onPointerUp={onUp}
            onPointerCancel={onCancel}
            onContextMenu={(e) => e.preventDefault()}
          />
        </div>
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic>{`${slide.label}. ${slide.alt}${paused && !reduced ? " Paused." : ""}`}</p>

      <footer className={cn("relative z-10 shrink-0 px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-2 transition-opacity duration-200", held && "opacity-0")}>
        <div className="mx-auto flex h-[96px] max-w-[560px] items-center gap-2">
          {isLast ? (
            <div className="flex w-full flex-col gap-2">
              <button
                type="button"
                onClick={() => void send(last)}
                data-testid="wrapped-share-year"
                className={cn(
                  "tap inline-flex h-11 items-center justify-center gap-2 rounded-full text-[15px] font-semibold transition-transform active:scale-[0.97]",
                  "bg-[#fffaf4] text-[#b23018] dark:bg-accent dark:text-accent-ink",
                )}
              >
                <ShareIcon size={17} aria-hidden /> {shareable ? "Share your year" : "Download your year"}
              </button>
              <Link
                href={`/?idea=${encodeURIComponent(`My first trip of ${wrapped.year + 1}: `)}`}
                className="tap inline-flex h-11 items-center justify-center rounded-full border border-current/45 text-[15px] font-semibold hover:bg-current/10"
              >
                Plan next year&apos;s first trip
              </Link>
            </div>
          ) : (
            <>
              <IconButton label="Previous slide" onClick={prev} disabled={index === 0}><ChevronLeft size={22} /></IconButton>
              <p className="flex-1 text-center text-[12.5px] leading-snug">
                {stopped ? "Tap the right side to go on" : "Tap to go on · hold to pause"}
              </p>
              <IconButton label="Next slide" onClick={next}><ChevronRight size={22} /></IconButton>
            </>
          )}
        </div>
      </footer>
    </main>
  );
}

function IconButton({ label, onClick, children, disabled, testId }: { label: string; onClick: () => void; children: ReactNode; disabled?: boolean; testId?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className="tap grid size-10 shrink-0 place-items-center rounded-full transition-[background-color,opacity] hover:bg-current/10 focus-visible:outline-2 focus-visible:outline-current disabled:opacity-30"
    >
      <span aria-hidden>{children}</span>
    </button>
  );
}
