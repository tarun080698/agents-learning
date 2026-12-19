import type { Dossier } from "@trip/protocol";
import { headers } from "next/headers";
import { cache } from "react";
import { getEngine } from "@/lib/server/engine";

/* Server-side loads shared by the book page and its print-mode pages. */

export const loadDossier = cache(async (token: string): Promise<Dossier | null> => {
  try {
    const { engine, db } = getEngine();
    return await engine.getSharedDossier(db, { shareToken: token });
  } catch {
    return null;
  }
});

export async function origin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:4100";
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() || (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}
