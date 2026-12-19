import { SocialError } from "./db";

/*
 * Byte-level privacy scrubbing for uploaded photos and clips. No decoding and no re-encoding: images lose their
 * metadata segments, videos keep every byte offset and have their location payloads zeroed in place, so sample
 * tables stay valid without re-muxing. The type always comes from the bytes, never from the name or the header.
 */

export type MediaKind = "image" | "video";

export interface ScrubbedMedia {
  bytes: Uint8Array;
  mime: string;
  kind: MediaKind;
  /** Display size (orientation applied) when the container says it, for layout before the file loads. */
  width: number | null;
  height: number | null;
  durationMs: number | null;
}

export type SniffedType = "jpeg" | "png" | "webp" | "gif" | "heic" | "avif" | "mp4" | "mov" | "webm" | "mkv";

const ACCEPTED = "Upload a JPEG, PNG or WebP photo, or an MP4, MOV or WebM clip.";
const unsupported = () => new SocialError("unsupported_type", `That file type is not supported. ${ACCEPTED}`, 415);
function damaged(): never {
  throw new SocialError("damaged", "This file looks damaged. Export it again and retry.", 400);
}

/** Types we recognise but do not post, each with what to do instead. */
const REFUSED: Partial<Record<SniffedType, { code: string; message: string }>> = {
  heic: { code: "heic", message: "HEIC photos cannot be posted yet. Export the photo as a JPEG (or pick it from your phone's photo picker, which converts it) and try again." },
  avif: { code: "unsupported_type", message: `AVIF photos cannot be posted yet. ${ACCEPTED}` },
  gif: { code: "unsupported_type", message: `GIFs cannot be posted. ${ACCEPTED}` },
  mkv: { code: "unsupported_type", message: "MKV clips cannot be posted. Upload an MP4, MOV or WebM clip." },
};

/** What each declared mime may actually contain. MP4 and MOV share a container and phones label them loosely. */
const DECLARED: Record<string, readonly SniffedType[]> = {
  "image/jpeg": ["jpeg"], "image/jpg": ["jpeg"], "image/pjpeg": ["jpeg"],
  "image/png": ["png"], "image/apng": ["png"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "image/heic": ["heic"], "image/heif": ["heic"], "image/heic-sequence": ["heic"], "image/heif-sequence": ["heic"],
  "image/avif": ["avif"],
  "video/mp4": ["mp4", "mov"], "video/quicktime": ["mov", "mp4"], "video/x-m4v": ["mp4", "mov"], "video/3gpp": ["mp4"],
  "video/webm": ["webm"],
  "video/x-matroska": ["mkv"],
};

/* ------------------------------------------------------------------ */
/* Byte helpers                                                         */
/* ------------------------------------------------------------------ */

const u16be = (b: Uint8Array, i: number): number => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u32be = (b: Uint8Array, i: number): number => (((b[i] ?? 0) << 24) >>> 0) + (((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0));
const u32le = (b: Uint8Array, i: number): number => (((b[i + 3] ?? 0) << 24) >>> 0) + (((b[i + 2] ?? 0) << 16) | ((b[i + 1] ?? 0) << 8) | (b[i] ?? 0));
const u24le = (b: Uint8Array, i: number): number => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16);

/** Latin-1 view of a byte range: one char per byte, so string indexes are byte offsets. */
function latin1(b: Uint8Array, from: number, to: number): string {
  let s = "";
  for (let i = from; i < Math.min(to, b.length); i += 8192) s += String.fromCharCode(...b.subarray(i, Math.min(to, b.length, i + 8192)));
  return s;
}
const ascii = (b: Uint8Array, at: number, len: number): string => latin1(b, at, at + len);

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function startsWith(b: Uint8Array, at: number, text: string): boolean {
  if (at + text.length > b.length) return false;
  for (let i = 0; i < text.length; i++) if (b[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* Sniffing                                                             */
/* ------------------------------------------------------------------ */

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const HEIF_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "msf1", "mif2"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);
const VIDEO_BRANDS = new Set([
  "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9", "mp41", "mp42", "avc1", "hvc1", "dash", "M4V ", "M4VP", "M4VH",
  "mmp4", "MSNV", "XAVC", "3gp4", "3gp5", "3gp6", "3gp7", "3g2a", "f4v ", "qt  ",
]);

function ftypType(b: Uint8Array): SniffedType | null {
  const size = Math.min(u32be(b, 0), b.length, 4096);
  const major = ascii(b, 8, 4);
  const brands = [major];
  for (let i = 16; i + 4 <= size; i += 4) brands.push(ascii(b, i, 4));
  if (major === "qt  ") return "mov";
  if (AVIF_BRANDS.has(major)) return "avif";
  if (HEIF_BRANDS.has(major)) return brands.some((x) => AVIF_BRANDS.has(x)) ? "avif" : "heic";
  if (brands.some((x) => VIDEO_BRANDS.has(x))) return "mp4";
  if (brands.some((x) => HEIF_BRANDS.has(x))) return "heic";
  return null;
}

/** The type the bytes say they are, or null for anything we do not recognise. */
export function sniffMedia(b: Uint8Array): SniffedType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 8 && PNG_SIG.every((v, i) => b[i] === v)) return "png";
  if (startsWith(b, 0, "GIF87a") || startsWith(b, 0, "GIF89a")) return "gif";
  if (b.length >= 12 && startsWith(b, 0, "RIFF") && startsWith(b, 8, "WEBP")) return "webp";
  if (b.length >= 12 && startsWith(b, 4, "ftyp")) return ftypType(b);
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    const doc = ebmlDocType(b);
    return doc === "webm" ? "webm" : doc === "matroska" ? "mkv" : null;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* JPEG                                                                 */
/* ------------------------------------------------------------------ */

/** The EXIF orientation (1-8) from an APP1 payload, when it has one. */
function exifOrientation(p: Uint8Array): number | null {
  if (!startsWith(p, 0, "Exif\0\0") || p.length < 14 + 2) return null;
  const t = 6;
  const le = p[t] === 0x49 && p[t + 1] === 0x49;
  if (!le && !(p[t] === 0x4d && p[t + 1] === 0x4d)) return null;
  const r16 = (i: number) => (le ? (p[t + i] ?? 0) | ((p[t + i + 1] ?? 0) << 8) : u16be(p, t + i));
  const r32 = (i: number) => (le ? u32le(p, t + i) : u32be(p, t + i));
  const ifd = r32(4);
  if (ifd + 2 > p.length - t) return null;
  const n = r16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > p.length - t) return null;
    if (r16(e) === 0x0112 && r16(e + 2) === 3) {
      const o = r16(e + 8);
      return o >= 1 && o <= 8 ? o : null;
    }
  }
  return null;
}

