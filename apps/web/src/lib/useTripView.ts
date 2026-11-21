"use client";

import { TripView, type Action } from "@trip/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyOptimistic, type ActionMeta, type PendingAction } from "./optimistic";
import { supabaseBrowser } from "./supabase/client";

export type ViewStatus = "loading" | "ready" | "missing" | "unauthorized" | "error";

export interface TripViewSource {
  /** Live trip id, or a static fixture (no engine, no auth, no realtime). */
  tripId: string;
  fixture?: TripView;
}

export interface TripViewHandle {
  view: TripView | null;
  status: ViewStatus;
  /** Actions sent but not yet reflected by a server view. */
  pending: PendingAction[];
  realtime: "connecting" | "live" | "down";
  dispatch: (action: Action, meta?: ActionMeta) => Promise<boolean>;
  refetch: () => Promise<void>;
}

const POLL_MS = 2500;
const DEBOUNCE_MS = 150;

export function useTripView(source: TripViewSource, onError: (message: string) => void): TripViewHandle {
  const { tripId, fixture } = source;
  const isFixture = Boolean(fixture);
  const [server, setServer] = useState<TripView | null>(fixture ?? null);
  const [status, setStatus] = useState<ViewStatus>(fixture ? "ready" : "loading");
  const [pending, setPending] = useState<PendingAction[]>([]);
  const [realtime, setRealtime] = useState<"connecting" | "live" | "down">(fixture ? "live" : "connecting");

  const seq = useRef(0);
  const applied = useRef(0);
  const lastJson = useRef("");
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
      const res = await fetch(`/api/trips/${encodeURIComponent(tripId)}/view`, { cache: "no-store", credentials: "same-origin" });
      if (mine < applied.current) return; // a newer response already landed
      if (res.status === 401) { setStatus("unauthorized"); return; }
      if (res.status === 404) { setStatus("missing"); return; }
      if (!res.ok) { setStatus((s) => (s === "ready" ? s : "error")); return; }
      const text = await res.text();
      applied.current = mine;
      if (text === lastJson.current) { setStatus("ready"); return; }
      const parsed = TripView.safeParse(JSON.parse(text));
      if (!parsed.success) { setStatus((s) => (s === "ready" ? s : "error")); return; }
      lastJson.current = text;
      setServer(parsed.data);
      setStatus("ready");
    } catch {
      setStatus((s) => (s === "ready" ? s : "error"));
    }
  }, [isFixture, tripId]);

  // Initial load.
  useEffect(() => {
    if (isFixture) return;
    lastJson.current = "";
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
    try {
      const supabase = supabaseBrowser();
      let channel = supabase.channel(`trip-${tripId}`);
      for (const table of ["cards", "slots", "tasks"] as const) {
        channel = channel.on("postgres_changes", { event: "*", schema: "public", table, filter: `trip_id=eq.${tripId}` }, ping);
      }
      channel.subscribe((state) => {
        if (cancelled) return;
        if (state === "SUBSCRIBED") { setRealtime("live"); ping(); }
        else setRealtime("down"); // CHANNEL_ERROR | TIMED_OUT | CLOSED -> polling takes over
      });
      cleanup = () => { void supabase.removeChannel(channel); };
    } catch {
      setRealtime("down");
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      cleanup?.();
    };
  }, [isFixture, refetch, tripId]);

  // Polling fallback: whenever realtime is not subscribed, and while anything is in motion even when it is.
  const anyWorking = server?.crew.some((c) => c.state === "working") ?? false;
  const settled = server?.trip.status === "ready" && !server.trip.amending && !anyWorking;
  const shouldPoll = !isFixture && status !== "missing" && status !== "unauthorized" && (realtime !== "live" || anyWorking || pending.length > 0 || (status === "ready" && !settled && !hasOpenCard(server)));
  useEffect(() => {
    if (!shouldPoll) return;
    const tick = () => { if (document.visibilityState === "visible") void refetch(); };
    const id = setInterval(tick, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void refetch(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onVisible); };
  }, [refetch, shouldPoll]);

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
      if (!res.ok || !body || body.ok === false) throw new Error(body?.error ?? "That did not go through. Try again.");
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

  const view = useMemo(() => (server ? applyOptimistic(server, pending) : null), [server, pending]);

  return { view, status, pending, realtime, dispatch, refetch };
}

function hasOpenCard(view: TripView | null): boolean {
  if (!view) return false;
  return view.feed.some((c) => c.state === "shown" && c.payload.type !== "message" && c.payload.type !== "user_message" && c.payload.type !== "reveal");
}
