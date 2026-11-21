import type { Metadata } from "next";
import { Suspense } from "react";
import { DossierView } from "@/components/dossier/DossierView";
import { buildDossierFixture } from "@/fixtures/dossier";

export const metadata: Metadata = { title: "Dossier fixture" };

export default async function Page({ searchParams }: { searchParams: Promise<{ map?: string; currency?: string }> }) {
  const sp = await searchParams;
  return (
    <Suspense>
      <DossierView dossier={buildDossierFixture(typeof sp.currency === "string" ? sp.currency : null)} backHref="/dev/studio?state=done" icsHref={null} sharePath="/dev/share" mapMode={sp.map === "static" ? "static" : "auto"} />
    </Suspense>
  );
}
