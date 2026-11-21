"use client";

import { TripView, type Action } from "@trip/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readRefusal } from "./apiError";
import { isLockedStatus } from "./format";
import { applyOptimistic, shareStructure, type ActionMeta, type PendingAction } from "./optimistic";
import { supabaseBrowser } from "./supabase/client";

export type ViewStatus = "loading" | "ready" | "missing" | "unauthorized" | "error";

export interface TripViewSource {
  /** Live trip id, or a static fixture (no engine, no auth, no realtime). */
  tripId: string;
  fixture?: TripView;
  /** Fixture only: render as a trip whose research budget is used up. */
  research?: ResearchLevel;
}

/** "soft": elective research is paused for this trip; "hard": it takes no more work at all. */
export type ResearchLevel = "ok" | "soft" | "hard";

export interface TripViewHandle {
  view: TripView | null;
  status: ViewStatus;
  /** Actions sent but not yet reflected by a server view. */
  pending: PendingAction[];
  realtime: "connecting" | "live" | "down";
  research: ResearchLevel;
  dispatch: (action: Action, meta?: ActionMeta) => Promise<boolean>;
  /** Sends an action that is a signal, not an answer: nothing is shown as pending and a failure is silent. */
  signal: (action: Action) => Promise<boolean>;
  refetch: () => Promise<void>;
}

const POLL_MS = 2500;
const DEBOUNCE_MS = 150;
const HEARTBEAT_MS = 20_000;

