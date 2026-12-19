import { SocialError, downloadObject } from "@trip/social";
import type { NextResponse } from "next/server";
import { fail } from "./http";

/* Shared by the media routes: multipart reading and file streaming. Auth and refusals come from ./social. */

/** Next's proxy buffers request bodies up to this size by default and cuts longer ones short. */
const PROXY_BODY_LIMIT = 10 * 1024 * 1024;
/** Room for the multipart boundaries and the small text fields next to the file. */
const MULTIPART_SLACK = 64 * 1024;

/** The `file` field of a multipart upload, refused early (from Content-Length) when it is plainly too large. */
export async function readUpload(request: Request, maxBytes: number, tooLarge: string): Promise<{ file: File; form: FormData }> {
  const declared = Number(request.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes + MULTIPART_SLACK) throw new SocialError("too_large", tooLarge, 413);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    if (Number.isFinite(declared) && declared > PROXY_BODY_LIMIT) throw new SocialError("too_large", "Files over 10 MB cannot be uploaded yet.", 413);
    throw new SocialError("bad_upload", "Send the file as multipart form data, in a field named file.", 400);
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw new SocialError("no_file", "Choose a photo or clip to upload.", 400);
  if (file.size === 0) throw new SocialError("empty", "That file is empty.", 400);
  if (file.size > maxBytes) throw new SocialError("too_large", tooLarge, 413);
  return { file, form };
}

export function textField(form: FormData, name: string): string | null {
  const v = form.get(name);
  return typeof v === "string" ? v : null;
}

export function intField(form: FormData, name: string): number | null {
  const v = textField(form, name)?.trim();
  if (!v) return null;
  if (!/^\d{1,4}$/.test(v)) throw new SocialError("invalid", `${name} has to be a whole number.`, 400);
  return Number(v);
}

export const mediaNotFound = (): NextResponse => fail(404, "That photo or clip is not available.");

/**
 * Streams a stored file with the type we sniffed at upload (never the store's), Range passed through for seeking.
 * The sandbox CSP and nosniff keep a user file from ever running as a page on our origin.
 */
export async function serveObject(request: Request, path: string, mime: string, cacheControl: string): Promise<Response> {
  const obj = await downloadObject(path, {
    range: request.headers.get("range"),
    ifNoneMatch: request.headers.get("if-none-match"),
    ifRange: request.headers.get("if-range"),
  });
  if (!obj) return mediaNotFound();
  const headers = new Headers({
    "content-type": mime,
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
    "content-disposition": "inline",
    "content-security-policy": "sandbox",
    "accept-ranges": "bytes",
  });
  for (const [k, v] of Object.entries(obj.headers)) headers.set(k, v);
  return new Response(obj.body, { status: obj.status, headers });
}
