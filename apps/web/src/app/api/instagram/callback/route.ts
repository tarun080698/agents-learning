import { timingSafeEqual } from "node:crypto";
import { SocialError, exchangeInstagramCode, igImportEnabled, instagramProfile, saveInstagramConnection } from "@trip/social";
import type { NextRequest } from "next/server";
import { getEngine } from "@/lib/server/engine";
import { backTo, igOff, instagramRedirectUri, readStateCookie } from "@/lib/server/instagram";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Instagram sends the traveler back here. The state must match the sealed cookie set by /connect for this same
 * signed-in user; the code becomes a long-lived token, stored sealed. Every outcome lands back on `next`.
 */
export async function GET(request: NextRequest) {
  if (!igImportEnabled()) return igOff();
  const saved = readStateCookie(request);
  const q = request.nextUrl.searchParams;
  const next = saved?.next ?? "/";
  if (!saved) return backTo(request, next, "error");
  if (q.get("error")) return backTo(request, next, "denied");
  const code = q.get("code");
  if (!code || !same(q.get("state") ?? "", saved.state)) return backTo(request, next, "error");
  const user = await getSessionUser();
  if (!user || user.isGuest || user.id !== saved.uid) return backTo(request, next, "error");
  try {
    const { db } = getEngine();
    const token = await exchangeInstagramCode(code, instagramRedirectUri(request));
    const profile = await instagramProfile(token.token);
    await saveInstagramConnection(db, user.id, token, profile);
    return backTo(request, next, "connected");
  } catch (err) {
    console.error("[instagram] connect failed:", err instanceof SocialError ? err.code : "unexpected");
    return backTo(request, next, "error");
  }
}
