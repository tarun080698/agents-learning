"use client";

/*
 * Which link brought a visitor to a trip: `?via=story` on a story card's link, `?via=reel` on a route reel's. It is kept
 * for the tab, per trip, so a copy made after signing in is still traced back to the share that brought it.
 */

export type Via = "story" | "reel";

const key = (shareToken: string) => `trip-via:${shareToken}`;
const isVia = (v: unknown): v is Via => v === "story" || v === "reel";

/** The share-kit link: the trip page with where it was shared from. */
export const withVia = (url: string, via: Via): string => {
  try {
    const u = new URL(url);
    u.searchParams.set("via", via);
    return u.toString();
  } catch {
    return url;
  }
};

/** Keeps `?via=` from the address bar for this trip. A visit without one keeps what an earlier visit in the tab saw. */
export function rememberVia(shareToken: string, search: string): void {
  try {
    const via = new URLSearchParams(search).get("via");
    if (isVia(via)) sessionStorage.setItem(key(shareToken), via);
  } catch {
    /* storage off: the copy is simply not traced */
  }
}

export function viaOf(shareToken: string): Via | undefined {
  try {
    const v = sessionStorage.getItem(key(shareToken));
    return isVia(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
