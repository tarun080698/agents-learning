"use client";

import { useMemo } from "react";
import { Studio } from "@/components/studio/Studio";
import { FIXTURE_TRIP_ID, buildFixture, type FixtureState } from "@/fixtures/vietnam";

export function DevStudio({ state, mapMode, until }: { state: FixtureState; mapMode: "auto" | "static"; until: string | null }) {
  const fixture = useMemo(() => {
    const view = buildFixture(state);
    if (!until) return view;
    const end = view.feed.findIndex((c) => c.id === until);
    return end < 0 ? view : { ...view, feed: view.feed.slice(0, end + 1) };
  }, [state, until]);
  return <Studio source={{ tripId: FIXTURE_TRIP_ID, fixture }} mapMode={mapMode} />;
}
