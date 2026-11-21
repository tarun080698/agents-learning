"use client";

import { Dossier } from "@trip/protocol";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DossierView } from "@/components/dossier/DossierView";
import { Logo } from "@/components/ui/Logo";

type State = { kind: "loading" } | { kind: "ready"; dossier: Dossier } | { kind: "not-locked" } | { kind: "error" };

export function TripDossier({ tripId }: { tripId: string }) {
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [shareToken, setShareToken] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const id = encodeURIComponent(tripId);
    void (async () => {
      try {
        const res = await fetch(`/api/trips/${id}/dossier`, { cache: "no-store" });
        if (cancelled) return;
        if (res.status === 401) { router.replace(`/login?next=${encodeURIComponent(`/trips/${tripId}/dossier`)}`); return; }
        if (res.status === 404) { setState({ kind: "not-locked" }); return; }
        if (!res.ok) { setState({ kind: "error" }); return; }
        const parsed = Dossier.safeParse(await res.json());
        setState(parsed.success ? { kind: "ready", dossier: parsed.data } : { kind: "error" });
      } catch { if (!cancelled) setState({ kind: "error" }); }
    })();
    // The share token lives on the trip, not in the dossier.
    void fetch(`/api/trips/${id}/view`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((v: { trip?: { shareToken?: string | null } } | null) => {
      if (!cancelled && v?.trip?.shareToken) setShareToken(v.trip.shareToken);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [tripId, router]);

  if (state.kind === "ready") {
    return <DossierView dossier={state.dossier} backHref={`/trips/${tripId}`} icsHref={`/api/trips/${encodeURIComponent(tripId)}/ics`} sharePath={shareToken ? `/share/${shareToken}` : null} />;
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
