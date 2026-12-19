"use client";

import type { PostDetail } from "@trip/protocol";
import { ChevronLeft, ChevronRight, Clapperboard, Download, Images, Link2, Loader2, Pause, Play, Share, X } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/cn";
import { recordEvent } from "@/lib/social/api";
import { withVia } from "@/lib/social/via";
import { scrollBehavior } from "@/lib/format";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { loadFaces, loadImages } from "./assets";
import { cardsFor, paintCard, type Assets, type CardSpec } from "./cards";
import { buildShareModel, type ShareModel } from "./helpers";
import { recordCanvas, reelFormat, type ReelFormat, type Recording } from "./recorder";
import { buildReel, drawReel, REEL_SECONDS, REEL_STILL, type ReelScene } from "./reel";
import { toPng, useShareActions, type ShareOutcome } from "./share";

export interface ShareKitSheetProps {
  open: boolean;
  onClose: () => void;
  post: PostDetail;
}

/** Story cards and a route reel for Instagram and TikTok, in a bottom sheet: swipe, then share, download or copy the link. */
export function ShareKitSheet({ open, onClose, post }: ShareKitSheetProps) {
  return (
    <Sheet open={open} onClose={onClose} title="Share to stories">
      <ShareKit post={post} />
    </Sheet>
  );
}

/* ------------------------------------------------------------------ the kit */

type Mode = "cards" | "reel";

