"use client";

import { useMemo } from "react";
import { Studio } from "@/components/studio/Studio";
import { FIXTURE_TRIP_ID, buildFixture, withChanges, withDisplayCurrency, type FixtureState } from "@/fixtures/vietnam";

export function DevStudio({ state, mapMode, until, mock = true, research = "ok", currency = null, changes = false }: { state: FixtureState; mapMode: "auto" | "static"; until: string | null; mock?: boolean; research?: "ok" | "soft" | "hard"; currency?: string | null; changes?: boolean }) {
  const fixture = useMemo(() => {
    let view = { ...buildFixture(state), mock };
    if (changes) view = withChanges(view);
    view = withDisplayCurrency(view, currency);
    if (!until) return view;
    const end = view.feed.findIndex((c) => c.id === until);
    return end < 0 ? view : { ...view, feed: view.feed.slice(0, end + 1) };
  }, [state, until, mock, currency, changes]);
  return <Studio source={{ tripId: FIXTURE_TRIP_ID, fixture, research }} mapMode={mapMode} />;
}
