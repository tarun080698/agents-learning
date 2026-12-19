import { randomUUID } from "node:crypto";
import { SocialError, isUuid } from "./db";

/*
 * Supabase Storage over REST with the service role key (server only). The bucket is private: the app checks who may
 * see a file and streams it, so the key never leaves the server and is never part of an error or a log line.
 */

export const MEDIA_BUCKET = "post-media";
/** Print-ready book PDFs (private; the printer fetches them through short-lived signed URLs). */
export const PRINT_BUCKET = "print-files";

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
};
const MIME_BY_EXT: Record<string, string> = Object.fromEntries(Object.entries(EXT_BY_MIME).map(([m, e]) => [e, m]));

/** Every path we write or read: a fixed prefix, an owner UUID, a random UUID and a known extension. */
const PATH = /^(posts|avatars)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|mp4|mov|webm)$/;
export const isMediaPath = (p: unknown): p is string => typeof p === "string" && PATH.test(p);

/** The content type for a stored path, from its extension (we chose the extension from the sniffed type). */
export const mimeForPath = (path: string): string => MIME_BY_EXT[path.slice(path.lastIndexOf(".") + 1)] ?? "application/octet-stream";

function extensionFor(mime: string): string {
  const ext = EXT_BY_MIME[mime];
  if (!ext) throw new SocialError("unsupported_type", "That file type cannot be stored.", 415);
  return ext;
}

export function postMediaPath(postId: string, mime: string): string {
  if (!isUuid(postId)) throw new SocialError("not_found", "That post does not exist.", 404);
  return `posts/${postId.toLowerCase()}/${randomUUID()}.${extensionFor(mime)}`;
}

export function avatarMediaPath(userId: string, mime: string): string {
  if (!isUuid(userId)) throw new SocialError("not_found", "That profile does not exist.", 404);
  return `avatars/${userId.toLowerCase()}/${randomUUID()}.${extensionFor(mime)}`;
}

interface StorageConfig { base: string; key: string }

function config(): StorageConfig {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!base || !key) throw new SocialError("storage_unavailable", "Photo uploads are not set up on this server yet.", 503);
  return { base, key };
}

const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");
const objectUrl = (c: StorageConfig, path: string, bucket = MEDIA_BUCKET): string => `${c.base}/storage/v1/object/${bucket}/${encodePath(path)}`;
const authHeaders = (c: StorageConfig): Record<string, string> => ({ authorization: `Bearer ${c.key}`, apikey: c.key });

export interface StorageOptions { fetch?: typeof fetch }

/** Stores a new object. Never overwrites: every path carries a fresh UUID, so a clash is a fault. */
export async function uploadObject(path: string, bytes: Uint8Array, mime: string, o: StorageOptions = {}): Promise<void> {
  if (!isMediaPath(path)) throw new SocialError("bad_path", "That file could not be saved.", 500);
  const c = config();
  const res = await (o.fetch ?? fetch)(objectUrl(c, path), {
    method: "POST",
    headers: { ...authHeaders(c), "content-type": mime, "x-upsert": "false" },
    body: bytes as Uint8Array<ArrayBuffer>,
  });
  await res.body?.cancel().catch(() => undefined);
  if (res.ok) return;
  if (res.status === 413) throw new SocialError("too_large", "That file is too large to store.", 413);
  throw new SocialError("storage_failed", "Your file could not be saved. Try again in a moment.", 502);
}

export interface StoredObject {
  status: number;
  /** Only the headers a ranged or conditional download needs: length, range, validators. */
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
}

export interface DownloadOptions extends StorageOptions {
  range?: string | null;
  ifNoneMatch?: string | null;
  ifRange?: string | null;
}

const RANGE = /^bytes=\d*-\d*(?:,\s*\d*-\d*){0,4}$/;
const PASS_HEADERS = ["content-length", "content-range", "etag", "last-modified"];

/** Streams an object, passing a Range through so video seeking works. Null when it does not exist. */
export async function downloadObject(path: string, o: DownloadOptions = {}): Promise<StoredObject | null> {
  if (!isMediaPath(path)) return null;
  const c = config();
  const headers: Record<string, string> = authHeaders(c);
  if (o.range && RANGE.test(o.range.trim())) headers.range = o.range.trim();
  if (o.ifNoneMatch && o.ifNoneMatch.length <= 200) headers["if-none-match"] = o.ifNoneMatch;
  if (o.ifRange && o.ifRange.length <= 200) headers["if-range"] = o.ifRange;
  const res = await (o.fetch ?? fetch)(objectUrl(c, path), { headers });
  // Older storage versions answer a missing object with 400 rather than 404.
  if (res.status === 404 || res.status === 400) { await res.body?.cancel().catch(() => undefined); return null; }
  const out: Record<string, string> = {};
  for (const h of PASS_HEADERS) { const v = res.headers.get(h); if (v) out[h] = v; }
  if (res.status === 304 || res.status === 416) { await res.body?.cancel().catch(() => undefined); return { status: res.status, headers: out, body: null }; }
  if (!res.ok) { await res.body?.cancel().catch(() => undefined); throw new SocialError("storage_failed", "That file could not be loaded.", 502); }
  return { status: res.status, headers: out, body: res.body };
}

