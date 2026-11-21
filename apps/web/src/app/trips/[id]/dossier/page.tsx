import type { Metadata } from "next";
import { Suspense } from "react";
import { TripDossier } from "./TripDossier";

export const metadata: Metadata = { title: "Dossier" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense>
      <TripDossier tripId={id} />
    </Suspense>
  );
}
