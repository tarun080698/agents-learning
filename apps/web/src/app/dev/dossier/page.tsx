import { TripStatus } from "@trip/protocol";
import type { Metadata } from "next";
import { Suspense } from "react";
import { DevDossier } from "./DevDossier";

export const metadata: Metadata = { title: "Dossier fixture" };

/**
 * Fixture dossier: no auth, no engine. ?tab=<id> opens a section (booking: one flight booked in full, one stay whose
 * confirmation does not match, one stay and one activity unbooked; updates: weather, a passed deadline, check-in, all
 * clear), ?status=booked|traveling|completed|archived shows the page in that state, ?map=static, ?currency=.
 * ?trip=boston is the weekend by train: stops with what you do there, dishes to try, "Getting around", "Train tickets".
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ map?: string; currency?: string; status?: string; trip?: string }> }) {
  const sp = await searchParams;
  const status = TripStatus.safeParse(sp.status);
  return (
    <Suspense>
      <DevDossier currency={typeof sp.currency === "string" ? sp.currency : null} mapMode={sp.map === "static" ? "static" : "auto"} status={status.success ? status.data : null} trip={sp.trip === "boston" ? "boston" : null} />
    </Suspense>
  );
}
