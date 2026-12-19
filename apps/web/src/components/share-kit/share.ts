"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "../ui/Toast";

/*
 * Sharing a made file (a story card, a reel, a Wrapped slide): the Web Share sheet with files where the browser has
 * one (Instagram and TikTok on phones), a download everywhere else, and copying a link.
 */

type NavWithShare = Navigator & { canShare?: (data: ShareData) => boolean };

const probe = (): File => new File([new Blob(["x"], { type: "image/png" })], "probe.png", { type: "image/png" });

export function canShareFiles(file?: File): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as NavWithShare;
  if (typeof nav.share !== "function" || typeof nav.canShare !== "function") return false;
  try {
    return nav.canShare({ files: [file ?? probe()] });
  } catch {
    return false;
  }
}

export function downloadFile(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

/** A canvas as a PNG file, or null when the browser cannot encode it. */
export function toPng(canvas: HTMLCanvasElement, name: string): Promise<File | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob ? new File([blob], name, { type: "image/png" }) : null), "image/png");
    } catch {
      resolve(null);
    }
  });
}

/** Share, download and copy-link actions with the app's toasts. `url` is the link Copy link puts on the clipboard. */
/** What a share led to, for the share counts: shared through the sheet, saved to the device, or the link copied. */
export type ShareOutcome = "share" | "download" | "link_copy";

export function useShareActions(o: { title: string; url: string | null; onDone?: (what: ShareOutcome) => void }) {
  const onDone = o.onDone;
  const toast = useToast();
  const [shareable, setShareable] = useState(false);
  useEffect(() => setShareable(canShareFiles()), []);

  const share = useCallback(async (file: File) => {
    const nav = navigator as NavWithShare;
    if (!canShareFiles(file)) {
      downloadFile(file);
      toast.ok("This browser can't share files, so it was downloaded");
      onDone?.("download");
      return;
    }
    try {
      // Files only: some apps (Instagram among them) drop a shared file when text or a link rides along.
      await nav.share({ files: [file], title: o.title });
      onDone?.("share");
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === "AbortError") return;
      if (name === "NotAllowedError") { toast.error("Tap Share again to open the share sheet"); return; }
      toast.error("Sharing didn't work. Try Download instead.");
    }
  }, [o.title, onDone, toast]);

  const copyLink = useCallback(async () => {
    if (!o.url) return;
    try {
      await navigator.clipboard.writeText(o.url);
      toast.ok("Link copied");
      onDone?.("link_copy");
    } catch {
      toast.error(`Couldn't copy. The link is ${o.url}`);
    }
  }, [o.url, onDone, toast]);

  const download = useCallback((file: File) => { downloadFile(file); toast.ok(`Saved ${file.name}`); onDone?.("download"); }, [onDone, toast]);

  return { shareable, share, copyLink, download, toast };
}
