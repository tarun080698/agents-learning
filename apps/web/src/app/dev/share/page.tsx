import type { Metadata } from "next";
import { Storyboard } from "@/components/dossier/Storyboard";
import { buildDossierFixture } from "@/fixtures/dossier";

export const metadata: Metadata = { title: "Share fixture" };

export default async function Page({ searchParams }: { searchParams: Promise<{ map?: string; currency?: string }> }) {
  const sp = await searchParams;
  return <Storyboard dossier={buildDossierFixture(typeof sp.currency === "string" ? sp.currency : null)} mapMode={sp.map === "static" ? "static" : "auto"} />;
}
