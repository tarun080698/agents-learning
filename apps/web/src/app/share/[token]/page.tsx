import type { Dossier } from "@trip/protocol";
import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { Storyboard } from "@/components/dossier/Storyboard";
import { Logo } from "@/components/ui/Logo";
import { getEngine } from "@/lib/server/engine";

export const dynamic = "force-dynamic";

const load = cache(async (token: string): Promise<Dossier | null> => {
  if (!token || token.length > 200) return null;
  try {
    const { engine, db } = getEngine();
    return await engine.getSharedDossier(db, { shareToken: token });
  } catch {
    return null;
  }
});

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  const dossier = await load(token);
  return dossier ? { title: dossier.title, description: `A ${dossier.days.length}-day plan, shared from Trip Studio.` } : { title: "Shared trip" };
}

/** Public and read-only: the share token is the only credential. */
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const dossier = await load(token);
  if (!dossier) {
    return (
      <div className="grid min-h-dvh place-items-center px-6 text-center" data-testid="share-missing">
        <div className="max-w-sm">
          <Logo className="mb-6" />
          <h1 className="display text-[36px]">This link does not lead anywhere</h1>
          <p className="mt-2 text-ink-2">The trip may have been unshared, or the link is incomplete.</p>
          <Link href="/" className="tap mt-5 inline-flex h-10 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Plan a trip of your own</Link>
        </div>
      </div>
    );
  }
  return <Storyboard dossier={dossier} />;
}