/** A fresh APP1 holding only the orientation, so a phone photo is not shown sideways once its EXIF is gone. */
function orientationSegment(o: number): Uint8Array {
  return Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22, // APP1, length 34
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, IFD0 at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, o, 0x00, 0x00, // Orientation, SHORT, 1, value
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]);
}

/**
 * APP1 (EXIF with GPS, XMP), APP13 (IPTC), COM, APP11 (JUMBF/C2PA manifests, which can carry an EXIF copy) and the
 * APP2 multi-picture index (it points at the trailing images, which are dropped) go. Everything else is copied as is.
 */
function dropJpegSegment(marker: number, payload: Uint8Array): boolean {
  if (marker === 0xe1 || marker === 0xed || marker === 0xfe || marker === 0xeb) return true;
  return marker === 0xe2 && startsWith(payload, 0, "MPF\0");
}

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function scrubJpeg(b: Uint8Array): ScrubbedMedia {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  let orientation: number | null = null;
  let keptOrientation = false;
  let sawScan = false;
  let w: number | null = null;
  let h: number | null = null;
  while (i < b.length) {
    if (b[i] !== 0xff) damaged();
    while (b[i + 1] === 0xff) i++; // fill bytes before a marker
    const marker = b[i + 1];
    if (marker === undefined) damaged();
    if (marker === 0xd9) break;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { parts.push(b.subarray(i, i + 2)); i += 2; continue; }
    if (marker === 0xd8 || marker === 0x00) damaged();
    const len = u16be(b, i + 2);
    const end = i + 2 + len;
    if (i + 4 > b.length || len < 2 || end > b.length) damaged();
    const payload = b.subarray(i + 4, end);
    if (marker === 0xe1) {
      const o = exifOrientation(payload);
      if (o != null && orientation == null) orientation = o;
      if (o != null && o !== 1 && !keptOrientation) { parts.push(orientationSegment(o)); keptOrientation = true; }
    } else if (!dropJpegSegment(marker, payload)) {
      parts.push(b.subarray(i, end));
    }
    if (SOF.has(marker) && payload.length >= 5 && w == null) { h = u16be(payload, 1); w = u16be(payload, 3); }
    i = end;
    if (marker === 0xda) {
      // Entropy-coded data runs to the next marker that is not a stuffed 0xFF00 or a restart marker.
      sawScan = true;
      let j = i;
      while (j + 1 < b.length && !(b[j] === 0xff && b[j + 1] !== 0x00 && !(b[j + 1]! >= 0xd0 && b[j + 1]! <= 0xd7))) j++;
      if (j + 1 >= b.length) { parts.push(b.subarray(i)); i = b.length; break; }
      parts.push(b.subarray(i, j));
      i = j;
    }
  }
  if (!sawScan) damaged();
  // Anything after the end-of-image marker (trailing previews, vendor trailers with location) is not copied.
  parts.push(Uint8Array.from([0xff, 0xd9]));
  const swap = orientation != null && orientation >= 5;
  return { bytes: concat(parts), mime: "image/jpeg", kind: "image", width: swap ? h : w, height: swap ? w : h, durationMs: null };
}

