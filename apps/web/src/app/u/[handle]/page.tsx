import { ensureProfile, postsByAuthor, profileByHandle } from "@trip/social";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { softly, viewer } from "@/lib/social/server";
import { ProfileView } from "./ProfileView";

export const dynamic = "force-dynamic";

const load = cache(async (handle: string, viewerId: string | null) => softly("profile", (db) => profileByHandle(db, handle, viewerId)));

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  if (handle === "me") return { title: "You" };
  const me = await viewer();
  const p = await load(handle, me.user?.id ?? null);
  if (!p) return { title: "Traveler" };
  const what = p.stats.trips > 0 ? `${p.stats.trips} ${p.stats.trips === 1 ? "trip" : "trips"} on Trip Studio` : "On Trip Studio";
  return {
    title: `${p.name} (@${p.handle})`,
    description: p.bio || `${what}. Copy any of them and make it yours.`,
    openGraph: { title: `${p.name} (@${p.handle})`, description: p.bio || what, type: "profile" },
  };
}

export default async function Page({ params, searchParams }: { params: Promise<{ handle: string }>; searchParams: Promise<{ tab?: string }> }) {
  const [{ handle }, sp, me] = await Promise.all([params, searchParams, viewer()]);
  const tab = sp.tab === "saved" ? "saved" : "trips";

  // "/u/me" is the You tab: it leads to your own profile, made on first visit.
  if (handle === "me") {
    if (!me.user) redirect("/login?next=%2Fu%2Fme");
    if (me.user.isGuest) {
      return (
        <div className="min-h-dvh">
          <AppHeader signedIn tab="you" />
          <main className="mx-auto grid max-w-[560px] place-items-center px-6 py-20 text-center" data-testid="profile-guest">
            <p className="eyebrow mb-3">You</p>
            <h1 className="font-display text-[44px] leading-[0.98]">Profiles come with an account</h1>
            <p className="mt-3 text-[15px] leading-relaxed text-ink-2">As a guest you can browse, save and copy any trip. To post your own trips and get stars when others copy them, create an account. Your trips come with you.</p>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              <Link href="/login?next=%2Fu%2Fme" className="inline-flex h-11 items-center rounded-full bg-accent px-5 text-[14.5px] font-semibold text-accent-ink hover:bg-accent-deep">Create an account</Link>
              <Link href="/me" className="inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[14.5px] font-semibold hover:bg-sunken">What Trip Studio remembers</Link>
            </div>
          </main>
        </div>
      );
    }
    const user = me.user;
    const card = me.handle ? { handle: me.handle } : await softly("profile", (db) => ensureProfile(db, user));
    if (!card) {
      return (
        <div className="min-h-dvh">
          <AppHeader signedIn tab="you" />
          <main className="mx-auto max-w-[560px] px-6 py-20 text-center" role="alert">
            <h1 className="font-display text-[40px]">Your profile did not load</h1>
            <p className="mt-2 text-ink-2">Your trips are safe. Try again in a moment.</p>
          </main>
        </div>
      );
    }
    redirect(`/u/${card.handle}${tab === "saved" ? "?tab=saved" : ""}`);
  }

  const profile = await load(handle, me.user?.id ?? null);
  if (!profile) notFound();
  const posts = (await softly("posts", (db) => postsByAuthor(db, profile.userId, me.user?.id ?? null))) ?? [];
  return <ProfileView profile={profile} posts={posts} signedIn={Boolean(me.user)} viewerAirport={me.homeAirport} initialTab={profile.viewer.self ? tab : "trips"} />;
}
