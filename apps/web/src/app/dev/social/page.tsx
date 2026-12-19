import type { Metadata } from "next";
import { PublicTrip } from "@/components/social/TripPage";
import { buildSharedDossierFixture } from "@/fixtures/dossier";
import { FEED, PROFILE, REPORTS, postDetail } from "@/fixtures/social";
import { Reports } from "@/app/admin/reports/Reports";
import { Timeline } from "@/app/timeline/Timeline";
import { ProfileView } from "@/app/u/[handle]/ProfileView";
import { DevComposer, DevGroupMember, DevGroupStudio, DevJoin, DevNotifications } from "./DevSocial";

export const metadata: Metadata = { title: "Social fixture" };

/** Fixture pages for the social layer: ?more=1 (a second page to load) | ?view=feed | empty | trip | self | profile | composer | composer-live | reports | reports-empty | notifications | notifications-empty | group-studio | group-member | join | join-closed | join-missing. */
export default async function Page({ searchParams }: { searchParams: Promise<{ view?: string; signed?: string; more?: string }> }) {
  const sp = await searchParams;
  const signedIn = sp.signed !== "0";
  switch (sp.view) {
    case "empty":
      return <Timeline signedIn={signedIn} hasProfile={signedIn} homeAirport={null} initialTab="following" initial={{ tab: "following", items: [], next: null }} />;
    case "trip":
      return <PublicTrip post={postDetail()} dossier={buildSharedDossierFixture()} signedIn={signedIn} viewerAirport="JFK" more={FEED.slice(1)} mapMode="static" />;
    case "self":
      return <PublicTrip post={{ ...postDetail(), viewer: { saved: false, self: true, copied: false } }} dossier={buildSharedDossierFixture()} signedIn viewerAirport="JFK" more={[]} mapMode="static" />;
    case "profile":
      return <ProfileView profile={PROFILE} posts={FEED.slice(0, 2)} signedIn={signedIn} viewerAirport="JFK" initialTab="trips" />;
    case "me":
      return <ProfileView profile={{ ...PROFILE, viewer: { self: true, following: false, muted: false, signedIn: true } }} posts={FEED.slice(0, 2).map((p) => ({ ...p, viewer: { ...p.viewer, self: true } }))} signedIn viewerAirport="JFK" initialTab="trips" />;
    case "reports":
      return <Reports initial={REPORTS} />;
    case "reports-empty":
      return <Reports initial={[]} />;
    case "composer":
      return <DevComposer />;
    case "composer-live":
      return <DevComposer live />;
    case "notifications":
      return <DevNotifications />;
    case "notifications-empty":
      return <DevNotifications empty />;
    case "group-studio":
      return <DevGroupStudio />;
    case "group-member":
      return <DevGroupMember />;
    case "join":
      return <DevJoin state={signedIn ? "open" : "signed-out"} />;
    case "join-closed":
      return <DevJoin state="closed" />;
    case "join-missing":
      return <DevJoin state="missing" />;
    default:
      return <Timeline signedIn={signedIn} hasProfile={signedIn} homeAirport="JFK" initialTab="for_you" initial={{ tab: "for_you", items: FEED, next: sp.more ? "fixture-page-2" : null }} />;
  }
}