/* ------------------------------------------------------------------ */
/* PNG                                                                  */
/* ------------------------------------------------------------------ */

const PNG_DROP = new Set(["eXIf", "tEXt", "iTXt", "zTXt", "caBX"]);

function scrubPng(b: Uint8Array): ScrubbedMedia {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  let w: number | null = null;
  let h: number | null = null;
  let ended = false;
  while (i + 12 <= b.length) {
    const len = u32be(b, i);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (len > 0x7fffffff || end > b.length || !/^[A-Za-z]{4}$/.test(type)) damaged();
    if (i === 8 && type !== "IHDR") damaged();
    if (type === "IHDR") { w = u32be(b, i + 8); h = u32be(b, i + 12); }
    if (!PNG_DROP.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") { ended = true; break; }
  }
  if (!ended) damaged();
  return { bytes: concat(parts), mime: "image/png", kind: "image", width: w, height: h, durationMs: null };
}

/* ------------------------------------------------------------------ */
/* WebP                                                                 */
/* ------------------------------------------------------------------ */

const WEBP_DROP = new Set(["EXIF", "XMP ", "C2PA"]);

function scrubWebp(b: Uint8Array): ScrubbedMedia {
  const riffEnd = Math.min(b.length, 8 + u32le(b, 4));
  const parts: Uint8Array[] = [];
  let i = 12;
  let w: number | null = null;
  let h: number | null = null;
  let canvas = false;
  while (i + 8 <= riffEnd) {
    const fourcc = ascii(b, i, 4);
    const size = u32le(b, i + 4);
    const dataEnd = i + 8 + size;
    if (dataEnd > riffEnd) damaged();
    const padded = dataEnd + (size & 1);
    if (!WEBP_DROP.has(fourcc)) {
      const chunk = b.slice(i, Math.min(padded, riffEnd));
      if (fourcc === "VP8X" && size >= 10) {
        chunk[8] = chunk[8]! & ~0x0c; // clear the EXIF (0x08) and XMP (0x04) flags
        w = 1 + u24le(chunk, 12);
        h = 1 + u24le(chunk, 15);
        canvas = true;
      } else if (!canvas && fourcc === "VP8 " && size >= 10) {
        // frame tag (3) and start code (3), then 14-bit little-endian width and height
        w = (chunk[14]! | (chunk[15]! << 8)) & 0x3fff;
        h = (chunk[16]! | (chunk[17]! << 8)) & 0x3fff;
      } else if (!canvas && fourcc === "VP8L" && size >= 5) {
        const p = 9; // after the 0x2f signature
        w = 1 + ((chunk[p]! | (chunk[p + 1]! << 8)) & 0x3fff);
        h = 1 + (((chunk[p + 1]! >> 6) | (chunk[p + 2]! << 2) | ((chunk[p + 3]! & 0x0f) << 10)) & 0x3fff);
      }
      parts.push(chunk);
      if (padded > riffEnd) parts.push(new Uint8Array(1)); // an encoder that left off the last pad byte
    }
    i = padded;
  }
  if (parts.length === 0) damaged();
  const body = concat(parts);
  const out = new Uint8Array(12 + body.length);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8);
  out.set(body, 12);
  return { bytes: out, mime: "image/webp", kind: "image", width: w, height: h, durationMs: null };
}

