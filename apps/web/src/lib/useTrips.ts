"use client";

import { TripSummary } from "@trip/protocol";
import { useEffect, useState } from "react";
import { z } from "zod";

const Extra = z.object({
  photo: z.string().nullable(), total: z.number().nullable(), currency: z.string().nullable(), final: z.boolean(),
  display: z.object({ currency: z.string(), rate: z.number(), asOf: z.string() }).nullable().optional(),
  mock: z.boolean().optional(),
});
export type TripExtra = z.infer<typeof Extra>;
// Extras are decoration: a list with missing or malformed extras still renders.
const Body = z.object({ trips: z.array(TripSummary), extras: z.record(z.string(), Extra).optional().catch(undefined) });

export type TripsState = { kind: "loading" } | { kind: "ready"; trips: TripSummary[]; extras: Record<string, TripExtra> } | { kind: "unauthorized" } | { kind: "error" };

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
        setState(parsed.success ? { kind: "ready", trips: parsed.data.trips, extras: parsed.data.extras ?? {} } : { kind: "error" });
      } catch { if (!cancelled) setState({ kind: "error" }); }
    })();
    return () => { cancelled = true; };
  }, [enabled]);
  return state;
}
