"use client";

import { useMemo } from "react";
import { Studio } from "@/components/studio/Studio";
import { BOSTON_TRIP_ID, GOA_TRIP_ID, buildBostonFixture, buildGoaFixture, type GroundStage } from "@/fixtures/boston";
import { FIXTURE_TRIP_ID, buildFixture, withDisplayCurrency, withScenario, type FixtureScenario, type FixtureState } from "@/fixtures/vietnam";

export function DevStudio({ state, mapMode, until, mock = true, research = "ok", currency = null, scenario = null, trip = null, stage = "plan" }: { state: FixtureState; mapMode: "auto" | "static"; until: string | null; mock?: boolean; research?: "ok" | "soft" | "hard"; currency?: string | null; scenario?: FixtureScenario | null; trip?: "boston" | "goa" | null; stage?: GroundStage }) {
  const fixture = useMemo(() => {
    let view = { ...(trip === "boston" ? buildBostonFixture(stage) : trip === "goa" ? buildGoaFixture() : buildFixture(state)), mock };
    if (!trip) view = withScenario(view, scenario);
    // The Goa fixture shows prices in INR by itself; ?currency= still switches any of them.
    if (currency || !trip) view = withDisplayCurrency(view, currency);
    if (!until) return view;
    const end = view.feed.findIndex((c) => c.id === until);
    return end < 0 ? view : { ...view, feed: view.feed.slice(0, end + 1) };
  }, [state, until, mock, currency, scenario, trip, stage]);
  return <Studio source={{ tripId: trip === "boston" ? BOSTON_TRIP_ID : trip === "goa" ? GOA_TRIP_ID : FIXTURE_TRIP_ID, fixture, research }} mapMode={mapMode} />;
}