/* ------------------------------------------------------------------ */
/* MP4 / MOV (ISO BMFF and QuickTime)                                   */
/* ------------------------------------------------------------------ */

interface Box { type: string; start: number; header: number; end: number }

/**
 * The boxes in [from, to). Top level is strict (a box past the end means a damaged file). Inside a container it
 * stops at the first inconsistency, which also covers QuickTime's 4-byte zero terminator at the end of a udta.
 */
function boxes(b: Uint8Array, from: number, to: number, strict: boolean): Box[] {
  const out: Box[] = [];
  let i = from;
  while (i + 8 <= to) {
    let size = u32be(b, i);
    let header = 8;
    if (size === 1) {
      if (i + 16 > to) { if (strict) damaged(); break; }
      size = u32be(b, i + 8) * 2 ** 32 + u32be(b, i + 12);
      header = 16;
    } else if (size === 0) {
      if (!strict) break;
      size = to - i;
    }
    if (size < header || i + size > to) { if (strict) damaged(); break; }
    out.push({ type: ascii(b, i + 4, 4), start: i, header, end: i + size });
    i += size;
  }
  return out;
}

const child = (b: Uint8Array, box: Box, type: string, skip = 0): Box | undefined => boxes(b, box.start + box.header + skip, box.end, false).find((x) => x.type === type);

/** Turns a box into a `free` box of the same size with a zeroed payload: offsets elsewhere stay valid. */
function neutralize(b: Uint8Array, box: Box): void {
  b.set([0x66, 0x72, 0x65, 0x65], box.start + 4);
  b.fill(0, box.start + box.header, box.end);
}

/** Boxes whose whole payload is location (or XMP, which can hold GPS): QuickTime/Android, 3GPP, QuickTime XMP. */
const LOCATION_BOXES = new Set(["\u00a9xyz", "loci", "XMP_"]);
const XMP_UUID = [0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac];
const isXmpUuid = (b: Uint8Array, box: Box): boolean => XMP_UUID.every((v, k) => b[box.start + box.header + k] === v);
/** Apple keys such as com.apple.quicktime.location.ISO6709, and any other key naming a location or GPS fix. */
const isLocationKey = (key: string): boolean => /location|gps|\bgeo/i.test(key);

/** ISO 6709 points ("+48.8584+002.2945+035.000/"), in degrees, degree-minutes or degree-minute-seconds. */
const ISO6709 = /[+-]\d{2}(?:\d{2}(?:\d{2})?)?(?:\.\d+)?[+-]\d{3}(?:\d{2}(?:\d{2})?)?(?:\.\d+)?(?:[+-]\d+(?:\.\d+)?)?(?:CRS[\w:]*)?\/?/g;

/** Safety net over a metadata subtree: any ISO 6709 string left in it is zeroed where it lies. */
function zeroIso6709(b: Uint8Array, from: number, to: number): void {
  const text = latin1(b, from, to);
  for (const m of text.matchAll(ISO6709)) b.fill(0, from + m.index, from + m.index + m[0].length);
}

/** A `meta` box is a FullBox in ISO files and a plain container in QuickTime: a zero first word tells them apart. */
const metaSkip = (b: Uint8Array, box: Box): number => (u32be(b, box.start + box.header) === 0 ? 4 : 0);

/** Apple metadata: the `keys` box names each `ilst` item by index; location items get their values zeroed. */
function scrubMeta(b: Uint8Array, meta: Box): void {
  const skip = metaSkip(b, meta);
  const kids = boxes(b, meta.start + meta.header + skip, meta.end, false);
  const keys: string[] = [];
  const keysBox = kids.find((k) => k.type === "keys");
  if (keysBox) {
    const p = keysBox.start + keysBox.header;
    const count = u32be(b, p + 4);
    let o = p + 8;
    for (let k = 0; k < count && o + 8 <= keysBox.end; k++) {
      const size = u32be(b, o);
      if (size < 8 || o + size > keysBox.end) break;
      keys.push(ascii(b, o + 8, size - 8));
      o += size;
    }
  }
  for (const k of kids) {
    if (LOCATION_BOXES.has(k.type)) { neutralize(b, k); continue; }
    if (k.type !== "ilst") continue;
    for (const item of boxes(b, k.start + k.header, k.end, false)) {
      if (LOCATION_BOXES.has(item.type)) { neutralize(b, item); continue; }
      const key = keys[u32be(b, item.start + 4) - 1];
      if (key === undefined || !isLocationKey(key)) continue;
      for (const data of boxes(b, item.start + item.header, item.end, false)) {
        // data: type indicator (4) + locale (4) + value
        if (data.type === "data") b.fill(0, Math.min(data.start + data.header + 8, data.end), data.end);
      }
    }
  }
  zeroIso6709(b, meta.start + meta.header, meta.end);
}

