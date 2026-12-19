"use client";

import type { Action, TripView } from "@trip/protocol";
import { Archive, ChevronDown, CloudOff, Map as MapIcon, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { activeCardId as findActive, isAnswered, isPassive, unplacedBookingNotices } from "@/lib/cards";
import { cn } from "@/lib/cn";
import { isLockedStatus, scrollBehavior } from "@/lib/format";
import type { ActionMeta } from "@/lib/optimistic";
import { pinsOf } from "@/lib/map";
import { mapJourney } from "@/lib/travel";
import { useHydrated } from "@/lib/useHydrated";
import { useIsDesk } from "@/lib/useIsDesk";
import { useKeyboardInset } from "@/lib/useKeyboardInset";
import { useTripView, type TripViewSource } from "@/lib/useTripView";
import { BookingPanel } from "../dossier/BookingPanel";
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

const STRIP_KEY = "trip:map-strip";

/**
 * Phones, once the plan is locked: the map comes back as a strip under the trip bar. Before the lock a phone shows
 * the conversation only; after it the plan is something to look at, and the strip folds away with one tap (the
 * choice is remembered). The live map is asked for only while the strip is open.
 */
function PhoneMapStrip({ view, highlight, onHighlight, mapMode, journey }: { view: TripView; highlight: Highlight; onHighlight: (h: Highlight) => void; mapMode: "auto" | "static"; journey: ReturnType<typeof mapJourney> }) {
  const [open, setOpen] = useState(true);
  useEffect(() => { try { if (localStorage.getItem(STRIP_KEY) === "closed") setOpen(false); } catch { /* optional */ } }, []);
  const toggle = () => setOpen((v) => { try { localStorage.setItem(STRIP_KEY, v ? "closed" : "open"); } catch { /* optional */ } return !v; });
  const title = mapTitle(view);
  return (
    <section className="border-b border-line bg-paper desk:hidden" aria-label="Map of the plan" data-testid="map-strip" data-open={open}>
      <button type="button" onClick={toggle} aria-expanded={open} aria-controls="map-strip-body" className="flex h-11 w-full items-center gap-2 px-3 text-left text-[12.5px] font-semibold text-ink-2" data-testid="map-toggle">
        <MapIcon size={14} className="shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{open ? "Map" : "Show the map"}{title ? <span className="font-normal text-ink-3"> · {title}</span> : null}</span>
        <ChevronDown size={15} className={cn("shrink-0 text-ink-3 transition-transform duration-200", open && "rotate-180")} aria-hidden />
      </button>
      {open ? (
        <div id="map-strip-body" className="px-3 pb-3">
          <MapPanel features={view.map} highlight={highlight} onHighlight={onHighlight} mode={mapMode} compact journey={journey} place={view.trip.brief.destination?.query ?? null} className="h-[150px] rounded-[16px] border border-line" />
        </div>
      ) : null}
    </section>
  );
}

/** How long a traveler looks at the current step without touching anything before the Concierge offers a hand. */
const HESITATE_MS = 25_000;
/** The steps the engine has something helpful to say about. */
const HESITATE_ON: ReadonlySet<string> = new Set(["ask", "options", "day_plan", "dining", "checklist", "review"]);
const INTAKE_NOTE = "Reading your idea";
const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;
/** Actions that are settled the moment they are sent: nobody is "working on it". */
const QUIET_ACTIONS: ReadonlySet<string> = new Set(["checklist_set", "focus", "booking_mark", "booking_remove", "archive"]);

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

/** `banner`: an optional slim strip under the trip bar ("Copied from ..."). `toolbar`: an extra control in the bar ("Plan together"). */
export function Studio({ source, mapMode = "auto", banner, toolbar }: { source: TripViewSource; mapMode?: "auto" | "static"; banner?: (view: TripView) => ReactNode; toolbar?: (view: TripView) => ReactNode }) {
  const toast = useToast();
  const router = useRouter();
  const { view, status, pending, realtime, research, dispatch, signal, refetch } = useTripView(source, toast.error);
  const fixture = Boolean(source.fixture);
  const hydrated = useHydrated();

  const [highlight, setHighlight] = useState<Highlight>({});
  const root = useRef<HTMLDivElement>(null);
  useKeyboardInset(root, view != null);
  const [boardOpen, setBoardOpen] = useState(false);
  const desk = useIsDesk();
  const [bookingsOpen, setBookingsOpen] = useState(false);
  const [busy, setBusy] = useState<Record<string, { note: string; sig: string; at: number }>>({});
  const initialIds = useRef<Set<string> | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);

  // The prompt typed on the home page is shown at once, before the first view arrives. Read before the first paint:
  // arriving from the home page, the traveler's sentence must not blink out between that page's shell and this one.
  useBeforePaint(() => {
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
    if (mapGo || !hasCards || desk !== true) return;
    let idle = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const go = () => setMapGo(true);
    const raf = requestAnimationFrame(() => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(go, { timeout: 2000 });
      else timer = setTimeout(go, 300);
    });
    return () => { cancelAnimationFrame(raf); if (idle && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle); if (timer) clearTimeout(timer); };
  }, [mapGo, hasCards, desk]);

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
  const [actSeq, setActSeq] = useState(0);
  const act = useCallback((action: Action, meta?: ActionMeta) => {
    const v = viewRef.current;
    let target: string | null = null;
    if ("cardId" in action && action.type !== "checklist_set") target = action.cardId;
    else if ((action.type === "choose" || action.type === "delegate") && v) target = [...v.feed].reverse().find((c) => c.payload.type === "options" && c.payload.slotId === action.slotId)?.id ?? null;
    else if (action.type === "undo") setLastActed(null);
    if (target) setLastActed(target);
    if (action.type !== "focus") setActed(true);
    if (action.type !== "focus" && action.type !== "checklist_set") setActSeq((n) => n + 1);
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
    if (!view || isLockedStatus(view.trip.status) || view.trip.status === "archived") return null;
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

  const openBookings = useCallback(() => setBookingsOpen(true), []);
  // How the way in is drawn on the map: an arc for a flight, a line along the ground to a station otherwise.
  const way = view ? mapJourney(view) : null;
  const wayMode = way?.mode ?? null;
  const wayTo = way?.arrives ?? null;
  const journey = useMemo(() => (wayMode && wayTo != null ? { mode: wayMode, arrives: wayTo } : null), [wayMode, wayTo]);
  const api = useMemo<StudioApi | null>(() => (view ? {
    view, fixture, pending, act, activeCardId: active, lastAnsweredId: lastAnswered, setHighlight, isLive,
    busyNote: (id) => busy[id]?.note ?? null, markBusy, scrollToSlot, openBookings,
  } : null), [view, fixture, pending, act, active, lastAnswered, isLive, busy, markBusy, scrollToSlot, openBookings]);

  // Hesitation: the current step has been on screen, untouched, for a while. One quiet signal per card and page
  // load; the engine answers with a single Concierge line. Fixture pages send it only when ?hesitate=<ms> asks.
  const [hesitateMs, setHesitateMs] = useState<number | null>(fixture ? null : HESITATE_MS);
  useEffect(() => {
    if (!fixture) { setHesitateMs(HESITATE_MS); return; }
    const raw = window.location.pathname.startsWith("/dev/") ? new URLSearchParams(window.location.search).get("hesitate") : null;
    const ms = raw != null && raw !== "" ? Number(raw) : NaN;
    setHesitateMs(Number.isFinite(ms) && ms >= 50 ? ms : null);
  }, [fixture]);
  const hesitated = useRef<Set<string>>(new Set());
  const activeType = active ? (view?.feed.find((c) => c.id === active)?.payload.type ?? null) : null;
  const mayHesitate = hesitateMs != null && active != null && activeType != null && HESITATE_ON.has(activeType) && pending.length === 0 && view?.trip.status !== "archived";
  useEffect(() => {
    if (!mayHesitate || !active || hesitateMs == null || hesitated.current.has(active)) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fire = () => {
      if (document.visibilityState !== "visible" || hesitated.current.has(active)) return;
      hesitated.current.add(active);
      void signal({ type: "hesitate", cardId: active });
    };
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = document.visibilityState === "visible" && !hesitated.current.has(active) ? setTimeout(fire, hesitateMs) : null;
    };
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;
    for (const e of events) window.addEventListener(e, arm, { capture: true, passive: true });
    document.addEventListener("visibilitychange", arm);
    arm();
    return () => {
      for (const e of events) window.removeEventListener(e, arm, { capture: true });
      document.removeEventListener("visibilitychange", arm);
      if (timer) clearTimeout(timer);
    };
  }, [mayHesitate, active, hesitateMs, signal]);

  // A locked trip gets one look from the Trip Monitor when it is opened. The route does nothing unless a check is due.
  const tripId = source.tripId;
  const monitored = useRef(false);
  const lockedNow = view != null && isLockedStatus(view.trip.status) && !view.trip.amending;
  useEffect(() => {
    if (fixture || !lockedNow || monitored.current) return;
    monitored.current = true;
    void fetch(`/api/trips/${encodeURIComponent(tripId)}/monitor`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ force: false }) })
      .then((r) => (r.ok ? r.json() : null)).then((b: { ran?: boolean } | null) => { if (b?.ran) void refetch(); }).catch(() => {});
  }, [fixture, lockedNow, tripId, refetch]);

  // Until the intake has said what it is doing, the thinking row keeps the words it had before the first view arrived.
  const crew = view?.crew;
  const laneCrew = useMemo(() => (crew ?? []).map((c) => (c.id === "intake" && c.state === "working" && !c.note ? { ...c, note: INTAKE_NOTE } : c)), [crew]);
  const feed = view?.feed;
  const bookingNotices = useMemo(() => unplacedBookingNotices(feed ?? []), [feed]);

  if (status === "missing") return <Problem title="No trip here" detail="This trip does not exist, or it belongs to someone else." action={<Link href="/" className="tap inline-flex h-10 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Start a new trip</Link>} />;
  if (!view || !api) {
    if (status === "error") return <Problem title="We lost the thread" detail="The trip could not be loaded. Your decisions are saved; try again in a moment." action={<Button variant="solid" icon={<RefreshCw size={15} />} onClick={() => void refetch()}>Try again</Button>} />;
    return <StudioShell prompt={prompt} note={INTAKE_NOTE} />;
  }

  const anyWorking = view.crew.some((c) => c.state === "working");
  const archived = view.trip.status === "archived";
  const ready = isLockedStatus(view.trip.status) && !view.trip.amending;
  // Show the typing row whenever the traveler has nothing to act on and the plan is not finished.
  const waitingOnEngine = !fixture && pending.some((p) => !QUIET_ACTIONS.has(p.action.type));
  const thinking = !archived && (waitingOnEngine || (active == null && !ready));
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
        className="grid h-[var(--app-h,100dvh)] grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] overflow-clip desk:grid-cols-[minmax(0,1fr)_minmax(380px,43%)]"
        data-testid="studio" data-hydrated={hydrated} data-trip-status={view.trip.status} data-amending={view.trip.amending || undefined} data-version={view.trip.version} data-realtime={realtime} data-pending={pending.length}
      >
        {/* First tab stop: past the bar, the map and the board, straight to what needs an answer. */}
        <a
          href="#lane" onClick={skipToCurrent} data-testid="skip-link"
          className="fixed left-3 top-3 z-[90] -translate-y-20 inline-flex min-h-11 items-center rounded-full bg-ink px-4 text-[13.5px] font-semibold text-paper shadow-pop transition-transform duration-100 focus:translate-y-0"
        >
          {active ? "Skip to the current step" : "Skip to the message box"}
        </a>
        <div className="desk:col-span-2">
          <TripBar view={view} onOpenBoard={() => setBoardOpen(true)} extra={toolbar ? toolbar(view) : undefined} />
          {banner ? banner(view) : null}
          {desk === false && isLockedStatus(view.trip.status) ? <PhoneMapStrip view={view} highlight={highlight} onHighlight={setHighlight} mapMode={mapMode} journey={journey} /> : null}
        </div>

        {/*
          Phones (780 px and narrower) get the trip bar, the conversation and the composer while the plan is being
          made: the side map is a desktop companion and is not rendered on a phone at all, so the map script is never
          requested there before the lock. Once the plan is locked a phone gets its own strip (PhoneMapStrip, above).
        */}
        {desk !== false ? (
        <aside className="relative hidden min-h-0 flex-col gap-3 border-l border-line p-3 desk:col-start-2 desk:row-span-2 desk:row-start-2 desk:flex" aria-label="Map and trip board">
          <MapPanel features={view.map} highlight={highlight} onHighlight={setHighlight} mode={mapMode} defer={!mapGo || desk !== true} journey={journey} title={mapTitle(view)} place={view.trip.brief.destination?.query ?? null} className="min-h-0 flex-1 desk:rounded-[20px] desk:border desk:border-line">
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
        ) : null}

        <Lane actSeq={actSeq} feed={view.feed} crew={laneCrew} thinking={thinking} thinkingText={thinkingText} isLive={isLive} className="desk:col-start-1 desk:row-start-2" />

        {archived ? (
          <div className="border-t border-line bg-paper/95 px-3 pb-[calc(env(safe-area-inset-bottom)+12px)] pt-3 desk:col-start-1 desk:row-start-3 desk:px-6 desk:pb-4" data-testid="archived-banner">
            <div role="status" className="mx-auto flex w-full max-w-[720px] flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] leading-snug text-ink-2">
              <Archive size={16} className="shrink-0 text-ink-3" aria-hidden />
              <p className="min-w-0 flex-1"><b className="font-semibold text-ink">This trip is archived.</b> It is read-only until you restore it.</p>
              <Button variant="solid" className="max-desk:h-11" onClick={() => void act({ type: "archive", archived: false })} data-testid="restore">Restore</Button>
            </div>
          </div>
        ) : (
        <Composer
          className="desk:col-start-1 desk:row-start-3"
          onSay={(text) => void act({ type: "say", text })}
          onExpress={() => void act({ type: "express" })}
          onUndo={() => void act({ type: "undo" })}
          canExpress={!ready} canUndo={!ready && (answeredCount > 0 || view.progress.decided > 0)} ready={ready}
          above={<>{research !== "ok" ? <ResearchNotice level={research} /> : null}{!ready ? <FirstRunHint acted={acted} /> : null}</>}
        />
        )}
      </div>

      <Sheet open={boardOpen} onClose={() => setBoardOpen(false)} title="Trip board">
        <Board view={view} onFocus={onBoardFocus} layout="list" />
        <TasteBars view={view} />
      </Sheet>
      <Sheet open={bookingsOpen} onClose={() => setBookingsOpen(false)} title="Your bookings">
        <div className="mx-auto max-w-[820px] pb-2">
          <BookingPanel
            bookables={view.bookables ?? []} bookings={view.bookings ?? []} progress={view.bookingProgress} pending={view.bookingPending === true} notices={bookingNotices}
            demo={view.mock} readOnly={archived} act={act} uploadUrl={fixture ? "/api/dev/bookings" : `/api/trips/${encodeURIComponent(tripId)}/bookings`}
          />
        </div>
      </Sheet>
      </MoneyProvider>
    </StudioProvider>
  );
}
