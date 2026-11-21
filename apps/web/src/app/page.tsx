import { getUserId } from "@/lib/supabase/server";
import { Home } from "./Home";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ prompt?: string; idea?: string }> }) {
  const [sp, userId] = await Promise.all([searchParams, getUserId()]);
  return <Home signedIn={Boolean(userId)} initialPrompt={typeof sp.prompt === "string" ? sp.prompt.slice(0, 2000) : null} initialIdea={typeof sp.idea === "string" ? sp.idea.slice(0, 2000) : null} />;
}