function scrubUdta(b: Uint8Array, udta: Box): void {
  for (const k of boxes(b, udta.start + udta.header, udta.end, false)) {
    if (LOCATION_BOXES.has(k.type) || (k.type === "uuid" && isXmpUuid(b, k))) neutralize(b, k);
    else if (k.type === "meta") scrubMeta(b, k);
  }
  zeroIso6709(b, udta.start + udta.header, udta.end);
}

function cannotStrip(): never {
  throw new SocialError("location", "The location track in this clip could not be removed, so it was not posted. Export the clip without location and retry.", 422);
}

/** Every sample of a track zeroed in place (GoPro GPMF, Google camm and Apple timed location carry a GPS trace). */
function zeroTrackSamples(b: Uint8Array, stbl: Box): void {
  const kids = boxes(b, stbl.start + stbl.header, stbl.end, false);
  const stsz = kids.find((k) => k.type === "stsz");
  const stsc = kids.find((k) => k.type === "stsc");
  const stco = kids.find((k) => k.type === "stco" || k.type === "co64");
  const fail = cannotStrip;
  if (!stsz || !stsc || !stco) return fail();
  const zp = stsz.start + stsz.header;
  const fixed = u32be(b, zp + 4);
  const count = u32be(b, zp + 8);
  if (!fixed && zp + 12 + count * 4 > stsz.end) return fail();
  const sizeOf = (s: number) => (fixed || u32be(b, zp + 12 + s * 4));
  const cp = stsc.start + stsc.header;
  const runs = Math.min(u32be(b, cp + 4), Math.floor((stsc.end - cp - 8) / 12));
  const op = stco.start + stco.header;
  const wide = stco.type === "co64";
  const chunks = Math.min(u32be(b, op + 4), Math.floor((stco.end - op - 8) / (wide ? 8 : 4)));
  // stsc runs: from chunk `first` on, each chunk holds `perChunk` samples (until the next run starts).
  let sample = 0;
  for (let r = 0; r < runs && sample < count; r++) {
    const first = u32be(b, cp + 8 + r * 12);
    const perChunk = u32be(b, cp + 8 + r * 12 + 4);
    const last = r + 1 < runs ? u32be(b, cp + 8 + (r + 1) * 12) - 1 : chunks;
    if (first < 1 || last > chunks) return fail();
    for (let c = first; c <= last && sample < count; c++) {
      let at = wide ? u32be(b, op + 8 + (c - 1) * 8) * 2 ** 32 + u32be(b, op + 12 + (c - 1) * 8) : u32be(b, op + 8 + (c - 1) * 4);
      for (let s = 0; s < perChunk && sample < count; s++, sample++) {
        const size = sizeOf(sample);
        if (at + size > b.length) return fail();
        b.fill(0, at, at + size);
        at += size;
      }
    }
  }
  if (sample < count) return fail();
}

interface TrackFacts { id: number; video: boolean; location: boolean; width: number | null; height: number | null }

