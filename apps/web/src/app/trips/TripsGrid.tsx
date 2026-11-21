"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { TripCard } from "@/components/home/TripCard";
import { useTrips } from "@/lib/useTrips";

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
        {state.kind === "ready" && state.trips.length === 0 ? (
          <div className="rounded-[26px] border border-dashed border-line-strong p-12 text-center">
            <p className="font-display text-[34px]">Nothing planned yet</p>
            <p className="mx-auto mt-2 max-w-sm text-ink-2">One sentence is enough to start. The first draft takes about a minute.</p>
            <Link href="/" className="mt-5 inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14.5px] font-semibold text-paper">Plan your first trip</Link>
          </div>
        ) : null}
        {state.kind === "ready" && state.trips.length > 0 ? (
          <div className="grid gap-5 sm:grid-cols-2 desk:grid-cols-3" data-testid="trips-grid">{state.trips.map((t) => <TripCard key={t.id} trip={t} />)}</div>
        ) : null}
      </main>
    </div>
  );
}
