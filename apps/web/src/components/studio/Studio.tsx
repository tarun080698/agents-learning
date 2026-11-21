"use client";

import type { Action, TripView } from "@trip/protocol";
import { ChevronDown, ChevronUp, CloudOff, MapPinned, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { activeCardId as findActive, isAnswered, isPassive } from "@/lib/cards";
import { cn } from "@/lib/cn";
import { scrollBehavior } from "@/lib/format";
import type { ActionMeta } from "@/lib/optimistic";
import { pinsOf } from "@/lib/map";
import { useHydrated } from "@/lib/useHydrated";
import { useKeyboardInset } from "@/lib/useKeyboardInset";
import { useTripView, type TripViewSource } from "@/lib/useTripView";
import { Button } from "../ui/Button";
import { Logo } from "../ui/Logo";
import { Sheet } from "../ui/Sheet";
import { MoneyProvider } from "../ui/Money";
import { useToast } from "../ui/Toast";
import { Board, TasteBars } from "./Board";
import { Composer } from "./Composer";
import { StudioProvider, type Highlight, type StudioApi } from "./context";
import { Lane, TypingRow } from "./Lane";
import { MapPanel } from "./MapPanel";
import { FirstRunHint, ResearchNotice } from "./Notices";
import { TripBar } from "./TripBar";

function mapTitle(view: TripView): string | null {
  const bases = pinsOf(view.map).filter((p) => p.role === "base").map((p) => p.label);
  if (bases.length > 0) return bases.slice(0, 3).join(" · ");
  return view.trip.brief.destination?.query ?? null;
}

export function StudioShell({ prompt, note }: { prompt: string | null; note: string }) {
  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)]" data-testid="studio-shell">
      <header className="flex h-[58px] items-center gap-3 border-b border-line px-3 desk:h-[66px] desk:px-5">
        <Logo compact />
        <div className="h-5 w-40 rounded-full bg-sunken" aria-hidden />
      </header>
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4 px-3 pt-6 desk:px-6">
        {prompt ? <div className="flex justify-end pl-10"><p className="max-w-[85%] rounded-[20px] rounded-br-md bg-ink px-4 py-2.5 text-[15px] leading-snug text-paper">{prompt}</p></div> : null}
        <TypingRow crew={[{ id: "intake", state: "working", note }]} fallback={note} />
      </div>
    </div>
  );
}

function Problem({ title, detail, action }: { title: string; detail: string; action: React.ReactNode }) {
  return (
    <div className="grid h-dvh place-items-center px-6 text-center">
      <div className="max-w-sm">
        <span className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-sunken text-ink-2"><CloudOff size={22} aria-hidden /></span>
        <h1 className="display text-[34px]">{title}</h1>
        <p className="mt-2 text-ink-2">{detail}</p>
        <div className="mt-5 flex justify-center gap-2">{action}</div>
      </div>
    </div>
  );
}

