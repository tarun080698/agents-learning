import type { Dossier, PostDetail } from "@trip/protocol";
import { moreLikeThis, postForShareToken } from "@trip/social";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { cache } from "react";
import { PublicTrip, SharedPlan } from "@/components/social/TripPage";
import { Logo } from "@/components/ui/Logo";
import { getEngine } from "@/lib/server/engine";
import { plural } from "@/lib/format";
import { VERIFIED, perPerson, travelersText } from "@/lib/social/format";
import { softly, viewer } from "@/lib/social/server";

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

const loadPost = cache(async (token: string, viewerId: string | null): Promise<PostDetail | null> => {
  if (!token || token.length > 200) return null;
  return softly("post", (db) => postForShareToken(db, token, viewerId));
});

/** Social cards need absolute links; build them from the host the visitor used. */
async function origin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:4100";
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() || (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  const me = await viewer();
  const [dossier, post] = await Promise.all([load(token), loadPost(token, me.user?.id ?? null)]);
  if (!dossier && !post) return { title: "Shared trip" };
  const base = await origin();
  if (post) {
    const s = post.summary;
    const pp = perPerson(s);
    const line = [plural(s.nights, "night"), travelersText(s), pp ? `${pp} per person` : null, post.verified !== "planned" ? VERIFIED[post.verified].label : null].filter(Boolean).join(" · ");
    const description = `${line}. ${post.caption ? post.caption.slice(0, 140) : `A trip by ${post.author.name}. Copy it and make it yours.`}`;
    const title = `${s.title} · by ${post.author.name}`;
    return {
      title, description,
      // The preview image is opengraph-image.tsx beside this page (the trip card, over the cover photo when there is one).
      openGraph: { title, description, type: "article", url: `${base}/share/${encodeURIComponent(token)}`, siteName: "Trip Studio" },
      twitter: { card: "summary_large_image", title, description },
      robots: post.status === "published" && !post.demo ? undefined : { index: false },
    };
  }
  const d = dossier!;
  const description = `A ${d.days.length}-day plan, shared from Trip Studio. Copy it and make it yours.`;
  return { title: d.title, description, openGraph: { title: d.title, description, siteName: "Trip Studio", type: "article" }, robots: { index: false } };
}

/** Public and read-only: the share token is the only credential. */
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const me = await viewer();
  const [dossier, post] = await Promise.all([load(token), loadPost(token, me.user?.id ?? null)]);
  if (post) {
    const more = (await softly("more", (db) => moreLikeThis(db, post.id, me.user?.id ?? null, 6))) ?? [];
    return <PublicTrip post={post} dossier={dossier} signedIn={Boolean(me.user)} viewerAirport={me.homeAirport} more={more} />;
  }
  if (!dossier) {
    return (
      <div className="grid min-h-dvh place-items-center px-6 text-center" data-testid="share-missing">
        <div className="max-w-sm">
          <Logo className="mb-6" />
          <h1 className="display text-[36px]">This link does not lead anywhere</h1>
          <p className="mt-2 text-ink-2">The trip may have been unshared, or the link is incomplete.</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Link href="/timeline" className="tap inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">See trips people took</Link>
            <Link href="/" className="tap inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[14px] font-semibold">Plan your own</Link>
          </div>
        </div>
      </div>
    );
  }
  return <SharedPlan dossier={dossier} shareToken={token} signedIn={Boolean(me.user)} viewerAirport={me.homeAirport} />;
}