function scrubTrak(b: Uint8Array, trak: Box): TrackFacts {
  const facts: TrackFacts = { id: 0, video: false, location: false, width: null, height: null };
  const tkhd = child(b, trak, "tkhd");
  if (tkhd) facts.id = u32be(b, tkhd.start + tkhd.header + (b[tkhd.start + tkhd.header] === 1 ? 20 : 12));
  const mdia = child(b, trak, "mdia");
  const hdlr = mdia && child(b, mdia, "hdlr");
  const handler = hdlr ? ascii(b, hdlr.start + hdlr.header + 8, 4) : "";
  const stbl = mdia && (() => { const minf = child(b, mdia, "minf"); return minf && child(b, minf, "stbl"); })();
  const stsd = stbl && child(b, stbl, "stsd");
  const format = stsd ? ascii(b, stsd.start + stsd.header + 12, 4) : "";
  const describesLocation = stsd ? /location|gps/i.test(latin1(b, stsd.start, stsd.end)) : false;
  facts.location = format === "gpmd" || format === "camm" || ((handler === "meta" || format === "mebx") && describesLocation);
  if (stbl && facts.location) zeroTrackSamples(b, stbl);
  for (const k of boxes(b, trak.start + trak.header, trak.end, false)) {
    if (k.type === "udta") scrubUdta(b, k);
    else if (k.type === "meta") scrubMeta(b, k);
    else if (LOCATION_BOXES.has(k.type)) neutralize(b, k);
  }
  if (handler === "vide") {
    facts.video = true;
    if (tkhd && tkhd.end - tkhd.start >= tkhd.header + 84) {
      const p = tkhd.start + tkhd.header;
      const base = p + (b[p] === 1 ? 36 : 24) + 16; // the matrix
      const w = Math.round(u32be(b, tkhd.end - 8) / 65536);
      const h = Math.round(u32be(b, tkhd.end - 4) / 65536);
      const rotated = u32be(b, base) === 0 && u32be(b, base + 16) === 0; // a = d = 0: a quarter turn
      if (w > 0 && h > 0) { facts.width = rotated ? h : w; facts.height = rotated ? w : h; }
    }
  }
  return facts;
}

/**
 * Fragmented files keep their samples in moof/traf runs rather than in the moov sample tables: a location track's
 * samples are found from tfhd (base offset, default size) and trun (data offset, per-sample sizes) and zeroed.
 */
function scrubFragment(b: Uint8Array, moof: Box, location: ReadonlySet<number>, trexSize: ReadonlyMap<number, number>): void {
  let nextBase = moof.start;
  for (const k of boxes(b, moof.start + moof.header, moof.end, false)) {
    if (k.type === "meta") { scrubMeta(b, k); continue; }
    if (k.type === "udta") { scrubUdta(b, k); continue; }
    if (LOCATION_BOXES.has(k.type) || (k.type === "uuid" && isXmpUuid(b, k))) { neutralize(b, k); continue; }
    if (k.type !== "traf") continue;
    const kids = boxes(b, k.start + k.header, k.end, false);
    for (const x of kids) {
      if (x.type === "meta") scrubMeta(b, x);
      else if (x.type === "udta") scrubUdta(b, x);
      else if (LOCATION_BOXES.has(x.type) || (x.type === "uuid" && isXmpUuid(b, x))) neutralize(b, x);
    }
    const tfhd = kids.find((x) => x.type === "tfhd");
    if (!tfhd) continue;
    const p = tfhd.start + tfhd.header;
    const flags = u32be(b, p) & 0xffffff;
    const track = u32be(b, p + 4);
    const isLocation = location.has(track);
    let o = p + 8;
    // Without an explicit base, a traf starts at the moof (default-base-is-moof, or the first traf) or where the last ended.
    let base = flags & 0x20000 ? moof.start : nextBase;
    if (flags & 0x1) { base = u32be(b, o) * 2 ** 32 + u32be(b, o + 4); o += 8; }
    if (flags & 0x2) o += 4;
    if (flags & 0x8) o += 4;
    const defaultSize = flags & 0x10 ? u32be(b, o) : trexSize.get(track) ?? null;
    let cursor = base;
    for (const run of kids.filter((x) => x.type === "trun")) {
      const rp = run.start + run.header;
      const rflags = u32be(b, rp) & 0xffffff;
      const count = u32be(b, rp + 4);
      let ro = rp + 8;
      if (rflags & 0x1) { cursor = base + (u32be(b, ro) | 0); ro += 4; } // a signed offset from the base
      if (rflags & 0x4) ro += 4;
      const sizeAt = rflags & 0x100 ? 4 : 0;
      const per = sizeAt + (rflags & 0x200 ? 4 : 0) + (rflags & 0x400 ? 4 : 0) + (rflags & 0x800 ? 4 : 0);
      if (ro + count * per > run.end) { if (isLocation) cannotStrip(); break; }
      for (let s = 0; s < count; s++) {
        const size = rflags & 0x200 ? u32be(b, ro + s * per + sizeAt) : defaultSize;
        if (size == null) { if (isLocation) cannotStrip(); break; }
        if (isLocation) {
          if (cursor < 0 || cursor + size > b.length) cannotStrip();
          b.fill(0, cursor, cursor + size);
        }
        cursor += size;
      }
    }
    nextBase = cursor;
  }
}

