"use client";

import { TripSummary } from "@trip/protocol";
import { useEffect, useState } from "react";
import { z } from "zod";

const Body = z.object({ trips: z.array(TripSummary) });

export type TripsState = { kind: "loading" } | { kind: "ready"; trips: TripSummary[] } | { kind: "unauthorized" } | { kind: "error" };

export function useTrips(enabled: boolean): TripsState {
  const [state, setState] = useState<TripsState>({ kind: "loading" });
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/trips", { cache: "no-store" });
        if (cancelled) return;
        if (res.status === 401) { setState({ kind: "unauthorized" }); return; }
        if (!res.ok) { setState({ kind: "error" }); return; }
        const parsed = Body.safeParse(await res.json());
        setState(parsed.success ? { kind: "ready", trips: parsed.data.trips } : { kind: "error" });
      } catch { if (!cancelled) setState({ kind: "error" }); }
    })();
    return () => { cancelled = true; };
  }, [enabled]);
  return state;
}
