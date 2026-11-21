import { NextResponse } from "next/server";
import { fetchPlacePhoto } from "@/lib/server/engine";
import { cachedPhoto } from "@/lib/server/photoCache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Image proxy for place photos, so the browser never talks to the photo provider or sees a key. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const ref = url.searchParams.get("ref");
  const w = Math.min(1600, Math.max(64, Math.round(Number(url.searchParams.get("w") ?? 800)) || 800));
  if (!ref || ref.length > 1024) return new NextResponse("Missing photo reference", { status: 400 });
  try {
    const { bytes, contentType, cached } = await cachedPhoto(ref, w, () => fetchPlacePhoto(ref, w));
    if (!contentType.startsWith("image/")) return new NextResponse("Not an image", { status: 502 });
    return new NextResponse(Buffer.from(bytes), {
      status: 200,
      headers: {
        "content-type": contentType,
        "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable",
        "x-content-type-options": "nosniff",
        "x-photo-cache": cached ? "hit" : "miss",
      },
    });
  } catch {
    return new NextResponse("Photo unavailable", { status: 404, headers: { "cache-control": "public, max-age=60" } });
  }
}
