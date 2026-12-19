/*
 * Browser-side preparation of a photo before upload: redrawn through a canvas, which drops EXIF (GPS included),
 * bakes in the orientation, caps the size and shrinks the upload. The server strips metadata again regardless, so
 * when the browser cannot decode a file (HEIC on most desktops) it goes up untouched and the server decides.
 * Videos are never touched here.
 */

const MAX_SIDE = 2560;
const QUALITY = 0.86;

/** Whether this browser's canvas really encodes WebP (Safari quietly hands back PNG). Learned on first use. */
let webpWorks: boolean | null = null;

type Canvas = OffscreenCanvas | HTMLCanvasElement;
interface Decoded { image: CanvasImageSource; width: number; height: number; release(): void }

function isImage(file: File): boolean {
  if (file.type.startsWith("video/")) return false;
  if (file.type === "image/svg+xml") return false;
  if (file.type.startsWith("image/")) return true;
  return !file.type && /\.(jpe?g|png|webp|gif|heic|heif|avif)$/i.test(file.name);
}

async function decode(file: File): Promise<Decoded> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {
      // Older engines reject the options bag; an <img> applies EXIF orientation by default as well.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return { image: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function makeCanvas(w: number, h: number): Canvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function paint(canvas: Canvas, src: Decoded, w: number, h: number, background: string | null): void {
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error("no 2d context");
  ctx.clearRect(0, 0, w, h);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src.image, 0, 0, w, h);
}

function toBlob(canvas: Canvas, type: string): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) return canvas.convertToBlob({ type, quality: QUALITY }).catch(() => null);
  return new Promise((resolve) => (canvas as HTMLCanvasElement).toBlob(resolve, type, QUALITY));
}

async function encode(src: Decoded, w: number, h: number): Promise<Blob> {
  const canvas = makeCanvas(w, h);
  if (webpWorks !== false) {
    paint(canvas, src, w, h, null);
    const webp = await toBlob(canvas, "image/webp");
    webpWorks = webp?.type === "image/webp";
    if (webp && webpWorks) return webp;
  }
  // JPEG has no transparency: white under see-through areas rather than black.
  paint(canvas, src, w, h, "#ffffff");
  const jpeg = await toBlob(canvas, "image/jpeg");
  if (!jpeg || jpeg.type !== "image/jpeg") throw new Error("could not encode");
  return jpeg;
}

function renamed(name: string, type: string): string {
  const ext = type === "image/webp" ? "webp" : "jpg";
  const base = name.replace(/\.[^./\\]+$/, "") || "photo";
  return `${base}.${ext}`;
}

/**
 * The file to upload: a photo re-encoded (longest side at most 2560 px, WebP where the browser can, else JPEG at
 * 0.86) with its metadata gone and orientation applied; a video, or anything the browser cannot decode, as is.
 */
export async function prepareUpload(file: File): Promise<File> {
  if (typeof window === "undefined" || !isImage(file)) return file;
  let src: Decoded | null = null;
  try {
    src = await decode(file);
    if (!src.width || !src.height) return file;
    const scale = Math.min(1, MAX_SIDE / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));
    const blob = await encode(src, w, h);
    return new File([blob], renamed(file.name, blob.type), { type: blob.type, lastModified: Date.now() });
  } catch {
    return file;
  } finally {
    src?.release();
  }
}
