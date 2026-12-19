import { NextResponse } from "next/server";
import { embedThumbFor, refreshEmbedThumb, thumbHostAllowed } from "@trip/social";
import { getEngine } from "@/lib/server/engine";
import { mediaNotFound } from "@/lib/server/media";
import { getSessionUser } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 2 * 1024 * 1024;

/**
 * An embed's thumbnail, fetched by our server so the reader's browser contacts Instagram, TikTok or YouTube only
 * after they tap to play. Only the providers' image hosts, only images, at most 2 MB, no redirects followed.
 * Instagram and TikTok thumbnail URLs expire: a 403 or 404 asks oEmbed for a fresh one (at most hourly per item)
 * and tries once more. The printed book loads its embed pictures through here too.
 */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const { db } = getEngine();
    let found = await embedThumbFor(db, id, null);
    if (!found) {
      const user = await getSessionUser();
      if (user) found = await embedThumbFor(db, id, user.id);
    }
    if (!found || !thumbHostAllowed(found.url)) return mediaNotFound();
    const load = (url: string) => fetch(url, { redirect: "error", signal: AbortSignal.timeout(4000), headers: { accept: "image/*" } });
    let res = await load(found.url);
    if (res.status === 403 || res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      const fresh = await refreshEmbedThumb(db, id).catch(() => null);
      if (fresh && thumbHostAllowed(fresh)) res = await load(fresh);
    }
    const type = res.headers.get("content-type") ?? "";
    const length = Number(res.headers.get("content-length") ?? 0);
    if (!res.ok || !/^image\/(jpeg|png|webp)$/i.test(type.split(";")[0]!.trim()) || length > MAX_BYTES) return mediaNotFound();
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > MAX_BYTES) return mediaNotFound();
    return new NextResponse(bytes, {
      headers: {
        "content-type": type,
        "cache-control": found.visible ? "public, max-age=86400" : "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return mediaNotFound();
  }
}
