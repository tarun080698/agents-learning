"use client";

import { OFFLINE_CACHE } from "./constants";
import { loadedUrls, manifestKey, staticUrlsIn, tripUrls, unneeded } from "./urls";

/*
 * Saving a dossier for offline use. The page does the saving (it knows which scripts it runs on); the service worker
 * at /sw.js only serves the saved copy when the network is gone. Everything stays on this device, in one cache that
 * is cleared on sign-out.
 */

export interface OfflineCopy {
  tripId: string;
  savedAt: string;
  urls: string[];
}

export const offlineSupported = (): boolean =>
  typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator && "caches" in window;

let registering: Promise<ServiceWorkerRegistration | null> | null = null;

/** Registers the worker once per page. Safe to call often. */
export function ensureWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!offlineSupported()) return Promise.resolve(null);
  registering ??= navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => null);
  return registering;
}

async function readManifest(cache: Cache, tripId: string): Promise<OfflineCopy | null> {
  const res = await cache.match(manifestKey(tripId));
  if (!res) return null;
  try {
    return (await res.json()) as OfflineCopy;
  } catch {
    return null;
  }
}

/** The saved copy of this trip, if there is one. */
export async function savedCopy(tripId: string): Promise<OfflineCopy | null> {
  if (!offlineSupported()) return null;
  const cache = await caches.open(OFFLINE_CACHE);
  return readManifest(cache, tripId);
}

async function fetchOk(url: string): Promise<Response> {
  const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
  // A redirect means the session ran out and this is the sign-in page: never keep that as the trip.
  if (!res.ok || res.redirected) throw new Error(res.status === 401 || res.redirected ? "signed_out" : `status_${res.status}`);
  return res;
}

/**
 * Saves (or refreshes) the dossier for offline use: the page, its data, the build files it runs on and our own photos.
 * The data is fetched first, so a failed save leaves any earlier copy untouched.
 */
export async function saveTrip(tripId: string): Promise<OfflineCopy> {
  if (!offlineSupported()) throw new Error("unsupported");
  await ensureWorker();
  const { page, data } = tripUrls(tripId);
  const [pageRes, ...dataRes] = await Promise.all([fetchOk(page), ...data.map(fetchOk)]);
  const html = await pageRes.clone().text();
  const shell = staticUrlsIn(html);
  const statics = [...new Set([...shell, ...loadedUrls(performance.getEntriesByType("resource"), location.origin)])];

  const cache = await caches.open(OFFLINE_CACHE);
  // Build files are named by their content, so one already kept never needs fetching again.
  const missing: string[] = [];
  for (const u of statics) if (!(await cache.match(u, { ignoreVary: true }))) missing.push(u);
  const fetched = await Promise.all(missing.map(async (u) => {
    try {
      const res = await fetch(u, { credentials: "same-origin" });
      return res.ok ? ([u, res] as const) : null;
    } catch {
      return null;
    }
  }));
  // The page cannot start without the files its HTML names; a photo that did not come is only a gap.
  const failed = new Set(missing.filter((_, i) => !fetched[i]));
  if (shell.some((u) => failed.has(u))) throw new Error("incomplete");
  for (const f of fetched) if (f) await cache.put(f[0], f[1]);
  await cache.put(page, pageRes);
  for (const [i, res] of dataRes.entries()) await cache.put(data[i]!, res);

  const copy: OfflineCopy = { tripId, savedAt: new Date().toISOString(), urls: [page, ...data, ...statics.filter((u) => !failed.has(u))] };
  await cache.put(manifestKey(tripId), new Response(JSON.stringify(copy), { headers: { "content-type": "application/json" } }));
  await prune(cache);
  return copy;
}

/** Removes this trip's saved copy, and any build file no other saved trip needs. */
export async function removeTrip(tripId: string): Promise<void> {
  if (!offlineSupported()) return;
  const cache = await caches.open(OFFLINE_CACHE);
  const copy = await readManifest(cache, tripId);
  const { page, data } = tripUrls(tripId);
  for (const u of [page, ...data, ...(copy?.urls.filter((u) => !u.startsWith("/_next/static/")) ?? [])]) await cache.delete(u, { ignoreVary: true });
  await cache.delete(manifestKey(tripId));
  await prune(cache);
}

async function prune(cache: Cache): Promise<void> {
  const keys = (await cache.keys()).map((r) => new URL(r.url));
  const keep: string[] = [];
  for (const k of keys) {
    if (!k.pathname.startsWith("/__offline/trips/")) continue;
    const copy = await readManifest(cache, k.pathname.slice("/__offline/trips/".length));
    if (copy) keep.push(...copy.urls);
  }
  for (const u of unneeded(keys.map((k) => k.pathname + k.search), keep)) await cache.delete(u, { ignoreVary: true });
}

/** Clears every saved trip from this device: on sign-out, so the next person on this browser sees none of them. */
export async function clearOffline(): Promise<void> {
  if (typeof window === "undefined" || !("caches" in window)) return;
  try {
    await caches.delete(OFFLINE_CACHE);
  } catch {
    // Nothing saved, or storage is blocked: either way nothing is left to clear.
  }
}