export function Studio({ source, mapMode = "auto" }: { source: TripViewSource; mapMode?: "auto" | "static" }) {
  const toast = useToast();
  const router = useRouter();
  const { view, status, pending, realtime, research, dispatch, refetch } = useTripView(source, toast.error);
  const fixture = Boolean(source.fixture);
  const hydrated = useHydrated();

  const [highlight, setHighlight] = useState<Highlight>({});
  const root = useRef<HTMLDivElement>(null);
  useKeyboardInset(root, view != null);
  const [boardOpen, setBoardOpen] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [busy, setBusy] = useState<Record<string, { note: string; sig: string; at: number }>>({});
  const initialIds = useRef<Set<string> | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);

  // The prompt typed on the home page is shown at once, before the first view arrives.
  useEffect(() => {
    try { setPrompt(sessionStorage.getItem(`trip:${source.tripId}:prompt`)); } catch { /* storage may be unavailable */ }
  }, [source.tripId]);

  useEffect(() => {
    if (status === "unauthorized") router.replace(`/login?next=${encodeURIComponent(`/trips/${source.tripId}`)}`);
  }, [status, router, source.tripId]);

  if (view && initialIds.current == null) initialIds.current = new Set(view.feed.map((c) => c.id));
  const isLive = useCallback((id: string) => initialIds.current != null && !initialIds.current.has(id), []);

  // A "reworking…" veil lifts as soon as the engine has changed the card (or after a while, whatever happens).
  const cardSig = useCallback((v: TripView, cardId: string): string | null => {
    const c = v.feed.find((x) => x.id === cardId);
    if (!c) return null;
    const slot = c.slotId ? v.slots.find((s) => s.slotId === c.slotId) : null;
    return `${JSON.stringify(c.payload)}|${slot?.status ?? ""}`;
  }, []);
  useEffect(() => {
    const ids = Object.keys(busy);
    if (ids.length === 0) return;
    const limit = fixture ? 1600 : 25_000;
    const expired = (id: string): boolean => {
      const entry = busy[id];
      if (!entry || Date.now() - entry.at > limit) return true;
      return !fixture && view != null && cardSig(view, id) !== entry.sig;
    };
    if (ids.some(expired)) {
      setBusy((b) => Object.fromEntries(Object.entries(b).filter(([id]) => !expired(id))));
      return;
    }
    const soonest = Math.min(...ids.map((id) => (busy[id]?.at ?? 0) + limit)) - Date.now();
    const t = setTimeout(() => setBusy((b) => ({ ...b })), Math.max(50, soonest + 20));
    return () => clearTimeout(t);
  }, [busy, view, fixture, cardSig]);

  // The live map is the heaviest thing on the page and nobody needs it before the conversation: its script
  // is requested once the first card has painted and the main thread has a quiet moment.
  const [mapGo, setMapGo] = useState(false);
  const hasCards = view != null && view.feed.length > 0;
  useEffect(() => {
    if (mapGo || !hasCards) return;
    let idle = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const go = () => setMapGo(true);
    const raf = requestAnimationFrame(() => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(go, { timeout: 2000 });
      else timer = setTimeout(go, 300);
    });
    return () => { cancelAnimationFrame(raf); if (idle && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle); if (timer) clearTimeout(timer); };
  }, [mapGo, hasCards]);

  const viewRef = useRef(view);
  viewRef.current = view;

  // A card that folds away under the pointer never sends "mouse leave": drop its highlight when the set of
  // answered cards changes, so the map is not left dimmed around a pin nobody is pointing at.
  const answeredKey = view ? view.feed.filter((c) => !isPassive(c.payload) && isAnswered(c)).map((c) => c.id).join("|") : "";
  useEffect(() => { setHighlight({}); }, [answeredKey]);
  const markBusy = useCallback((cardId: string, note: string) => {
    const v = viewRef.current;
    setBusy((b) => ({ ...b, [cardId]: { note, sig: (v && cardSig(v, cardId)) ?? "", at: Date.now() } }));
  }, [cardSig]);

  // Which card the traveler answered last, so exactly that one offers a plain "Undo".
  const [lastActed, setLastActed] = useState<string | null>(null);
  const [acted, setActed] = useState(false);
  const act = useCallback((action: Action, meta?: ActionMeta) => {
    const v = viewRef.current;
    let target: string | null = null;
    if ("cardId" in action && action.type !== "checklist_set") target = action.cardId;
    else if ((action.type === "choose" || action.type === "delegate") && v) target = [...v.feed].reverse().find((c) => c.payload.type === "options" && c.payload.slotId === action.slotId)?.id ?? null;
    else if (action.type === "undo") setLastActed(null);
    if (target) setLastActed(target);
    if (action.type !== "focus") setActed(true);
    return dispatch(action, meta);
  }, [dispatch]);

  const scrollToSlot = useCallback((slotId: string) => {
    const nodes = document.querySelectorAll<HTMLElement>(`[data-testid="lane"] [data-slot="${CSS.escape(slotId)}"]`);
    const el = nodes[nodes.length - 1];
    if (!el) return;
    // Scroll the lane itself. scrollIntoView would also scroll every ancestor it can, including the fixed-height
    // Studio grid, which pushed the trip bar off the top whenever the card was near the end of the lane.
    const lane = el.closest<HTMLElement>('[data-testid="lane"]');
    if (lane) {
      const top = el.getBoundingClientRect().top - lane.getBoundingClientRect().top + lane.scrollTop - Math.max(16, (lane.clientHeight - el.offsetHeight) / 2);
      lane.scrollTo({ top: Math.max(0, top), behavior: scrollBehavior() });
    }
    // A brief ring says "this one". It is a highlight, not movement, so it stays under reduced motion, only shorter.
    el.animate([{ boxShadow: "0 0 0 3px var(--accent)" }, { boxShadow: "0 0 0 3px transparent" }], { duration: scrollBehavior() === "smooth" ? 1100 : 600, easing: "ease-out" });
  }, []);

  const active = useMemo(() => (view ? findActive(view.feed) : null), [view]);
  const lastAnswered = useMemo(() => {
    if (!view || view.trip.status === "ready") return null;
    const acted = lastActed ? view.feed.find((c) => c.id === lastActed) : null;
    if (acted && !isPassive(acted.payload) && isAnswered(acted)) return acted.id;
    for (let i = view.feed.length - 1; i >= 0; i--) {
      const c = view.feed[i];
      if (c && !isPassive(c.payload) && isAnswered(c)) return c.id;
    }
    return null;
  }, [view, lastActed]);

  // Keyboard travelers: when the step they just answered folds away, focus would fall back to the top of the
  // page and the next Tab would start from the logo. Hand it to the new current step instead. Pointer and touch
  // use is left alone.
  const keyboard = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (!e.metaKey && !e.ctrlKey && !e.altKey) keyboard.current = true; };
    const onPointer = () => { keyboard.current = false; };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("pointerdown", onPointer, true); };
  }, []);
  const firstActive = useRef(true);
  useEffect(() => {
    if (firstActive.current) { firstActive.current = active == null; return; } // never steal focus on load
    if (!active || !keyboard.current) return;
    const el = document.activeElement as HTMLElement | null;
    const typing = el != null && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
    const inLane = el != null && el.closest('[data-testid="lane"]') != null;
    if (typing || (el != null && el !== document.body && !inLane)) return;
    document.getElementById(`card-${active}`)?.focus({ preventScroll: true });
  }, [active]);

  const api = useMemo<StudioApi | null>(() => (view ? {
    view, fixture, pending, act, activeCardId: active, lastAnsweredId: lastAnswered, setHighlight, isLive,
    busyNote: (id) => busy[id]?.note ?? null, markBusy, scrollToSlot,
  } : null), [view, fixture, pending, act, active, lastAnswered, isLive, busy, markBusy, scrollToSlot]);

  if (status === "missing") return <Problem title="No trip here" detail="This trip does not exist, or it belongs to someone else." action={<Link href="/" className="tap inline-flex h-10 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Start a new trip</Link>} />;
  if (!view || !api) {
    if (status === "error") return <Problem title="We lost the thread" detail="The trip could not be loaded. Your decisions are saved; try again in a moment." action={<Button variant="solid" icon={<RefreshCw size={15} />} onClick={() => void refetch()}>Try again</Button>} />;
    return <StudioShell prompt={prompt} note="Reading your idea" />;
  }

  const anyWorking = view.crew.some((c) => c.state === "working");
  const ready = view.trip.status === "ready" && !view.trip.amending;
  // Show the typing row whenever the traveler has nothing to act on and the plan is not finished.
  const waitingOnEngine = !fixture && pending.some((p) => p.action.type !== "checklist_set" && p.action.type !== "focus");
  const thinking = waitingOnEngine || (active == null && !ready);
  const thinkingText = anyWorking ? "Working on it" : pending.length > 0 ? "On it" : "Lining up the next step";
  const answeredCount = view.feed.filter((c) => !isPassive(c.payload) && isAnswered(c)).length;

  const skipToCurrent = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    const target = (active ? document.getElementById(`card-${active}`) : null) ?? document.querySelector<HTMLElement>('[data-testid="composer"] textarea');
    target?.focus();
    target?.scrollIntoView({ block: "nearest" });
  };

  const onBoardFocus = (slotId: string) => {
    setBoardOpen(false);
    scrollToSlot(slotId);
    void act({ type: "focus", slotId });
  };

  return (
    <StudioProvider value={api}>
      <MoneyProvider base={view.budget.currency} display={view.budget.display}>
      <div
        ref={root}
        className="grid h-[var(--app-h,100dvh)] grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)_auto] overflow-clip desk:grid-cols-[minmax(0,1fr)_minmax(380px,43%)] desk:grid-rows-[auto_minmax(0,1fr)_auto]"
        data-testid="studio" data-hydrated={hydrated} data-trip-status={view.trip.status} data-amending={view.trip.amending || undefined} data-version={view.trip.version} data-realtime={realtime} data-pending={pending.length}
      >
        {/* First tab stop: past the bar, the map and the board, straight to what needs an answer. */}
        <a
          href="#lane" onClick={skipToCurrent} data-testid="skip-link"
          className="fixed left-3 top-3 z-[90] -translate-y-20 inline-flex min-h-11 items-center rounded-full bg-ink px-4 text-[13.5px] font-semibold text-paper shadow-pop transition-transform duration-100 focus:translate-y-0"
        >
          {active ? "Skip to the current step" : "Skip to the message box"}
        </a>
        <div className="desk:col-span-2"><TripBar view={view} onOpenBoard={() => setBoardOpen(true)} /></div>

        <aside className={cn("relative flex min-h-0 flex-col border-b border-line desk:col-start-2 desk:row-span-2 desk:row-start-2 desk:h-auto desk:gap-3 desk:border-b-0 desk:border-l desk:p-3", mapOpen ? "h-[46dvh]" : "h-[112px]", "max-desk:[[data-keyboard]_&]:hidden")} aria-label="Map and trip board">
          <MapPanel features={view.map} highlight={highlight} onHighlight={setHighlight} mode={mapMode} defer={!mapGo} title={mapTitle(view)} place={view.trip.brief.destination?.query ?? null} compact={!mapOpen} className="min-h-0 flex-1 desk:rounded-[20px] desk:border desk:border-line">
            <button
              type="button" onClick={() => setMapOpen((v) => !v)} aria-expanded={mapOpen}
              className="tap absolute bottom-2 right-2 z-10 inline-flex h-8 items-center gap-1.5 rounded-full bg-surface/95 group-data-[map=live]/map:bottom-6 px-3 text-[12px] font-semibold text-ink shadow-[0_1px_4px_rgb(0_0_0/0.18)] backdrop-blur-sm desk:hidden" data-testid="map-toggle"
            >
              <MapPinned size={13} aria-hidden />{mapOpen ? "Smaller map" : "Expand map"}{mapOpen ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
            </button>
          </MapPanel>
          <div className="hidden shrink-0 rounded-[20px] border border-line bg-surface/70 p-3 desk:block">
            <div className="mb-2 flex items-center justify-between">
              <span className="eyebrow">Trip board</span>
              <span className="text-[11.5px] text-ink-3">{realtime === "live" ? "Live" : "Syncing every few seconds"}</span>
            </div>
            <Board view={view} onFocus={onBoardFocus} />
            <TasteBars view={view} />
          </div>
        </aside>

        <Lane feed={view.feed} crew={view.crew} thinking={thinking} thinkingText={thinkingText} isLive={isLive} className="desk:col-start-1 desk:row-start-2" />

        <Composer
          className="desk:col-start-1 desk:row-start-3"
          onSay={(text) => void act({ type: "say", text })}
          onExpress={() => void act({ type: "express" })}
          onUndo={() => void act({ type: "undo" })}
          canExpress={!ready} canUndo={!ready && (answeredCount > 0 || view.progress.decided > 0)} ready={ready}
          above={<>{research !== "ok" ? <ResearchNotice level={research} /> : null}{!ready ? <FirstRunHint acted={acted} /> : null}</>}
        />
      </div>

      <Sheet open={boardOpen} onClose={() => setBoardOpen(false)} title="Trip board">
        <Board view={view} onFocus={onBoardFocus} layout="list" />
        <TasteBars view={view} />
      </Sheet>
      </MoneyProvider>
    </StudioProvider>
  );
}
