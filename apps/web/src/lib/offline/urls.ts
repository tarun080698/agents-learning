/*
 * Which addresses a saved dossier needs, worked out from the page itself. Pure, so it can be tested without a browser.
 */

/** The dossier page, then its two data routes: the order the page loads them in. */
export function tripUrls(tripId: string): { page: string; data: string[] } {
  return { page: `/trips/${tripId}/dossier`, data: [`/api/trips/${tripId}/dossier`, `/api/trips/${tripId}/view`] };
}

/** Where the list of what was saved for one trip is kept, inside the same cache. */
export const manifestKey = (tripId: string): string => `/__offline/trips/${tripId}`;

const STATIC_IN_HTML = /\/_next\/static\/[^"'\s)\\<>]+/g;

/** Every build file (script, stylesheet, font) a page's HTML points at, without duplicates, in order. */
export function staticUrlsIn(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(STATIC_IN_HTML)) out.add(m[0].replace(/&amp;/g, "&"));
  return [...out];
}

/**
 * Same-site files this page has loaded so far: build files (including scripts loaded later, like the map) and photos
 * served by our own routes. Third-party photos are not kept: they belong to someone else and would not be served.
 */
export function loadedUrls(entries: readonly { name: string; initiatorType?: string }[], origin: string): string[] {
  const out = new Set<string>();
  for (const e of entries) {
    let u: URL;
    try { u = new URL(e.name); } catch { continue; }
    if (u.origin !== origin) continue;
    if (u.pathname.startsWith("/_next/static/")) out.add(u.pathname + u.search);
    else if (e.initiatorType === "img" && u.pathname.startsWith("/api/") && !u.pathname.startsWith("/api/trips/")) out.add(u.pathname + u.search);
  }
  return [...out];
}

/** The build files no saved trip still needs, given what every saved trip listed. */
export function unneeded(cached: readonly string[], keep: readonly string[]): string[] {
  const k = new Set(keep);
  return cached.filter((u) => u.startsWith("/_next/static/") && !k.has(u));
}
