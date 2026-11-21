"use client";

import { useMemo } from "react";
import { Studio } from "@/components/studio/Studio";
import { FIXTURE_TRIP_ID, buildFixture, type FixtureState } from "@/fixtures/vietnam";

export function DevStudio({ state, mapMode, until, mock = true, research = "ok" }: { state: FixtureState; mapMode: "auto" | "static"; until: string | null; mock?: boolean; research?: "ok" | "soft" | "hard" }) {
  const fixture = useMemo(() => {
    const view = { ...buildFixture(state), mock };
    if (!until) return view;
    const end = view.feed.findIndex((c) => c.id === until);
    return end < 0 ? view : { ...view, feed: view.feed.slice(0, end + 1) };
  }, [state, until, mock]);
  return <Studio source={{ tripId: FIXTURE_TRIP_ID, fixture, research }} mapMode={mapMode} />;
}
