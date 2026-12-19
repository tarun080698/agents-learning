import { pickReelType } from "./helpers";

export interface ReelFormat { type: string; ext: "mp4" | "webm"; label: "MP4" | "WebM" }

/** The best video format this browser can record a canvas to, or null when it cannot record at all. */
export function reelFormat(): ReelFormat | null {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined") return null;
  if (typeof HTMLCanvasElement.prototype.captureStream !== "function") return null;
  return pickReelType((t) => MediaRecorder.isTypeSupported(t));
}

export interface Recording { done: Promise<Blob>; cancel: () => void }

/**
 * Records `canvas` while `render(t)` paints each frame, in real time, for `seconds`. The canvas is captured at
 * `fps`; frames are drawn on animation frames, from the clock, so a slow device drops frames rather than drifting.
 */
export function recordCanvas(canvas: HTMLCanvasElement, o: { format: ReelFormat; seconds: number; fps?: number; render: (t: number) => void; onProgress?: (p: number) => void }): Recording {
  const stream = canvas.captureStream(o.fps ?? 30);
  const recorder = new MediaRecorder(stream, { mimeType: o.format.type, videoBitsPerSecond: 8_000_000 });
  const chunks: Blob[] = [];
  let raf = 0;
  let cancelled = false;
  let settle: { resolve: (b: Blob) => void; reject: (e: unknown) => void } | null = null;
  const done = new Promise<Blob>((resolve, reject) => { settle = { resolve, reject }; });

  const stopTracks = (): void => stream.getTracks().forEach((t) => t.stop());
  recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  recorder.onerror = () => { cancelAnimationFrame(raf); stopTracks(); settle?.reject(new Error("Recording failed")); };
  recorder.onstop = () => {
    stopTracks();
    if (cancelled) { settle?.reject(new DOMException("Cancelled", "AbortError")); return; }
    const blob = new Blob(chunks, { type: o.format.type.split(";")[0] });
    if (blob.size === 0) settle?.reject(new Error("The recording came out empty")); else settle?.resolve(blob);
  };

  o.render(0);
  recorder.start(250);
  const t0 = performance.now();
  const tick = (now: number): void => {
    if (cancelled) return;
    const t = (now - t0) / 1000;
    o.render(Math.min(t, o.seconds));
    o.onProgress?.(Math.min(1, t / o.seconds));
    // Hold the last frame briefly so the end card is in the file, then stop.
    if (t >= o.seconds + 0.35) { if (recorder.state !== "inactive") recorder.stop(); return; }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  return {
    done,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      cancelAnimationFrame(raf);
      if (recorder.state !== "inactive") recorder.stop(); else { stopTracks(); settle?.reject(new DOMException("Cancelled", "AbortError")); }
    },
  };
}
