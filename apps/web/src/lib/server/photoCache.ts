import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface PhotoBytes { bytes: Uint8Array; contentType: string }

/**
 * A short-lived copy of fetched place photos on local disk, so that a second browser (or a cleared cache, or
 * every test run) does not pay the photo provider again for the same picture. Browsers keep photos for a year
 * through cache-control; this covers the gap before the first browser has them.
 * PHOTO_CACHE_TTL_HOURS=0 turns it off; PHOTO_CACHE_DIR moves it; PHOTO_FETCH=off serves cached photos only.
 */
const TTL_MS = Math.max(0, Number(process.env.PHOTO_CACHE_TTL_HOURS ?? 24) || 0) * 3_600_000;
const DIR = process.env.PHOTO_CACHE_DIR || path.join(os.tmpdir(), "trip-studio-photo-cache");
const MAX_BYTES = 6 * 1024 * 1024;

const holder = globalThis as typeof globalThis & { __photoFlights?: Map<string, Promise<PhotoBytes>> };
const flights = (holder.__photoFlights ??= new Map());

function fileFor(key: string): string {
  return path.join(DIR, createHash("sha256").update(key).digest("hex"));
}

async function read(key: string): Promise<PhotoBytes | null> {
  if (TTL_MS === 0) return null;
  try {
    const file = fileFor(key);
    const info = await stat(file);
    if (Date.now() - info.mtimeMs > TTL_MS) return null;
    const [bytes, type] = await Promise.all([readFile(file), readFile(`${file}.type`, "utf8")]);
    if (!type.startsWith("image/") || bytes.length === 0) return null;
    return { bytes: new Uint8Array(bytes), contentType: type };
  } catch {
    return null;
  }
}

async function write(key: string, photo: PhotoBytes): Promise<void> {
  if (TTL_MS === 0 || photo.bytes.length === 0 || photo.bytes.length > MAX_BYTES) return;
  try {
    await mkdir(DIR, { recursive: true });
    const file = fileFor(key);
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, photo.bytes);
    await rename(tmp, file); // atomic: a reader never sees half a picture
    await writeFile(`${file}.type`, photo.contentType);
  } catch {
    /* a cache that cannot be written is only a slower photo */
  }
}

/** Returns the photo from disk when it is fresh, otherwise fetches it once (concurrent requests share the fetch). */
export async function cachedPhoto(ref: string, w: number, fetcher: () => Promise<PhotoBytes>): Promise<PhotoBytes & { cached: boolean }> {
  const key = `${ref}|${w}`;
  const hit = await read(key);
  if (hit) return { ...hit, cached: true };
  // PHOTO_FETCH=off: serve what is already on disk and never call the photo provider (test stacks; a photo that is
  // not cached answers "unavailable" and the page shows its designed placeholder).
  if (process.env.PHOTO_FETCH === "off") throw new Error("photo fetching is switched off");
  let flight = flights.get(key);
  if (!flight) {
    flight = fetcher().finally(() => flights.delete(key));
    flights.set(key, flight);
  }
  const photo = await flight;
  if (photo.contentType.startsWith("image/")) void write(key, photo);
  return { ...photo, cached: false };
}