function ShareKit({ post }: { post: PostDetail }) {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const model = useMemo(() => buildShareModel(post, origin || "https://tripstudio.app"), [post, origin]);
  const cards = useMemo(() => cardsFor(model), [model]);
  const [mode, setMode] = useState<Mode>("cards");
  const [assets, setAssets] = useState<Assets | null>(null);
  const photoKey = [model.cover, ...model.photos.slice(0, 6), model.author.avatar].join("|");

  useEffect(() => {
    let live = true;
    void Promise.all([loadFaces(), loadImages(photoKey.split("|"))]).then(([faces, images]) => { if (live) setAssets({ faces, images }); });
    return () => { live = false; };
  }, [photoKey]);

  const id = useId();
  const tabs: { key: Mode; label: string; icon: typeof Images }[] = [
    { key: "cards", label: "Story cards", icon: Images },
    { key: "reel", label: "Route reel", icon: Clapperboard },
  ];
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next: Mode = mode === "cards" ? "reel" : "cards";
    setMode(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };

  return (
    <div className="mx-auto w-full max-w-[460px] pb-1 [--slide-h:clamp(300px,calc(82dvh-292px),460px)]" data-testid="share-kit">
      <div role="tablist" aria-label="What to share" className="grid h-11 grid-cols-2 rounded-full bg-sunken p-1" onKeyDown={onTabKey}>
        {tabs.map((t) => {
          const Icon = t.icon;
          const on = mode === t.key;
          return (
            <button
              key={t.key} id={`${id}-tab-${t.key}`} type="button" role="tab" aria-selected={on} aria-controls={`${id}-panel-${t.key}`} tabIndex={on ? 0 : -1}
              onClick={() => setMode(t.key)}
              className={cn("tap inline-flex items-center justify-center gap-2 rounded-full text-[14px] font-semibold transition-[background-color,color,box-shadow] duration-150",
                on ? "bg-surface text-ink shadow-[0_1px_2px_rgb(27_25_21/0.12),0_4px_10px_-4px_rgb(27_25_21/0.18)]" : "text-ink-2 hover:text-ink")}
            >
              <Icon size={16} aria-hidden />{t.label}
            </button>
          );
        })}
      </div>
      <div id={`${id}-panel-cards`} role="tabpanel" aria-labelledby={`${id}-tab-cards`} hidden={mode !== "cards"}>
        <CardsPanel cards={cards} assets={assets} model={model} postId={post.id} />
      </div>
      <div id={`${id}-panel-reel`} role="tabpanel" aria-labelledby={`${id}-tab-reel`} hidden={mode !== "reel"}>
        {mode === "reel" ? <ReelPanel model={model} assets={assets} postId={post.id} /> : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ cards */

/**
 * The link a share carries says where it came from (`?via=story` or `?via=reel`), so a copy made from it can be
 * counted; the address printed on the card itself stays clean. Each share, save and copied link is counted once.
 */
function useTrackedShare(model: ShareModel, postId: string, channel: "card" | "reel") {
  const url = useMemo(() => (model.url ? withVia(model.url, channel === "card" ? "story" : "reel") : null), [model.url, channel]);
  const onDone = useCallback((kind: ShareOutcome) => recordEvent(postId, { kind, channel }), [postId, channel]);
  return useShareActions({ title: model.title, url, onDone });
}

function CardsPanel({ cards, assets, model, postId }: { cards: CardSpec[]; assets: Assets | null; model: ShareModel; postId: string }) {
  const track = useRef<HTMLDivElement>(null);
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const [active, setActive] = useState(0);
  const [painted, setPainted] = useState<Set<number>>(() => new Set());
  const [files, setFiles] = useState<Record<string, File>>({});
  const [busy, setBusy] = useState(false);
  const { shareable, share, copyLink, download, toast } = useTrackedShare(model, postId, "card");
  const current = cards[Math.min(active, cards.length - 1)]!;

  // Paint the card in view first, then the rest a frame apart so the sheet stays responsive.
  useEffect(() => {
    if (!assets) return;
    let cancelled = false;
    setPainted(new Set());
    setFiles({});
    const order = [active, ...cards.map((_, i) => i).filter((i) => i !== active)];
    let k = 0;
    const step = () => {
      if (cancelled || k >= order.length) return;
      const i = order[k++]!;
      const canvas = canvases.current[i];
      const spec = cards[i];
      if (canvas && spec) {
        try { paintCard(canvas, spec, assets); } catch { /* a card that fails to paint stays as its placeholder */ }
        setPainted((s) => new Set(s).add(i));
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- repaint when the cards or assets change, not on every swipe
  }, [assets, cards]);

  // Have the PNG ready before Share is tapped: Safari only opens the share sheet straight from a tap.
  const fileFor = useCallback(async (i: number): Promise<File | null> => {
    const spec = cards[i], canvas = canvases.current[i];
    if (!spec || !canvas) return null;
    if (files[spec.kind]) return files[spec.kind]!;
    const file = await toPng(canvas, `trip-studio-${model.slug}-${spec.kind}.png`);
    if (file) setFiles((f) => ({ ...f, [spec.kind]: file }));
    return file;
  }, [cards, files, model.slug]);

  useEffect(() => {
    if (!painted.has(active)) return;
    const t = setTimeout(() => { void fileFor(active); }, 120);
    return () => clearTimeout(t);
  }, [active, painted, fileFor]);

  const slideStep = (): number => {
    const el = track.current?.children[0] as HTMLElement | undefined;
    return el ? el.offsetWidth + 16 : 1;
  };
  const go = (i: number) => {
    const n = Math.max(0, Math.min(cards.length - 1, i));
    track.current?.scrollTo({ left: n * slideStep(), behavior: scrollBehavior() });
    setActive(n);
  };
  const onScroll = () => {
    const el = track.current;
    if (!el) return;
    const i = Math.round(el.scrollLeft / slideStep());
    if (i !== active) setActive(Math.max(0, Math.min(cards.length - 1, i)));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight") { e.preventDefault(); go(active + 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); go(active - 1); }
    else if (e.key === "Home") { e.preventDefault(); go(0); }
    else if (e.key === "End") { e.preventDefault(); go(cards.length - 1); }
  };

  const run = async (what: "share" | "download") => {
    const ready = files[current.kind];
    if (ready) { if (what === "share") await share(ready); else download(ready); return; }
    setBusy(true);
    const file = await fileFor(active);
    setBusy(false);
    if (!file) { toast.error("Couldn't make the image. Try again."); return; }
    if (what === "share") await share(file); else download(file);
  };

  const ready = painted.has(active);
  return (
    <div>
      <div className="relative -mx-5">
        <div
          ref={track}
          role="region" aria-roledescription="carousel" aria-label="Story cards. Use the arrow keys to move between cards." tabIndex={0}
          onScroll={onScroll} onKeyDown={onKey}
          className="no-scrollbar flex snap-x snap-mandatory gap-4 overflow-x-auto overscroll-x-contain py-4 outline-none [scroll-padding-inline:calc(50%-var(--slide-h)*0.28125)] px-[calc(50%-var(--slide-h)*0.28125)] focus-visible:rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-accent"
          data-testid="share-kit-track"
        >
          {cards.map((c, i) => (
            <div
              key={c.kind} role="group" aria-roledescription="slide" aria-label={`${c.label}, ${i + 1} of ${cards.length}`}
              className="relative shrink-0 snap-center"
              style={{ width: "calc(var(--slide-h) * 0.5625)", height: "var(--slide-h)" }}
            >
              <canvas
                ref={(el) => { canvases.current[i] = el; }}
                width={1080} height={1920} role="img" aria-label={c.alt} data-card={c.kind}
                onClick={() => { if (i !== active) go(i); }}
                className={cn(
                  "size-full rounded-[18px] bg-sunken shadow-pop transition-[transform,opacity] duration-300 ease-out",
                  i === active ? "scale-100 opacity-100" : "scale-[0.92] cursor-pointer opacity-60",
                )}
              />
              {!painted.has(i) ? (
                <div aria-hidden className="absolute inset-0 overflow-hidden rounded-[18px] bg-sunken">
                  <div className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-surface/70 to-transparent [animation:sheen_1.4s_ease-in-out_infinite]" />
                </div>
              ) : null}
            </div>
          ))}
        </div>
        <button type="button" onClick={() => go(active - 1)} disabled={active === 0} aria-label="Previous card"
          className="tap absolute left-2 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full border border-line bg-surface/90 text-ink shadow-card backdrop-blur-sm transition-opacity disabled:pointer-events-none disabled:opacity-0">
          <ChevronLeft size={18} aria-hidden />
        </button>
        <button type="button" onClick={() => go(active + 1)} disabled={active === cards.length - 1} aria-label="Next card"
          className="tap absolute right-2 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full border border-line bg-surface/90 text-ink shadow-card backdrop-blur-sm transition-opacity disabled:pointer-events-none disabled:opacity-0">
          <ChevronRight size={18} aria-hidden />
        </button>
      </div>

      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="text-[13.5px] text-ink-2" aria-live="polite"><b className="font-semibold text-ink">{current.label}</b> <span className="tnum text-ink-3">{active + 1} of {cards.length}</span></p>
        <div className="flex items-center gap-0.5" role="group" aria-label="Choose a card">
          {cards.map((c, i) => (
            <button key={c.kind} type="button" onClick={() => go(i)} aria-label={`${c.label} card`} aria-current={i === active ? "true" : undefined}
              className="tap grid h-6 w-6 place-items-center">
              <span className={cn("block h-1.5 rounded-full transition-[width,background-color] duration-200", i === active ? "w-4 bg-ink" : "w-1.5 bg-line-strong")} />
            </button>
          ))}
        </div>
      </div>

      <div className={cn("grid gap-2", shareable ? "grid-cols-3" : "grid-cols-2")}>
        {shareable ? (
          <Button variant="primary" size="lg" className="px-3 text-[14px]" icon={busy ? <Loader2 size={16} className="animate-spin" /> : <Share size={16} />} onClick={() => void run("share")} disabled={!ready} data-testid="share-kit-share">
            Share
          </Button>
        ) : null}
        <Button variant={shareable ? "outline" : "primary"} size="lg" className="px-3 text-[14px]" icon={<Download size={16} />} onClick={() => void run("download")} disabled={!ready} data-testid="share-kit-download">
          Download
        </Button>
        <Button variant="outline" size="lg" className="px-3 text-[14px]" icon={<Link2 size={16} />} onClick={() => void copyLink()} data-testid="share-kit-copy">
          Copy link
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ reel */

type ReelState = { kind: "idle" } | { kind: "recording"; progress: number } | { kind: "ready"; file: File } | { kind: "failed"; message: string };

function ReelPanel({ model, assets, postId }: { model: ShareModel; assets: Assets | null; postId: string }) {
  const reduced = useReducedMotion() ?? false;
  const preview = useRef<HTMLCanvasElement>(null);
  const hidden = useRef<HTMLCanvasElement>(null);
  const [scene, setScene] = useState<ReelScene | null>(null);
  const [playing, setPlaying] = useState(!reduced);
  const [state, setState] = useState<ReelState>({ kind: "idle" });
  const [format, setFormat] = useState<ReelFormat | null | undefined>(undefined);
  const recording = useRef<Recording | null>(null);
  const { shareable, share, copyLink, download } = useTrackedShare(model, postId, "reel");

  useEffect(() => setFormat(reelFormat()), []);
  useEffect(() => { if (assets) setScene(buildReel(model, assets)); }, [assets, model]);
  useEffect(() => { if (reduced) setPlaying(false); }, [reduced]);
  useEffect(() => () => recording.current?.cancel(), []);

  // The preview: a loop, or a still of the whole route when motion is reduced or paused.
  useEffect(() => {
    const canvas = preview.current;
    if (!scene || !canvas || state.kind === "recording") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (!playing) { drawReel(ctx, scene, REEL_STILL); return; }
    let raf = 0;
    const t0 = performance.now();
    const loop = (now: number) => {
      const t = ((now - t0) / 1000) % (REEL_SECONDS + 1.2);
      drawReel(ctx, scene, Math.min(t, REEL_SECONDS));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [scene, playing, state.kind]);

  const make = () => {
    if (!scene || !format) return;
    // Record on the visible preview so it plays as it records; with reduced motion, on a hidden canvas instead.
    const target = reduced ? hidden.current : preview.current;
    const ctx = target?.getContext("2d");
    if (!target || !ctx) return;
    let last = 0;
    setState({ kind: "recording", progress: 0 });
    try {
      const rec = recordCanvas(target, {
        format, seconds: REEL_SECONDS, fps: 30,
        render: (t) => drawReel(ctx, scene, t),
        onProgress: (p) => { if (p - last >= 0.02 || p >= 1) { last = p; setState({ kind: "recording", progress: p }); } },
      });
      recording.current = rec;
      rec.done.then(
        (blob) => { recording.current = null; setState({ kind: "ready", file: new File([blob], `trip-studio-${model.slug}-route.${format.ext}`, { type: blob.type || format.type.split(";")[0]! }) }); },
        (e: unknown) => {
          recording.current = null;
          if ((e as { name?: string }).name === "AbortError") setState({ kind: "idle" });
          else setState({ kind: "failed", message: "The video didn't record. Try again, or share a card instead." });
        },
      );
    } catch {
      setState({ kind: "failed", message: "This browser can't record this video. Share a card instead." });
    }
  };
  const cancel = () => recording.current?.cancel();

  const pct = state.kind === "recording" ? Math.round(state.progress * 100) : 0;
  const note = format === null
    ? "This browser can't record video. Try Safari or Chrome."
    : `${REEL_SECONDS}-second video · 1080 × 1920${format ? ` · ${format.label}` : ""}${format?.ext === "webm" ? ". Instagram prefers MP4; Safari makes one." : ""}`;

  return (
    <div>
      <div className="flex justify-center py-4">
        <div className="relative" style={{ width: "calc(var(--slide-h) * 0.5625)", height: "var(--slide-h)" }}>
          <canvas
            ref={preview} width={1080} height={1920} role="img" data-testid="share-kit-reel"
            aria-label={`Route reel, ${REEL_SECONDS} seconds: the line draws from ${model.route.away ? model.route.away.code : "the first stop"} through ${model.route.stops.filter((s) => s.kind === "base").map((s) => s.name).join(", ")}, a day counter runs to day ${model.dayCount}, and it ends on ${model.title} with Copy this trip at ${model.shortUrl}.`}
            className="size-full rounded-[18px] bg-sunken shadow-pop"
          />
          {!scene ? (
            <div aria-hidden className="absolute inset-0 overflow-hidden rounded-[18px] bg-sunken">
              <div className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-surface/70 to-transparent [animation:sheen_1.4s_ease-in-out_infinite]" />
            </div>
          ) : null}
          {scene && !reduced && state.kind !== "recording" ? (
            <button type="button" onClick={() => setPlaying((p) => !p)} aria-label={playing ? "Pause preview" : "Play preview"} aria-pressed={!playing}
              className="tap absolute bottom-3 right-3 grid size-10 place-items-center rounded-full bg-ink/80 text-paper shadow-card backdrop-blur-sm hover:bg-ink">
              {playing ? <Pause size={16} aria-hidden /> : <Play size={16} className="translate-x-px" aria-hidden />}
            </button>
          ) : null}
          {state.kind === "recording" && reduced ? (
            <div className="absolute inset-x-3 bottom-3 rounded-full bg-ink/85 px-3 py-1.5 text-center text-[12.5px] font-medium text-paper">Recording off screen</div>
          ) : null}
        </div>
        <canvas ref={hidden} width={1080} height={1920} aria-hidden className="pointer-events-none fixed left-0 top-0 size-px opacity-0" />
      </div>

      {state.kind === "recording" ? (
        <div className="mb-3">
          <div className="mb-1.5 flex items-center justify-between text-[13.5px]">
            <span className="font-semibold">Recording</span>
            <span className="tnum text-ink-3" aria-hidden>{pct}%</span>
          </div>
          <div role="progressbar" aria-label="Recording the reel" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1.5 overflow-hidden rounded-full bg-sunken">
            <div className="h-full rounded-full bg-accent transition-[width] duration-150 ease-linear" style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : (
        <p className={cn("mb-3 text-[13px]", state.kind === "failed" ? "text-bad" : "text-ink-3")} aria-live="polite">
          {state.kind === "failed" ? state.message : state.kind === "ready" ? `Ready · ${(state.file.size / 1_048_576).toFixed(1)} MB ${format?.label ?? ""}` : note}
        </p>
      )}

      {state.kind === "recording" ? (
        <Button variant="outline" size="lg" className="w-full" icon={<X size={16} />} onClick={cancel} data-testid="share-kit-cancel">Cancel</Button>
      ) : state.kind === "ready" ? (
        <div className={cn("grid gap-2", shareable ? "grid-cols-3" : "grid-cols-2")}>
          {shareable ? <Button variant="primary" size="lg" className="px-3 text-[14px]" icon={<Share size={16} />} onClick={() => void share(state.file)}>Share</Button> : null}
          <Button variant={shareable ? "outline" : "primary"} size="lg" className="px-3 text-[14px]" icon={<Download size={16} />} onClick={() => download(state.file)} data-testid="share-kit-reel-download">Download</Button>
          <Button variant="outline" size="lg" className="px-3 text-[14px]" icon={<Link2 size={16} />} onClick={() => void copyLink()}>Copy link</Button>
        </div>
      ) : (
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <Button variant="primary" size="lg" icon={<Clapperboard size={16} />} onClick={make} disabled={!scene || !format} data-testid="share-kit-make">
            Make video
          </Button>
          <Button variant="outline" size="lg" className="px-4 text-[14px]" icon={<Link2 size={16} />} onClick={() => void copyLink()}>Copy link</Button>
        </div>
      )}
    </div>
  );
}
