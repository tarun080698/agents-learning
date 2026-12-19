import { downloadObject, mediaForServe } from "@trip/social";
import { fetchPlacePhoto } from "@/lib/server/engine";
import { cachedPhoto } from "@/lib/server/photoCache";
import { socialDb } from "@/lib/social/server";
import { photoSource, sniffImage } from "./source";

/*
 * A card's cover photo as a data URL, read on the server the same way the app serves it. Only our own two photo
 * sources are read: place photos (/api/photo, through the same disk cache) and post media (/api/media/<id>, only
 * when the post is live). Anything else (an embed thumbnail on another host) is skipped: the card falls back to
 * its paper layout rather than fetch a URL someone else chose.
 */

const MAX_BYTES = 6 * 1024 * 1024;
const TIMEOUT_MS = 4_000;

async function readCapped(body: ReadableStream<Uint8Array>): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) { await reader.cancel().catch(() => undefined); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function bytesOf(src: NonNullable<ReturnType<typeof photoSource>>): Promise<Uint8Array | null> {
  if (src.kind === "place") {
    const p = await cachedPhoto(src.ref, src.w, () => fetchPlacePhoto(src.ref, src.w));
    return p.bytes.length <= MAX_BYTES ? p.bytes : null;
  }
  const found = await mediaForServe(socialDb(), src.id, null);
  if (!found || !found.visible || found.kind !== "image") return null;
  const obj = await downloadObject(found.path);
  return obj?.body && obj.status === 200 ? readCapped(obj.body) : null;
}

/** The cover as a data URL, or null (not ours, not an image the renderer reads, too big, too slow, or gone). */
export async function photoDataUrl(cover: string | null | undefined): Promise<string | null> {
  const src = photoSource(cover);
  if (!src) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const bytes = await Promise.race([
      bytesOf(src),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), TIMEOUT_MS); }),
    ]);
    const type = bytes ? sniffImage(bytes) : null;
    return bytes && type ? `data:${type};base64,${Buffer.from(bytes).toString("base64")}` : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
