import type { Metadata } from "next";
import { Storyboard } from "@/components/dossier/Storyboard";
import { buildBostonDossier } from "@/fixtures/boston";
import { buildSharedDossierFixture } from "@/fixtures/dossier";

export const metadata: Metadata = { title: "Share fixture" };

export default async function Page({ searchParams }: { searchParams: Promise<{ map?: string; currency?: string; trip?: string }> }) {
  const sp = await searchParams;
  return <Storyboard dossier={buildSharedDossierFixture(typeof sp.currency === "string" ? sp.currency : null, sp.trip === "boston" ? buildBostonDossier() : null)} mapMode={sp.map === "static" ? "static" : "auto"} />;
}
