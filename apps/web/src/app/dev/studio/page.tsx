import type { Metadata } from "next";
import { DevStudio } from "./DevStudio";

export const metadata: Metadata = { title: "Studio fixture" };

/** Fixture Studio: no auth, no engine. ?state=full|early|done, ?map=static to skip the live map, ?until=<cardId> to end the feed at one card, ?mock=0 to render as a real-agents trip (no "Demo data" badge), ?research=soft|hard to show the paused-research notice. */
export default async function Page({ searchParams }: { searchParams: Promise<{ state?: string; map?: string; until?: string; mock?: string; research?: string }> }) {
  const sp = await searchParams;
  const state = sp.state === "early" || sp.state === "done" ? sp.state : "full";
  return <DevStudio state={state} mapMode={sp.map === "static" ? "static" : "auto"} until={typeof sp.until === "string" ? sp.until : null} mock={sp.mock !== "0"} research={sp.research === "soft" || sp.research === "hard" ? sp.research : "ok"} />;
}