/** Default sample sizes per track from moov/mvex/trex, which fragments fall back on. */
function trexSizes(b: Uint8Array, moov: Box): Map<number, number> {
  const out = new Map<number, number>();
  const mvex = child(b, moov, "mvex");
  if (!mvex) return out;
  for (const t of boxes(b, mvex.start + mvex.header, mvex.end, false)) {
    if (t.type === "trex" && t.end - t.start >= t.header + 24) out.set(u32be(b, t.start + t.header + 4), u32be(b, t.start + t.header + 16));
  }
  return out;
}

const GPS_BOXES = new Set(["gps ", "GPS "]);

/**
 * Dashcams (Novatek and its many rebrands) index GPS blocks from a `gps ` box and keep them in mdat as `free` boxes
 * whose payload starts "GPS ". Each such block keeps its size and becomes zeros. Keyed on the block signature, so a
 * `gps ` index from another vendor never makes us zero bytes we have not recognised.
 */
function zeroDashcamGps(b: Uint8Array): void {
  for (let i = 4; i + 8 <= b.length; i++) {
    if (b[i] !== 0x66 || !startsWith(b, i, "freeGPS ")) continue;
    const start = i - 4;
    const size = u32be(b, start);
    if (size < 12 || start + size > b.length) continue;
    b.fill(0, i + 4, start + size);
    i = start + size - 1;
  }
}

function scrubIsoMedia(input: Uint8Array, kind: "mp4" | "mov"): ScrubbedMedia {
  const b = new Uint8Array(input); // a copy: zeroing happens in place
  const top = boxes(b, 0, b.length, true);
  let sawMoov = false;
  let video: TrackFacts | null = null;
  let durationMs: number | null = null;
  const locationTracks = new Set<number>();
  let trex = new Map<number, number>();
  for (const box of top) {
    if (box.type === "uuid" && isXmpUuid(b, box)) { neutralize(b, box); continue; }
    if (LOCATION_BOXES.has(box.type) || GPS_BOXES.has(box.type)) { neutralize(b, box); continue; }
    if (box.type === "meta") { scrubMeta(b, box); continue; }
    if (box.type === "udta") { scrubUdta(b, box); continue; }
    if (box.type !== "moov") continue;
    sawMoov = true;
    trex = trexSizes(b, box);
    for (const k of boxes(b, box.start + box.header, box.end, false)) {
      if (k.type === "mvhd") {
        const p = k.start + k.header;
        const v1 = b[p] === 1;
        const scale = u32be(b, p + (v1 ? 20 : 12));
        const dur = v1 ? u32be(b, p + 24) * 2 ** 32 + u32be(b, p + 28) : u32be(b, p + 16);
        if (scale > 0 && dur > 0 && dur !== 0xffffffff) durationMs = Math.round((dur / scale) * 1000);
      } else if (k.type === "trak") {
        const t = scrubTrak(b, k);
        if (t.location) locationTracks.add(t.id);
        if (t.video && !video) video = t;
      } else if (k.type === "udta") scrubUdta(b, k);
      else if (k.type === "meta") scrubMeta(b, k);
      else if (LOCATION_BOXES.has(k.type) || GPS_BOXES.has(k.type) || (k.type === "uuid" && isXmpUuid(b, k))) neutralize(b, k);
    }
  }
  if (!sawMoov) damaged();
  // Fragments refer to tracks declared in moov, so they are read once every track is known.
  for (const box of top) if (box.type === "moof") scrubFragment(b, box, locationTracks, trex);
  zeroDashcamGps(b);
  if (!video) throw new SocialError("no_video", "That clip has no video in it.", 415);
  return { bytes: b, mime: kind === "mov" ? "video/quicktime" : "video/mp4", kind: "video", width: video.width, height: video.height, durationMs };
}

/* ------------------------------------------------------------------ */
/* WebM (EBML)                                                          */
/* ------------------------------------------------------------------ */

interface Vint { value: number; len: number; unknown: boolean }

