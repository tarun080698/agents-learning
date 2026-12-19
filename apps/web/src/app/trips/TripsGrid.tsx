"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { TripCard } from "@/components/home/TripCard";
import { useTrips } from "@/lib/useTrips";
import { WithFriends } from "./WithFriends";

export function TripsGrid() {
  const state = useTrips(true);
  const router = useRouter();
  useEffect(() => { if (state.kind === "unauthorized") router.replace("/login?next=%2Ftrips"); }, [state.kind, router]);

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn />
      <main className="mx-auto max-w-[1180px] px-4 py-8 desk:px-8 desk:py-12">
        <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow mb-2">Your trips</p>
            <h1 className="font-display text-[56px] leading-[0.95] tracking-[-0.02em] desk:text-[80px]">Everywhere you are <span className="italic">going</span></h1>
          </div>
          <Link href="/" className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-5 text-[14.5px] font-semibold text-accent-ink transition-transform duration-100 hover:bg-accent-deep active:scale-[0.96]"><Plus size={16} aria-hidden />New trip</Link>
        </div>

        {state.kind === "loading" ? (
          <div className="grid gap-5 desk:grid-cols-3" role="status" aria-label="Loading your trips">
            {[0, 1, 2].map((i) => <div key={i} className="h-[290px] animate-pulse rounded-[22px] border border-line bg-sunken/60" />)}
          </div>
        ) : null}
        {state.kind === "error" ? <p className="rounded-[22px] border border-dashed border-line-strong p-10 text-center text-ink-2" role="alert">Your trips could not be loaded. They are safe; refresh in a moment.</p> : null}
        {/* Someone with only friends' trips sees those first, above the invitation to plan their own. */}
        {state.kind === "ready" && state.trips.length === 0 ? <WithFriends className="mb-10" /> : null}
        {state.kind === "ready" && state.trips.length === 0 ? (
          <div className="rounded-[26px] border border-dashed border-line-strong px-5 py-10 text-center desk:p-12" data-testid="trips-empty">
            <p className="font-display text-[34px]">Nothing planned yet</p>
            <p className="mx-auto mt-2 max-w-sm text-ink-2">One sentence is enough to start. The first draft takes about a minute, and everything is saved as you go.</p>
            <Link href="/" className="mt-5 inline-flex h-11 items-center rounded-full bg-accent px-5 text-[14.5px] font-semibold text-accent-ink hover:bg-accent-deep">Plan your first trip</Link>
            <p className="eyebrow mb-2 mt-8">Or start from an idea</p>
            <ul className="mx-auto flex max-w-[560px] flex-wrap justify-center gap-2">
              {["A long weekend in Lisbon for two, food first", "A beach week with the kids in July", "Ten days by train through Austria and Bavaria"].map((idea) => (
                <li key={idea}><Link href={`/?idea=${encodeURIComponent(idea)}`} className="inline-flex min-h-11 items-center rounded-full border border-line-strong bg-surface px-4 py-2 text-[13.5px] font-medium text-ink-2 hover:border-ink hover:text-ink">{idea}</Link></li>
              ))}
            </ul>
          </div>
        ) : null}
        {state.kind === "ready" && state.trips.length > 0 ? (
          <div className="grid gap-5 sm:grid-cols-2 desk:grid-cols-3" data-testid="trips-grid">{state.trips.map((t) => <TripCard key={t.id} trip={t} extra={state.extras[t.id]} />)}</div>
        ) : null}
        {state.kind === "ready" && state.trips.length > 0 ? <WithFriends /> : null}
      </main>
    </div>
  );
}