/** Deletes objects (paths that are not ours are ignored). Storage takes up to 1000 per call. */
export async function deleteObjects(paths: readonly string[], o: StorageOptions = {}): Promise<void> {
  const list = [...new Set(paths.filter(isMediaPath))];
  if (list.length === 0) return;
  const c = config();
  for (let i = 0; i < list.length; i += 1000) {
    const res = await (o.fetch ?? fetch)(`${c.base}/storage/v1/object/${MEDIA_BUCKET}`, {
      method: "DELETE",
      headers: { ...authHeaders(c), "content-type": "application/json" },
      body: JSON.stringify({ prefixes: list.slice(i, i + 1000) }),
    });
    await res.body?.cancel().catch(() => undefined);
    if (!res.ok) throw new SocialError("storage_failed", "Some files could not be deleted.", 502);
  }
}

/* ------------------------------------------------------------------ */
/* Print files                                                          */
/* ------------------------------------------------------------------ */

const PRINT_PATH = /^orders\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(interior|cover)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/;
export const isPrintPath = (p: unknown): p is string => typeof p === "string" && PRINT_PATH.test(p);

export function printFilePath(orderId: string, part: "interior" | "cover"): string {
  if (!isUuid(orderId)) throw new SocialError("not_found", "That order does not exist.", 404);
  return `orders/${orderId.toLowerCase()}/${part}-${randomUUID()}.pdf`;
}

/** Stores a print-ready PDF (never overwriting: each render gets a new name). */
export async function uploadPrintFile(path: string, bytes: Uint8Array, o: StorageOptions = {}): Promise<void> {
  if (!isPrintPath(path)) throw new SocialError("bad_path", "That file could not be saved.", 500);
  const c = config();
  const res = await (o.fetch ?? fetch)(objectUrl(c, path, PRINT_BUCKET), {
    method: "POST",
    headers: { ...authHeaders(c), "content-type": "application/pdf", "x-upsert": "false" },
    body: bytes as Uint8Array<ArrayBuffer>,
  });
  await res.body?.cancel().catch(() => undefined);
  if (res.ok) return;
  if (res.status === 413) throw new SocialError("too_large", "The book is too large to send to the printer.", 413);
  throw new SocialError("storage_failed", "The print file could not be saved.", 502);
}

/**
 * A URL the printer can download a print file from without our keys, for `expiresInSec` (Lulu fetches the files
 * while it checks the job, which can take a while). The URL carries a token: never log it.
 */
export async function signedPrintUrl(path: string, expiresInSec = 7 * 24 * 3600, o: StorageOptions = {}): Promise<string> {
  if (!isPrintPath(path)) throw new SocialError("bad_path", "That file could not be found.", 500);
  const c = config();
  const res = await (o.fetch ?? fetch)(`${c.base}/storage/v1/object/sign/${PRINT_BUCKET}/${encodePath(path)}`, {
    method: "POST",
    headers: { ...authHeaders(c), "content-type": "application/json" },
    body: JSON.stringify({ expiresIn: Math.max(60, Math.min(Math.round(expiresInSec), 30 * 24 * 3600)) }),
  });
  const body = res.ok ? ((await res.json().catch(() => null)) as { signedURL?: unknown; signedUrl?: unknown } | null) : null;
  if (!res.ok) await res.body?.cancel().catch(() => undefined);
  const rel = typeof body?.signedURL === "string" ? body.signedURL : typeof body?.signedUrl === "string" ? body.signedUrl : null;
  if (!rel || !rel.startsWith("/")) throw new SocialError("storage_failed", "The print file could not be shared with the printer.", 502);
  // Storage answers with a path relative to /storage/v1.
  return `${c.base}/storage/v1${rel}`;
}

/** Deletes print files (paths that are not ours are ignored). */
export async function deletePrintFiles(paths: readonly string[], o: StorageOptions = {}): Promise<void> {
  const list = [...new Set(paths.filter(isPrintPath))];
  if (list.length === 0) return;
  const c = config();
  const res = await (o.fetch ?? fetch)(`${c.base}/storage/v1/object/${PRINT_BUCKET}`, {
    method: "DELETE",
    headers: { ...authHeaders(c), "content-type": "application/json" },
    body: JSON.stringify({ prefixes: list }),
  });
  await res.body?.cancel().catch(() => undefined);
  if (!res.ok) throw new SocialError("storage_failed", "Some print files could not be deleted.", 502);
}
