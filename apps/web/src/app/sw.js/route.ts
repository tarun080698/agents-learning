import { OFFLINE_CACHE } from "@/lib/offline/constants";

/*
 * The service worker behind the offline dossier (Studio Plus). It never caches on its own: the page saves a trip
 * (its dossier page, data, scripts and same-site photos) into one cache, and the worker serves from that cache only
 * when the network is gone or too slow. Hashed build files come from the cache first; a saved page, its data and its
 * photos are network first. Every other request is left alone.
 */
const SCRIPT = `
const CACHE = ${JSON.stringify(OFFLINE_CACHE)};
const TRIP_DATA = /^\\/api\\/trips\\/[0-9a-f-]{36}\\/(dossier|view)$/;
const DOSSIER_PAGE = /^\\/trips\\/[0-9a-f-]{36}\\/dossier\\/?$/;
const SLOW_MS = 4000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("trip-offline-") && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname === "/sw.js") return;
  if (url.pathname.startsWith("/_next/static/")) { event.respondWith(staticFirst(req)); return; }
  // Only what a saved dossier needs goes through the worker; every other request is left to the browser.
  const wanted = (req.mode === "navigate" && DOSSIER_PAGE.test(url.pathname)) || TRIP_DATA.test(url.pathname) || req.destination === "image";
  if (wanted) event.respondWith(networkThenSaved(req, url));
});

async function staticFirst(req) {
  const hit = await caches.match(req, { cacheName: CACHE, ignoreVary: true });
  return hit || fetch(req);
}

async function savedCopy(req, url) {
  const cache = await caches.open(CACHE);
  // Pages and trip data are saved by path; anything else (a photo) by its full address.
  const key = req.mode === "navigate" || TRIP_DATA.test(url.pathname) ? url.origin + url.pathname : req.url;
  return { cache, key, hit: await cache.match(key, { ignoreVary: true }) };
}

async function networkThenSaved(req, url) {
  const { cache, key, hit } = await savedCopy(req, url);
  if (!hit) return fetch(req);
  const network = fetch(req).then(async (res) => {
    // A saved trip's data stays fresh while online. The page shell is refreshed by the page, together with its scripts.
    if (res.ok && !res.redirected && TRIP_DATA.test(url.pathname)) await cache.put(key, res.clone());
    return res;
  });
  const slow = new Promise((resolve) => setTimeout(() => resolve(null), SLOW_MS));
  try {
    const first = await Promise.race([network, slow]);
    if (first) return first;
    network.catch(() => {});
    return offline(hit);
  } catch {
    return offline(hit);
  }
}

function offline(res) {
  const headers = new Headers(res.headers);
  headers.set("x-offline-copy", "1");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
`;

export function GET(): Response {
  return new Response(SCRIPT, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-cache",
      "service-worker-allowed": "/",
    },
  });
}
