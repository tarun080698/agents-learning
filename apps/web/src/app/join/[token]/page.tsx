import { invitePreview } from "@trip/social";
import type { Metadata } from "next";
import { softly } from "@/lib/social/server";
import { getSessionUser } from "@/lib/supabase/server";
import { JoinView } from "./JoinView";

export const dynamic = "force-dynamic";

type P = { params: Promise<{ token: string }> };

const load = (token: string) => softly("invite preview", (db) => invitePreview(db, token));

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const { token } = await params;
  const p = await load(token);
  const title = p ? `Join ${p.title}` : "Trip invite";
  const by = p?.organizer?.name ?? null;
  return {
    title,
    description: p ? `${by ? `${by} is planning ${p.title}` : p.title} on Trip Studio. Join to see the plan and vote on what is still open.` : undefined,
    robots: { index: false, follow: false },
    openGraph: { title, description: by ? `${by} invited you to plan this trip together.` : undefined },
  };
}

export default async function Page({ params }: P) {
  const { token } = await params;
  const [preview, user] = await Promise.all([load(token), getSessionUser().catch(() => null)]);
  return <JoinView token={token} preview={preview} signedIn={user != null} guest={user?.isGuest ?? false} />;
}
