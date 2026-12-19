import { randomBytes } from "node:crypto";
import { disconnectInstagram, igImportEnabled, instagramAuthorizeUrl } from "@trip/social";
import { NextResponse, type NextRequest } from "next/server";
import { json } from "@/lib/server/http";
import { backTo, igOff, instagramRedirectUri, publicOrigin, safeNext, setStateCookie } from "@/lib/server/instagram";
import { socialFail, withMember } from "@/lib/server/social";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Starts connecting an Instagram Business or Creator account: off to Instagram's consent screen. `?next=` is where to land after. */
export async function GET(request: NextRequest) {
  if (!igImportEnabled()) return igOff();
  const next = safeNext(request.nextUrl.searchParams.get("next"));
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(`${request.nextUrl.pathname}${request.nextUrl.search}`)}`, publicOrigin(request)), 303);
  if (user.isGuest) return backTo(request, next, "guest");
  try {
    const state = randomBytes(24).toString("base64url");
    const res = NextResponse.redirect(instagramAuthorizeUrl({ redirectUri: instagramRedirectUri(request), state }), 303);
    setStateCookie(res, request, { state, next, uid: user.id });
    return res;
  } catch (err) {
    return socialFail(err);
  }
}

/** Disconnects: our sealed token is deleted. The traveler can also remove the app from Instagram's settings. */
export async function DELETE() {
  if (!igImportEnabled()) return igOff();
  return withMember(async ({ db, user }) => json({ connected: false, removed: await disconnectInstagram(db, user.id) }));
}