/** An EBML variable-length integer. IDs keep their marker bit; sizes do not, and all-ones means "unknown". */
function vint(b: Uint8Array, i: number, keepMarker: boolean): Vint | null {
  const first = b[i];
  if (first === undefined || first === 0) return null;
  let len = 1;
  let mask = 0x80;
  while (!(first & mask)) { mask >>= 1; len++; }
  if (i + len > b.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  let ones = (first & (mask - 1)) === mask - 1;
  for (let k = 1; k < len; k++) { value = value * 256 + b[i + k]!; if (b[i + k] !== 0xff) ones = false; }
  return { value, len, unknown: !keepMarker && ones };
}

interface Element { id: number; start: number; dataStart: number; end: number; unknown: boolean }

function element(b: Uint8Array, i: number, limit: number): Element | null {
  const id = vint(b, i, true);
  const size = id && vint(b, i + id.len, false);
  if (!id || !size) return null;
  const dataStart = i + id.len + size.len;
  const end = size.unknown ? limit : dataStart + size.value;
  if (end > limit) return null;
  return { id: id.value, start: i, dataStart, end, unknown: size.unknown };
}

function ebmlDocType(b: Uint8Array): string | null {
  const head = element(b, 0, b.length);
  if (!head || head.id !== 0x1a45dfa3) return null;
  for (let i = head.dataStart; i < head.end;) {
    const e = element(b, i, head.end);
    if (!e) return null;
    if (e.id === 0x4282) return ascii(b, e.dataStart, e.end - e.dataStart);
    i = e.end;
  }
  return null;
}

/** Rewrites an element as an EBML Void of the same total size, payload zeroed. */
function toVoid(b: Uint8Array, e: Element): void {
  const total = e.end - e.start;
  const m = Math.min(8, e.dataStart - e.start - 1);
  let size = total - 1 - m;
  b.fill(0, e.start, e.end);
  b[e.start] = 0xec;
  for (let k = m; k >= 1; k--) { b[e.start + k] = size % 256; size = Math.floor(size / 256); }
  b[e.start + 1] = b[e.start + 1]! | (0x80 >> (m - 1));
}

/** A Tags element whose children are only Tag, Void and CRC-32 elements that fill it exactly: not a stray byte match. */
function isTagsElement(b: Uint8Array, e: Element): boolean {
  if (e.unknown) return false;
  let j = e.dataStart;
  while (j < e.end) {
    const c = element(b, j, e.end);
    if (!c || c.unknown || (c.id !== 0x7373 && c.id !== 0xec && c.id !== 0xbf)) return false;
    j = c.end;
  }
  return j === e.end;
}

/**
 * Matroska Tags can hold free-form values (a recording location among them): they become Void elements. Live
 * recordings write clusters of unknown size that cannot be stepped over, so the whole file is searched for Tags.
 */
function scrubWebm(input: Uint8Array): ScrubbedMedia {
  const b = new Uint8Array(input);
  if (!element(b, 0, b.length)) damaged();
  for (let i = 0; i + 4 <= b.length; i++) {
    if (b[i] !== 0x12 || b[i + 1] !== 0x54 || b[i + 2] !== 0xc3 || b[i + 3] !== 0x67) continue;
    const e = element(b, i, b.length);
    if (!e || !isTagsElement(b, e)) continue;
    toVoid(b, e);
    i = e.end - 1;
  }
  return { bytes: b, mime: "video/webm", kind: "video", width: null, height: null, durationMs: null };
}

/* ------------------------------------------------------------------ */
/* Entry point                                                          */
/* ------------------------------------------------------------------ */

/**
 * Checks what an upload really is and strips what could locate the person who made it. Throws a SocialError with a
 * sentence to show for anything unsupported, mislabelled or damaged.
 */
export function scrubMedia(bytes: Uint8Array, declaredMime: string): ScrubbedMedia {
  if (!bytes || bytes.length === 0) throw new SocialError("empty", "That file is empty.");
  const sniffed = sniffMedia(bytes);
  if (!sniffed) throw unsupported();
  const refusal = REFUSED[sniffed];
  if (refusal) throw new SocialError(refusal.code, refusal.message, 415);
  const declared = (declaredMime ?? "").split(";")[0]!.trim().toLowerCase();
  // An empty or generic type is common from some pickers: the bytes decide then.
  if (declared && declared !== "application/octet-stream" && !DECLARED[declared]?.includes(sniffed)) {
    throw new SocialError("type_mismatch", "That file is not the type it says it is. Upload the original photo or clip.", 415);
  }
  switch (sniffed) {
    case "jpeg": return scrubJpeg(bytes);
    case "png": return scrubPng(bytes);
    case "webp": return scrubWebp(bytes);
    case "mp4": case "mov": return scrubIsoMedia(bytes, sniffed);
    case "webm": return scrubWebm(bytes);
    default: throw unsupported();
  }
}
