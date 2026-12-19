import * as social from "@trip/social";
import { headers } from "next/headers";
import { getEngine } from "@/lib/server/engine";
import { getSessionUser, type SessionUser } from "@/lib/supabase/server";

/** The social package's database handle (the engine's pool: one process, one pool). */
export function socialDb(): social.Db {
  return getEngine().db as unknown as social.Db;
}

/** Runs a read and answers null when the social tables or the engine are not there (a page still renders without them). */
export async function softly<T>(what: string, run: (db: social.Db) => Promise<T>): Promise<T | null> {
  try {
    return await run(socialDb());
  } catch (err) {
    console.error(`[social] ${what}:`, err instanceof Error ? err.message : "failed");
    return null;
  }
}

export interface Viewer { user: SessionUser | null; homeAirport: string | null; handle: string | null }

/** Who is looking, and (with a profile) their home airport and handle. */
export async function viewer(): Promise<Viewer> {
  const user = await getSessionUser();
  if (!user || user.isGuest) return { user, homeAirport: null, handle: null };
  const row = await softly("profile", (db) => social.profileRow(db, user.id));
  return { user, homeAirport: row?.home_airport ?? null, handle: row?.handle ?? null };
}

/** Absolute links for social cards and structured data, built from the host the visitor used. */
export async function siteOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:4100";
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() || (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

/** JSON-LD for a list of trips. User text goes inside a script tag, so "<" is escaped and nothing can close it early. */
export function tripListLd(base: string, name: string, items: { shareToken: string; summary: { title: string } }[]): string {
  const data = {
    "@context": "https://schema.org", "@type": "ItemList", name,
    itemListElement: items.filter((i) => i.shareToken).map((i, n) => ({ "@type": "ListItem", position: n + 1, url: `${base}/share/${encodeURIComponent(i.shareToken)}`, name: i.summary.title })),
  };
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
