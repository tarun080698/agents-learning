"use client";

import { useMemo } from "react";
import { JoinView } from "@/app/join/[token]/JoinView";
import { Notifications } from "@/app/notifications/Notifications";
import { MemberTrip } from "@/app/trips/[id]/group/MemberTrip";
import { PostComposer } from "@/app/trips/[id]/post/PostComposer";
import { GroupProvider } from "@/components/social/group/GroupContext";
import { PlanTogether } from "@/components/social/group/GroupSheet";
import { Studio } from "@/components/studio/Studio";
import { MAYA, NOTIFICATIONS, draftFixture, groupFixture } from "@/fixtures/social";
import { FIXTURE_TRIP_ID, buildFixture } from "@/fixtures/vietnam";

/** The composer on a fixture draft: nothing is sent, saves and Publish resolve locally. */
export function DevComposer({ live }: { live?: boolean }) {
  const draft = useMemo(() => (live ? { ...draftFixture(), status: "published" as const, visibleFrom: new Date(Date.now() - 86_400_000).toISOString() } : draftFixture()), [live]);
  return <PostComposer tripId="fixture" fixture={draft} />;
}

export function DevNotifications({ empty }: { empty?: boolean }) {
  return <Notifications initial={{ items: empty ? [] : NOTIFICATIONS, next: null }} />;
}

/** The organizer's Studio with two friends who voted: tallies on the open cards, "Plan together" in the bar. */
export function DevGroupStudio() {
  const view = useMemo(() => buildFixture("full"), []);
  const group = useMemo(() => groupFixture(view, "organizer"), [view]);
  return (
    <GroupProvider tripId={view.trip.id} initial={group} fixture>
      <Studio source={{ tripId: FIXTURE_TRIP_ID, fixture: view }} mapMode="static" toolbar={(v) => <PlanTogether total={v.budget.total} currency={v.budget.currency} />} />
    </GroupProvider>
  );
}

/** A friend's page for the same trip. */
export function DevGroupMember() {
  const view = useMemo(() => buildFixture("full"), []);
  const group = useMemo(() => groupFixture(view, "member"), [view]);
  return <MemberTrip tripId={view.trip.id} fixture={{ view, group }} />;
}

export function DevJoin({ state }: { state: "open" | "closed" | "signed-out" | "missing" }) {
  const preview = state === "missing" ? null : { tripId: "fixture", title: "Central Vietnam", organizer: MAYA, members: 3, open: state !== "closed" };
  return <JoinView token="fixture-invite" preview={preview} signedIn={state !== "signed-out"} guest={false} />;
}
