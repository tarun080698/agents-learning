/*
 * Photo resolution for print. A printer wants about 300 dots per inch and soft-pedals below 150: a photo that is
 * 1000 pixels wide fills a 150 mm column at 169 dpi, but the same photo across a full A5 page is 171 dpi at best,
 * and a small link thumbnail stretched over half a page is far below that. The book measures every picture where
 * it is actually placed (after layout, bleed and cropping), so the numbers are the printed ones.
 */

export const GOOD_PRINT_PPI = 300;
/** Below this a photo is flagged as too small for a printed page. */
export const MIN_PRINT_PPI = 150;

const MM_PER_INCH = 25.4;
const MM_PER_CSS_PX = MM_PER_INCH / 96;

export interface Placed {
  /** The picture's own pixels. */
  naturalWidth: number;
  naturalHeight: number;
  /** The box it fills on the page, in millimetres (it is drawn to cover the box, so one side may be cropped). */
  widthMm: number;
  heightMm: number;
}

/** Dots per inch of a picture drawn to cover its box; null when either size is unknown. */
export function effectivePpi(p: Placed): number | null {
  if (!(p.naturalWidth > 0 && p.naturalHeight > 0 && p.widthMm > 0 && p.heightMm > 0)) return null;
  // Covering means the larger of the two scale factors: the other side overflows and is cropped.
  const mmPerPixel = Math.max(p.widthMm / p.naturalWidth, p.heightMm / p.naturalHeight);
  return MM_PER_INCH / mmPerPixel;
}

export interface ImageAudit {
  /** Pictures measured. */
  images: number;
  /** How many are below `min`. */
  low: number;
  /** The lowest figure, rounded to a whole dpi; null when nothing could be measured. */
  minPpi: number | null;
}

export function auditPlacements(list: readonly Placed[], min = MIN_PRINT_PPI): ImageAudit {
  const ppis = list.map(effectivePpi).filter((n): n is number => n != null);
  return { images: ppis.length, low: ppis.filter((n) => n < min).length, minPpi: ppis.length ? Math.round(Math.min(...ppis)) : null };
}

/**
 * Every photo drawn on the book's pages, as placed. Pictures that are not on screen (a zero box) are skipped, and so is
 * the whole audit when the page is zoomed for a phone, where CSS pixels no longer stand for print size.
 */
export function measurePlacements(root: ParentNode): Placed[] | null {
  const sheets = root.querySelector<HTMLElement>(".tsb-sheets");
  if (sheets && sheets.ownerDocument.defaultView && Number(sheets.ownerDocument.defaultView.getComputedStyle(sheets).zoom || 1) !== 1) return null;
  const out: Placed[] = [];
  for (const img of root.querySelectorAll<HTMLImageElement>(".tsb-page img, .tsb-panel img")) {
    const r = img.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || !img.complete) continue;
    out.push({ naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, widthMm: r.width * MM_PER_CSS_PX, heightMm: r.height * MM_PER_CSS_PX });
  }
  return out;
}
