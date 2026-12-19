/* Pure checks for cover photos (no server imports, so they are tested directly). */

/** The image type from its first bytes. The renderer reads JPEG, PNG and WebP; anything else is refused. */
export function sniffImage(b: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP") return "image/webp";
  return null;
}

/** Where a cover comes from, or null when it is not one of ours. Exported for the test. */
export function photoSource(src: string | null | undefined): { kind: "place"; ref: string; w: number } | { kind: "media"; id: string } | null {
  if (!src || src.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(src, "http://local.invalid");
  } catch {
    return null;
  }
  if (u.origin !== "http://local.invalid") return null; // absolute URLs point elsewhere
  if (u.pathname === "/api/photo") {
    const ref = u.searchParams.get("ref");
    if (!ref || ref.length > 1024) return null;
    // The width the post asked for, so the disk cache that already holds the feed's copy answers.
    const w = Math.min(1600, Math.max(64, Math.round(Number(u.searchParams.get("w") ?? 800)) || 800));
    return { kind: "place", ref, w };
  }
  const m = /^\/api\/media\/([0-9a-f-]{36})$/i.exec(u.pathname);
  return m ? { kind: "media", id: m[1]! } : null;
}
