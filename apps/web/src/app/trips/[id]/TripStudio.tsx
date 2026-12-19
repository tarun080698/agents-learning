"use client";

import type { TripView } from "@trip/protocol";
import { useCallback, useMemo } from "react";
import { GroupProvider } from "@/components/social/group/GroupContext";
import { PlanTogether } from "@/components/social/group/GroupSheet";
import { LineageBanner } from "@/components/social/Lineage";
import { Studio } from "@/components/studio/Studio";

export function TripStudio({ tripId }: { tripId: string }) {
  const source = useMemo(() => ({ tripId }), [tripId]);
  const banner = useCallback((view: TripView) => (view.lineage ? <LineageBanner tripId={tripId} lineage={view.lineage} /> : null), [tripId]);
  const toolbar = useCallback((view: TripView) => (view.trip.status === "archived" ? null : <PlanTogether total={view.budget.total} currency={view.budget.currency} />), []);
  return (
    <GroupProvider tripId={tripId}>
      <Studio source={source} banner={banner} toolbar={toolbar} />
    </GroupProvider>
  );
}