export function useTripView(source: TripViewSource, onError: (message: string) => void): TripViewHandle {
  const { tripId, fixture } = source;
  const isFixture = Boolean(fixture);
  const [server, setServer] = useState<TripView | null>(fixture ?? null);
  const [status, setStatus] = useState<ViewStatus>(fixture ? "ready" : "loading");
  const [pending, setPending] = useState<PendingAction[]>([]);
  const [realtime, setRealtime] = useState<"connecting" | "live" | "down">(fixture ? "live" : "connecting");
  const [research, setResearch] = useState<ResearchLevel>(source.research ?? "ok");

  const seq = useRef(0);
  const applied = useRef(0);
  const lastJson = useRef("");
  const lastEtag = useRef<string | null>(null);
  const counter = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    if (fixture) {
      setServer(fixture);
      setStatus("ready");
      setPending([]);
    }
  }, [fixture]);

  const refetch = useCallback(async () => {
    if (isFixture) return;
    const mine = ++seq.current;
    try {
      // The last body's ETag rides along: an unchanged trip answers 304 with no body to download or parse.
      const res = await fetch(`/api/trips/${encodeURIComponent(tripId)}/view`, {
        cache: "no-store", credentials: "same-origin", headers: lastEtag.current ? { "if-none-match": lastEtag.current } : undefined,
      });
      if (mine < applied.current) return; // a newer response already landed
      const level = res.headers.get("x-trip-research");
      if (level === "ok" || level === "soft" || level === "hard") setResearch(level);
      if (res.status === 304) { applied.current = mine; setStatus("ready"); return; }
      if (res.status === 401) { setStatus("unauthorized"); return; }
      if (res.status === 404) { setStatus("missing"); return; }
      if (!res.ok) { setStatus((s) => (s === "ready" ? s : "error")); return; }
      const text = await res.text();
      applied.current = mine;
      if (text === lastJson.current) { setStatus("ready"); return; }
      const parsed = TripView.safeParse(JSON.parse(text));
      if (!parsed.success) { setStatus((s) => (s === "ready" ? s : "error")); return; }
      lastJson.current = text;
      lastEtag.current = res.headers.get("etag");
      setServer((prev) => shareStructure(prev, parsed.data));
      setStatus("ready");
    } catch {
      setStatus((s) => (s === "ready" ? s : "error"));
    }
  }, [isFixture, tripId]);

  // Initial load.
  useEffect(() => {
    if (isFixture) return;
    lastJson.current = "";
    lastEtag.current = null;
    void refetch();
  }, [isFixture, refetch]);

  // Realtime pings -> one debounced refetch.
  useEffect(() => {
    if (isFixture) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ping = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void refetch(); }, DEBOUNCE_MS);
    };
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    void (async () => {
      try {
        const supabase = supabaseBrowser();
        // Realtime only delivers rows the signed-in user may read, so the socket must carry the user's token
        // before the channel joins. Joining straight after mount went out with the public key alone: the
        // subscription was refused server-side while the channel still reported itself subscribed.
        const { data } = await supabase.auth.getSession();
        if (cancelled) return;
        if (data.session?.access_token) await supabase.realtime.setAuth(data.session.access_token);
        if (cancelled) return;
        let channel = supabase.channel(`trip-${tripId}`);
        for (const table of ["cards", "slots", "tasks"] as const) {
          channel = channel.on("postgres_changes", { event: "*", schema: "public", table, filter: `trip_id=eq.${tripId}` }, ping);
        }
        // A refused change feed arrives as a "system" message, not as a subscribe status: treat it as down.
        channel = channel.on("system", {}, (payload: { status?: string; extension?: string }) => {
          if (!cancelled && payload.extension === "postgres_changes" && payload.status === "error") setRealtime("down");
        });
        channel.subscribe((state) => {
          if (cancelled) return;
          if (state === "SUBSCRIBED") { setRealtime("live"); ping(); }
          else setRealtime("down"); // CHANNEL_ERROR | TIMED_OUT | CLOSED -> polling takes over
        });
        cleanup = () => { void supabase.removeChannel(channel); };
        if (cancelled) cleanup();
      } catch {
        if (!cancelled) setRealtime("down");
      }
    })();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      cleanup?.();
    };
  }, [isFixture, refetch, tripId]);

  // Polling fallback: whenever realtime is not subscribed, and while anything is in motion even when it is.
  const anyWorking = server?.crew.some((c) => c.state === "working") ?? false;
  // A locked plan is at rest whatever came after the lock (booked, traveling, completed); so is an archived one.
  const settled = server != null && (isLockedStatus(server.trip.status) || server.trip.status === "archived") && !server.trip.amending && !anyWorking;
  const reading = server?.bookingPending === true; // a confirmation is being read: its answer is on the way
  const shouldPoll = !isFixture && status !== "missing" && status !== "unauthorized" && (realtime !== "live" || anyWorking || reading || pending.length > 0 || (status === "ready" && !settled && !hasOpenCard(server)));
  useEffect(() => {
    // Even with a live channel, look in now and then: a change feed can go quiet without saying so, and an
    // unchanged trip costs one empty 304.
    const idle = !shouldPoll;
    if (idle && (isFixture || status !== "ready")) return;
    const tick = () => { if (document.visibilityState === "visible") void refetch(); };
    const id = setInterval(tick, idle ? HEARTBEAT_MS : POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void refetch(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onVisible); };
  }, [refetch, shouldPoll, isFixture, status]);

  const dispatch = useCallback(async (action: Action, meta?: ActionMeta): Promise<boolean> => {
    const entry: PendingAction = { id: ++counter.current, action, at: new Date().toISOString(), meta };
    setPending((p) => [...p, entry]);
    const drop = () => setPending((p) => p.filter((x) => x.id !== entry.id));
    try {
      const url = isFixture ? "/api/dev/actions" : `/api/trips/${encodeURIComponent(tripId)}/actions`;
      const res = await fetch(url, {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json" }, body: JSON.stringify(action),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !body || body.ok === false) {
        const refusal = readRefusal(res.status, body, res.headers.get("retry-after"), "That did not go through. Try again.");
        // A trip past its research budget explains itself in a standing notice; the toast only says this tap did not count.
        if (refusal.code === "cost_cap") { setResearch(refusal.level ?? "soft"); throw new Error("New searches are paused for this trip."); }
        throw new Error(refusal.message);
      }
      if (isFixture) return true; // the fixture keeps its optimistic patches: there is no engine to reconcile with
      await refetch();
      drop();
      return true;
    } catch (err) {
      drop(); // rollback
      onErrorRef.current(err instanceof Error && err.message ? err.message : "That did not go through. Try again.");
      return false;
    }
  }, [isFixture, refetch, tripId]);

  const signal = useCallback(async (action: Action): Promise<boolean> => {
    try {
      const url = isFixture ? "/api/dev/actions" : `/api/trips/${encodeURIComponent(tripId)}/actions`;
      const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(action) });
      if (!res.ok) return false;
      if (!isFixture) void refetch();
      return true;
    } catch {
      return false;
    }
  }, [isFixture, refetch, tripId]);

  const view = useMemo(() => (server ? applyOptimistic(server, pending) : null), [server, pending]);

  return { view, status, pending, realtime, research, dispatch, signal, refetch };
}

function hasOpenCard(view: TripView | null): boolean {
  if (!view) return false;
  return view.feed.some((c) => c.state === "shown" && c.payload.type !== "message" && c.payload.type !== "user_message" && c.payload.type !== "reveal");
}
