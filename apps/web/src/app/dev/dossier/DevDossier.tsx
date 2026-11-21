"use client";

import type { Action, TripStatus } from "@trip/protocol";
import { useRouter } from "next/navigation";
import { useCallback, useMemo } from "react";
import { DossierView, type DossierLive } from "@/components/dossier/DossierView";
import { useToast } from "@/components/ui/Toast";
import { buildBostonDossier } from "@/fixtures/boston";
import { buildDossierFixture } from "@/fixtures/dossier";

/** The dossier fixture with working controls: actions, uploads and "Check now" go to the echo routes under /api/dev. */
export function DevDossier({ currency, mapMode, status, trip = null }: { currency: string | null; mapMode: "auto" | "static"; status: TripStatus | null; trip?: "boston" | null }) {
  const router = useRouter();
  const toast = useToast();
  const dossier = useMemo(() => {
    const d = trip === "boston" ? buildBostonDossier() : buildDossierFixture(currency);
    return status ? { ...d, status, monitor: { enabled: status === "ready" || status === "booked" || status === "traveling", lastCheckedAt: d.monitor?.lastCheckedAt ?? null } } : d;
  }, [currency, status, trip]);
  const act = useCallback(async (action: Action): Promise<boolean> => {
    try {
      const res = await fetch("/api/dev/actions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(action) });
      if (res.ok) return true;
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      toast.error(body?.error ?? "That did not go through. Try again.");
      return false;
    } catch {
      toast.error("That did not go through. Try again.");
      return false;
    }
  }, [toast]);
  const live = useMemo<DossierLive>(() => ({
    act, uploadUrl: "/api/dev/bookings", pending: false, notices: [], demo: true,
    checkNow: async () => { await fetch("/api/dev/monitor", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ force: true }) }).catch(() => null); },
    onReturned: () => router.push("/dev/studio?scenario=after&map=static"), onArchived: () => toast.ok("Archived"),
  }), [act, router, toast]);
  return <DossierView dossier={dossier} backHref={trip === "boston" ? "/dev/studio?trip=boston&stage=done" : "/dev/studio?state=done"} icsHref={null} sharePath={trip === "boston" ? "/dev/share?trip=boston" : "/dev/share"} mapMode={mapMode} live={live} />;
}
