import type { Faces } from "./paint";

/*
 * Fonts and images for the canvas. The faces are the ones next/font loads for the page (read from the CSS
 * variables app/layout.tsx sets), so the cards are set in the same type as the app.
 */

const FALLBACK: Faces = {
  display: '"Instrument Serif", "Iowan Old Style", Georgia, serif',
  text: '"Hanken Grotesk", ui-sans-serif, system-ui, sans-serif',
  mono: '"DM Mono", ui-monospace, Menlo, monospace',
};

let facesPromise: Promise<Faces> | null = null;

export function loadFaces(): Promise<Faces> {
  if (facesPromise) return facesPromise;
  facesPromise = (async () => {
    const css = getComputedStyle(document.documentElement);
    const read = (name: string, generic: string, fallback: string): string => {
      const v = css.getPropertyValue(name).trim();
      return v ? `${v}, ${generic}` : fallback;
    };
    const faces: Faces = {
      display: read("--font-display-face", "Georgia, serif", FALLBACK.display),
      text: read("--font-text-face", "system-ui, sans-serif", FALLBACK.text),
      mono: read("--font-mono-face", "ui-monospace, monospace", FALLBACK.mono),
    };
    if (document.fonts) {
      const wants = [
        `400 100px ${faces.display}`, `italic 400 100px ${faces.display}`,
        `400 40px ${faces.text}`, `500 40px ${faces.text}`, `600 40px ${faces.text}`, `700 40px ${faces.text}`,
        `400 30px ${faces.mono}`, `500 30px ${faces.mono}`,
      ];
      await Promise.all(wants.map((w) => document.fonts.load(w, "Trip Studio 0123 →").catch(() => [])));
      await document.fonts.ready;
    }
    return faces;
  })();
  return facesPromise;
}

const images = new Map<string, Promise<HTMLImageElement | null>>();

/** True when drawing `img` would leave a canvas readable (a CORS-clean image). */
function clean(img: HTMLImageElement): boolean {
  try {
    const c = document.createElement("canvas");
    c.width = 1; c.height = 1;
    const g = c.getContext("2d");
    if (!g) return false;
    g.drawImage(img, 0, 0, 1, 1);
    g.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads an image for the canvas, or resolves null. Every request is made in CORS mode, so an image that would taint
 * the canvas (another origin without CORS headers, or a same-origin URL that redirects to one) fails to load and is
 * skipped instead of breaking the export.
 */
export function loadImage(src: string): Promise<HTMLImageElement | null> {
  const hit = images.get(src);
  if (hit) return hit;
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    let url: URL;
    try { url = new URL(src, window.location.href); } catch { resolve(null); return; }
    if (!/^(https?|data|blob):$/.test(url.protocol)) { resolve(null); return; }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      const done = (): void => resolve(img.naturalWidth > 0 && clean(img) ? img : null);
      if (typeof img.decode === "function") img.decode().then(done, done); else done();
    };
    img.onerror = () => resolve(null);
    img.src = url.href;
  });
  images.set(src, p);
  return p;
}

export async function loadImages(srcs: (string | null | undefined)[]): Promise<Map<string, HTMLImageElement>> {
  const unique = [...new Set(srcs.filter((s): s is string => typeof s === "string" && s.length > 0))];
  const loaded = await Promise.all(unique.map(async (s) => [s, await loadImage(s)] as const));
  return new Map(loaded.filter((e): e is readonly [string, HTMLImageElement] => e[1] != null));
}
