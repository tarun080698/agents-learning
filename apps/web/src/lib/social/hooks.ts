"use client";

import type { FeedItem, FeedTab } from "@trip/protocol";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { fetchFeed, fetchUnread, toggleSave } from "./api";

/* ------------------------------------------------------------------ the feed */

export type FeedStatus = "loading" | "ready" | "more" | "error" | "more-error";
export interface FeedState { items: FeedItem[]; next: string | null; status: FeedStatus; error: string | null; /** Index where the newest page starts (for its staggered entrance). */ pageStart: number }

const EMPTY: FeedState = { items: [], next: null, status: "loading", error: null, pageStart: 0 };

/**
 * One tab of the timeline, cursor-paged. Each tab keeps what it has loaded, so switching back is instant; a change
 * of airport starts that tab over.
 */
export function useFeed(tab: FeedTab, airport: string | null, initial?: { tab: FeedTab; items: FeedItem[]; next: string | null } | null): FeedState & { loadMore: () => void; retry: () => void } {
  const key = `${tab}|${tab === "airport" ? (airport ?? "") : ""}`;
  const cache = useRef(new Map<string, FeedState>());
  const seeded = useRef(false);
  if (!seeded.current && initial) {
    seeded.current = true;
    cache.current.set(`${initial.tab}|${initial.tab === "airport" ? (airport ?? "") : ""}`, { items: initial.items, next: initial.next, status: "ready", error: null, pageStart: 0 });
  }
  const [state, setState] = useState<FeedState>(() => cache.current.get(key) ?? EMPTY);
  const live = useRef(key);
  const busy = useRef(new Set<string>());

  const put = useCallback((k: string, next: FeedState) => {
    cache.current.set(k, next);
    if (live.current === k) setState(next);
  }, []);

  const load = useCallback(async (k: string, cursor: string | null) => {
    if (busy.current.has(k)) return;
    busy.current.add(k);
    const prev = cache.current.get(k) ?? EMPTY;
    put(k, { ...prev, status: cursor ? "more" : "loading", error: null });
    const [t, a] = k.split("|") as [FeedTab, string];
    const res = await fetchFeed(t, cursor, a || null);
    busy.current.delete(k);
    const now = cache.current.get(k) ?? prev;
    if (!res.ok) { put(k, { ...now, status: cursor ? "more-error" : "error", error: res.error }); return; }
    const seen = new Set(now.items.map((i) => i.id));
    const fresh = res.data.items.filter((i) => !seen.has(i.id));
    put(k, { items: cursor ? [...now.items, ...fresh] : res.data.items, next: res.data.next, status: "ready", error: null, pageStart: cursor ? now.items.length : 0 });
  }, [put]);

  useEffect(() => {
    live.current = key;
    const cached = cache.current.get(key);
    if (cached) { setState(cached); return; }
    setState(EMPTY);
    void load(key, null);
  }, [key, load]);

  const loadMore = useCallback(() => {
    const s = cache.current.get(live.current);
    if (!s || !s.next || s.status !== "ready") return;
    void load(live.current, s.next);
  }, [load]);

  const retry = useCallback(() => {
    const s = cache.current.get(live.current);
    void load(live.current, s?.status === "more-error" ? s.next : null);
  }, [load]);

  return { ...state, loadMore, retry };
}

/** Calls `onHit` when the element comes within `margin` of the viewport. */
export function useSentinel(ref: RefObject<Element | null>, onHit: () => void, enabled: boolean, margin = "900px"): void {
  const hit = useRef(onHit);
  hit.current = onHit;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) hit.current(); }, { rootMargin: `0px 0px ${margin} 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled, margin]);
}

/* ------------------------------------------------------------------ saving */

/**
 * Optimistic save: the heart fills at once; the server's answer settles it, and a refusal puts it back with the reason.
 * `pop` bumps each time the trip is saved, for the tiny confirmation animation.
 */
export function useSave(postId: string, initial: boolean, onError: (msg: string) => void, onSignedOut: () => void): { saved: boolean; pop: number; toggle: () => void } {
  const [saved, setSaved] = useState(initial);
  const [pop, setPop] = useState(0);
  const inflight = useRef(false);
  useEffect(() => { setSaved(initial); }, [initial]);
  const toggle = useCallback(() => {
    if (inflight.current) return;
    inflight.current = true;
    const want = !saved;
    setSaved(want);
    if (want) setPop((p) => p + 1);
    void toggleSave(postId).then((res) => {
      inflight.current = false;
      if (res.ok) { setSaved(res.data.saved); return; }
      setSaved(!want);
      if (res.status === 401) onSignedOut();
      else onError(res.error);
    });
  }, [postId, saved, onError, onSignedOut]);
  return { saved, pop, toggle };
}

/* ------------------------------------------------------------------ unread notifications */

const POLL_MS = 60_000;

/** The unread count, checked when the tab regains focus and once a minute while it is visible. Quiet when the route is missing. */
export function useUnread(enabled: boolean): [number, (n: number) => void] {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let last = 0;
    const check = async () => {
      if (stopped || document.visibilityState !== "visible" || Date.now() - last < 5000) return;
      last = Date.now();
      const res = await fetchUnread();
      if (stopped) return;
      if (res.ok) setUnread(Math.max(0, res.data.unread | 0));
      else if (res.status === 401 || res.status === 403 || res.status === 404) stopped = true;
    };
    void check();
    const t = setInterval(() => void check(), POLL_MS);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("trip:notifications", onFocus);
    return () => { stopped = true; clearInterval(t); window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); window.removeEventListener("trip:notifications", onFocus); };
  }, [enabled]);
  return [unread, setUnread];
}

/** Tells the bell to look again (after marking things read). */
export const pingNotifications = (): void => { try { window.dispatchEvent(new Event("trip:notifications")); } catch { /* optional */ } };

/* ------------------------------------------------------------------ the airport a visitor without a profile picked */

const AIRPORT_KEY = "homeAirport";
export function readLocalAirport(): string | null {
  try { const v = localStorage.getItem(AIRPORT_KEY); return v && /^[A-Z]{3}$/.test(v) ? v : null; } catch { return null; }
}
export function writeLocalAirport(code: string | null): void {
  try { if (code) localStorage.setItem(AIRPORT_KEY, code); else localStorage.removeItem(AIRPORT_KEY); } catch { /* optional */ }
}
