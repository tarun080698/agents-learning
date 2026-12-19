"use client";

import { Dossier, TripView, type Action } from "@trip/protocol";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BookingNotice } from "@/components/dossier/BookingPanel";
import { DossierView, type DossierLive } from "@/components/dossier/DossierView";
import { OfflineSave } from "@/components/dossier/OfflineSave";
import { DossierCommerce, DossierPartnerLinks } from "@/components/social/DossierCommerce";
import { Logo } from "@/components/ui/Logo";
import { useToast } from "@/components/ui/Toast";
import { readRefusal } from "@/lib/apiError";
import { unplacedBookingNotices } from "@/lib/cards";
import { isLockedStatus } from "@/lib/format";

type State = { kind: "loading" } | { kind: "ready"; dossier: Dossier } | { kind: "not-locked" } | { kind: "error" };

/** What the page needs from the trip's view: the dossier itself does not say whether a confirmation is being read. */
interface Side { shareToken: string | null; mock: boolean; pending: boolean; notices: BookingNotice[] }

const WATCH_MS = 1500;
const FAILED = "That did not go through. Try again.";

export function TripDossier({ tripId }: { tripId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [side, setSide] = useState<Side>({ shareToken: null, mock: false, pending: false, notices: [] });
  const id = encodeURIComponent(tripId);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const loadDossier = useCallback(async (first: boolean): Promise<void> => {
    try {
      const res = await fetch(`/api/trips/${id}/dossier`, { cache: "no-store" });
      if (!alive.current) return;
      if (res.status === 401) { router.replace(`/login?next=${encodeURIComponent(`/trips/${tripId}/dossier`)}`); return; }
      // A refresh that fails leaves the page as it is: only the first load has nothing else to show.
      if (res.status === 404) { if (first) setState({ kind: "not-locked" }); return; }
      if (!res.ok) { if (first) setState({ kind: "error" }); return; }
      const parsed = Dossier.safeParse(await res.json());
      if (!alive.current) return;
      if (parsed.success) setState({ kind: "ready", dossier: parsed.data });
      else if (first) setState({ kind: "error" });
    } catch { if (alive.current && first) setState({ kind: "error" }); }
  }, [id, tripId, router]);

  // The share token, the demo flag and "a confirmation is being read" live on the trip's view, not in the dossier.
  const loadSide = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch(`/api/trips/${id}/view`, { cache: "no-store" });
      if (!res.ok || !alive.current) return;
      const parsed = TripView.safeParse(await res.json());
      if (!parsed.success || !alive.current) return;
      const v = parsed.data;
      setSide({ shareToken: v.trip.shareToken, mock: v.mock, pending: v.bookingPending === true, notices: unplacedBookingNotices(v.feed) });
    } catch { /* the page works without it */ }
  }, [id]);

  // The view first: when it says the reading is over, the dossier fetched after it already has the result.
  const refresh = useCallback(async (): Promise<void> => { await loadSide(); await loadDossier(false); }, [loadDossier, loadSide]);

  useEffect(() => { void loadDossier(true); void loadSide(); }, [loadDossier, loadSide]);

  // While a confirmation is being read, look again every second and a half; the page never reloads.
  useEffect(() => {
    if (!side.pending) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, WATCH_MS);
    return () => clearInterval(t);
  }, [side.pending, refresh]);

  const act = useCallback(async (action: Action): Promise<boolean> => {
    try {
      const res = await fetch(`/api/trips/${id}/actions`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(action) });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !body || body.ok === false) { toast.error(readRefusal(res.status, body, res.headers.get("retry-after"), FAILED).message); return false; }
      await refresh();
      return true;
    } catch {
      toast.error(FAILED);
      return false;
    }
  }, [id, refresh, toast]);

  const monitor = useCallback(async (force: boolean): Promise<boolean> => {
    const res = await fetch(`/api/trips/${id}/monitor`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ force }) });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; ran?: boolean; error?: string } | null;
    if (!res.ok || !body || body.ok === false) throw new Error(readRefusal(res.status, body, res.headers.get("retry-after"), "The check did not run. Try again in a moment.").message);
    return body.ran === true;
  }, [id]);

  const checkNow = useCallback(async (): Promise<void> => {
    try {
      const ran = await monitor(true);
      await refresh();
      if (!ran) toast.error("There is nothing to check on this trip right now.");
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "The check did not run. Try again in a moment.");
    }
  }, [monitor, refresh, toast]);

  // A locked trip gets one look from the Trip Monitor when it is opened. The route does nothing unless a check is due.
  const monitored = useRef(false);
  const locked = state.kind === "ready" && isLockedStatus(state.dossier.status ?? "ready");
  useEffect(() => {
    if (!locked || monitored.current) return;
    monitored.current = true;
    void monitor(false).then((ran) => { if (ran) void refresh(); }).catch(() => {});
  }, [locked, monitor, refresh]);

  // Commerce under the header (badge, checkout, Koolee) and partner links on the Booking tab, for a locked trip.
  const d = state.kind === "ready" ? state.dossier : null;
  const cStatus = d?.status ?? "ready";
  const cOrigin = d?.brief.origin?.airport ?? null;
  const cBooked = d?.bookingProgress?.booked ?? null;
  const cTotal = d?.bookingProgress?.total ?? null;

  const live = useMemo<DossierLive>(() => ({
    act, checkNow, uploadUrl: `/api/trips/${id}/bookings`, pending: side.pending, notices: side.notices, demo: side.mock,
    onReturned: () => router.push(`/trips/${tripId}`), onArchived: () => router.push("/trips"),
    postHref: locked ? `/trips/${id}/post` : undefined,
    headerExtras: locked ? <DossierCommerce tripId={tripId} status={cStatus} origin={cOrigin} progress={cBooked != null && cTotal != null ? { booked: cBooked, total: cTotal } : null} /> : undefined,
    bookingExtras: locked ? <DossierPartnerLinks tripId={tripId} /> : undefined,
    actions: locked ? <OfflineSave tripId={tripId} /> : undefined,
  }), [act, checkNow, id, side.pending, side.notices, side.mock, router, tripId, locked, cStatus, cOrigin, cBooked, cTotal]);

  if (state.kind === "ready") {
    return <DossierView dossier={state.dossier} backHref={`/trips/${tripId}`} icsHref={`/api/trips/${id}/ics`} sharePath={side.shareToken ? `/share/${side.shareToken}` : null} live={live} />;
  }
  return (
    <div className="grid min-h-dvh place-items-center px-6 text-center" data-testid="dossier-state" data-state={state.kind}>
      <div className="max-w-sm">
        <Logo className="mb-6" />
        {state.kind === "loading" ? <p className="text-ink-2" role="status">Putting your dossier together</p> : null}
        {state.kind === "not-locked" ? (<><h1 className="display text-[36px]">Not locked yet</h1><p className="mt-2 text-ink-2">The dossier appears the moment you lock the plan.</p></>) : null}
        {state.kind === "error" ? (<><h1 className="display text-[36px]">That did not load</h1><p className="mt-2 text-ink-2">Your trip is safe. Try again in a moment.</p></>) : null}
        {state.kind !== "loading" ? <Link href={`/trips/${tripId}`} className="tap mt-5 inline-flex h-10 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Back to the Studio</Link> : null}
      </div>
    </div>
  );
}
