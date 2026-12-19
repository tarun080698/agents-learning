import { describe, expect, it } from "vitest";
import { SocialError } from "../src/db";
import { scrubMedia, sniffMedia } from "../src/scrub";

/* ------------------------------------------------------------------ */
/* Byte builders                                                        */
/* ------------------------------------------------------------------ */

type Part = number[] | Uint8Array | string;
const str = (s: string): number[] => [...s].map((c) => c.charCodeAt(0) & 0xff);
const bytes = (...parts: Part[]): Uint8Array => Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? str(p) : [...p])));
const u16 = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const u32le = (n: number): number[] => u32(n).reverse();
const latin1 = (b: Uint8Array): string => String.fromCharCode(...b);
const has = (b: Uint8Array, needle: Part): boolean => {
  const n = bytes(needle);
  outer: for (let i = 0; i + n.length <= b.length; i++) {
    for (let k = 0; k < n.length; k++) if (b[i + k] !== n[k]) continue outer;
    return true;
  }
  return false;
};
const be32 = (b: Uint8Array, i: number): number => ((b[i]! << 24) >>> 0) + ((b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!);

function refused(fn: () => unknown): SocialError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(SocialError);
    return err as SocialError;
  }
  throw new Error("expected a refusal");
}

/* ------------------------------------------------------------------ */
/* JPEG                                                                 */
/* ------------------------------------------------------------------ */

const seg = (marker: number, payload: Part[]): number[] => { const p = bytes(...payload); return [0xff, marker, ...u16(p.length + 2), ...p]; };

/** Paris, 48°51'29.94"N 2°17'40.2"E, as EXIF GPS rationals. */
const GPS_LAT = [...u32(48), ...u32(1), ...u32(51), ...u32(1), ...u32(2994), ...u32(100)];
const GPS_LON = [...u32(2), ...u32(1), ...u32(17), ...u32(1), ...u32(402), ...u32(10)];

/** A big-endian EXIF block: IFD0 (Orientation, GPS pointer) and a GPS IFD with latitude and longitude. */
function exif(orientation: number): number[] {
  const ifd0 = 8;
  const gps = ifd0 + 2 + 2 * 12 + 4; // 38
  const latAt = gps + 2 + 4 * 12 + 4; // 92
  const lonAt = latAt + 24;
  return [
    ...str("Exif\0\0"), ...str("MM"), ...u16(42), ...u32(ifd0),
    ...u16(2),
    ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0,
    ...u16(0x8825), ...u16(4), ...u32(1), ...u32(gps),
    ...u32(0),
    ...u16(4),
    ...u16(0x0001), ...u16(2), ...u32(2), ...str("N\0"), 0, 0,
    ...u16(0x0002), ...u16(5), ...u32(3), ...u32(latAt),
    ...u16(0x0003), ...u16(2), ...u32(2), ...str("E\0"), 0, 0,
    ...u16(0x0004), ...u16(5), ...u32(3), ...u32(lonAt),
    ...u32(0),
    ...GPS_LAT, ...GPS_LON,
  ];
}

const APP0 = seg(0xe0, ["JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0]]);
const ICC = seg(0xe2, ["ICC_PROFILE\0", [1, 1], "fake-icc-profile-bytes"]);
const MPF = seg(0xe2, ["MPF\0", "MM", u16(42), u32(8)]);
const XMP = seg(0xe1, ["http://ns.adobe.com/xap/1.0/\0", '<x:xmpmeta><rdf:Description exif:GPSLatitude="48,51.499N"/></x:xmpmeta>']);
const IPTC = seg(0xed, ["Photoshop 3.0\0", "8BIM", [0x04, 0x04], [0, 0], u32(20), [0x1c, 0x02, 0x5a], u16(5), "Paris", [0, 0, 0, 0, 0, 0, 0, 0]]);
const COM = seg(0xfe, ["shot from home"]);
const C2PA = seg(0xeb, ["JP", [0, 0], "jumb", "c2pa GPS assertion"]);
const DQT = seg(0xdb, [[0], new Uint8Array(64).fill(1)]);
const SOF0 = seg(0xc0, [[8], u16(480), u16(640), [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]]);
const DHT = seg(0xc4, [[0], new Uint8Array(16).fill(0), [0]]);
const SOS = seg(0xda, [[3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0]]);
const SCAN = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0x78];
const EOI = [0xff, 0xd9];

function jpeg(orientation = 6): Uint8Array {
  return bytes([0xff, 0xd8], APP0, seg(0xe1, [exif(orientation)]), XMP, ICC, MPF, IPTC, COM, C2PA, DQT, SOF0, DHT, SOS, SCAN, EOI, "SEFT trailer lat=48.8584 lon=2.2945");
}

/** The marker list of a JPEG, checking every segment length lands on the next marker and the file ends at EOI. */
function jpegSegments(b: Uint8Array): { marker: number; bytes: Uint8Array }[] {
  expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
  const out: { marker: number; bytes: Uint8Array }[] = [];
  let i = 2;
  for (;;) {
    expect(b[i]).toBe(0xff);
    const marker = b[i + 1]!;
    if (marker === 0xd9) { expect(i + 2).toBe(b.length); return out; }
    const end = i + 2 + ((b[i + 2]! << 8) | b[i + 3]!);
    expect(end).toBeLessThanOrEqual(b.length);
    out.push({ marker, bytes: b.subarray(i, end) });
    i = end;
    if (marker === 0xda) while (!(b[i] === 0xff && b[i + 1] !== 0 && !(b[i + 1]! >= 0xd0 && b[i + 1]! <= 0xd7))) i++;
  }
}

describe("JPEG", () => {
  it("drops EXIF GPS, XMP, IPTC, comments, C2PA, the MPF index and the trailer, and keeps the image intact", () => {
    const input = jpeg(6);
    expect(has(input, GPS_LAT)).toBe(true);
    const out = scrubMedia(input, "image/jpeg");
    expect(out).toMatchObject({ mime: "image/jpeg", kind: "image" });

    for (const gone of [GPS_LAT, GPS_LON, "GPSLatitude", "Paris", "shot from home", "c2pa", "MPF\0", "SEFT", [0x88, 0x25]]) expect(has(out.bytes, gone)).toBe(false);

    const segs = jpegSegments(out.bytes);
    expect(segs.map((s) => s.marker)).toEqual([0xe0, 0xe1, 0xe2, 0xdb, 0xc0, 0xc4, 0xda]);
    // Kept segments are byte-identical, and the scan data with its stuffing and restart marker is untouched.
    for (const kept of [APP0, ICC, DQT, SOF0, DHT, SOS]) expect(has(out.bytes, kept)).toBe(true);
    expect(has(out.bytes, [...SOS, ...SCAN, ...EOI])).toBe(true);
  });

  it("keeps only the orientation, in a fresh EXIF block, so phone photos are not shown sideways", () => {
    const out = scrubMedia(jpeg(6), "image/jpeg");
    const app1 = jpegSegments(out.bytes).find((s) => s.marker === 0xe1)!;
    expect(app1.bytes.length).toBe(36);
    expect(latin1(app1.bytes.subarray(4, 10))).toBe("Exif\0\0");
    expect([...app1.bytes.subarray(20, 30)]).toEqual([0x01, 0x12, 0x00, 0x03, 0, 0, 0, 1, 0, 6]);
    // 640x480 stored, rotated a quarter turn for display.
    expect(out).toMatchObject({ width: 480, height: 640 });
  });

  it("drops EXIF entirely when the photo is already upright", () => {
    const out = scrubMedia(jpeg(1), "image/jpeg");
    expect(jpegSegments(out.bytes).some((s) => s.marker === 0xe1)).toBe(false);
    expect(has(out.bytes, "Exif")).toBe(false);
    expect(out).toMatchObject({ width: 640, height: 480 });
  });

  it("refuses a JPEG whose segment lengths run past the end", () => {
    const bad = bytes([0xff, 0xd8], [0xff, 0xe1, 0x40, 0x00], "Exif");
    expect(refused(() => scrubMedia(bad, "image/jpeg")).code).toBe("damaged");
  });
});

/* ------------------------------------------------------------------ */
/* PNG                                                                  */
/* ------------------------------------------------------------------ */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Uint8Array): number => { let c = 0xffffffff; for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, ...data: Part[]): number[] => { const body = bytes(type, ...data); return [...u32(body.length - 4), ...body, ...u32(crc32(body))]; };

describe("PNG", () => {
  it("drops eXIf and text chunks and the bytes after IEND, keeping every other chunk with a valid CRC", () => {
    const input = bytes(
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      chunk("IHDR", u32(300), u32(200), [8, 6, 0, 0, 0]),
      chunk("tEXt", "Comment\0home address"),
      chunk("eXIf", "MM", u16(42), u32(8), GPS_LAT),
      chunk("iTXt", "XML:com.adobe.xmp\0\0\0\0\0", "exif:GPSLatitude"),
      chunk("zTXt", "Location\0", [0], "compressed"),
      chunk("IDAT", [0x78, 0x9c, 1, 2, 3]),
      chunk("IEND"),
      "trailing GPS data",
    );
    const out = scrubMedia(input, "image/png");
    expect(out).toMatchObject({ mime: "image/png", kind: "image", width: 300, height: 200 });
    const types: string[] = [];
    let i = 8;
    while (i < out.bytes.length) {
      const len = be32(out.bytes, i);
      const body = out.bytes.subarray(i + 4, i + 8 + len);
      expect(be32(out.bytes, i + 8 + len)).toBe(crc32(body));
      types.push(latin1(body.subarray(0, 4)));
      i += 12 + len;
    }
    expect(i).toBe(out.bytes.length);
    expect(types).toEqual(["IHDR", "IDAT", "IEND"]);
    for (const gone of [GPS_LAT, "home address", "GPSLatitude", "Location", "trailing"]) expect(has(out.bytes, gone)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* WebP                                                                 */
/* ------------------------------------------------------------------ */

const riffChunk = (fourcc: string, ...data: Part[]): number[] => { const body = bytes(...data); return [...str(fourcc), ...u32le(body.length), ...body, ...(body.length & 1 ? [0] : [])]; };
const webp = (...chunks: number[][]): Uint8Array => { const body = bytes("WEBP", ...chunks); return bytes("RIFF", u32le(body.length), body); };

describe("WebP", () => {
  it("drops EXIF and XMP chunks, clears their VP8X flags and fixes the RIFF size", () => {
    const input = webp(
      riffChunk("VP8X", [0x1c, 0, 0, 0], [99, 0, 0], [49, 0, 0]),
      riffChunk("ALPH", [0, 1, 2]),
      riffChunk("VP8L", [0x2f, 0, 0, 0, 0], "pixels!"),
      riffChunk("EXIF", "MM", u16(42), u32(8), GPS_LAT, [7]),
      riffChunk("XMP ", "<x:xmpmeta>exif:GPSLatitude</x:xmpmeta>"),
    );
    const out = scrubMedia(input, "image/webp");
    expect(out).toMatchObject({ mime: "image/webp", kind: "image", width: 100, height: 50 });
    const b = out.bytes;
    expect(latin1(b.subarray(0, 4))).toBe("RIFF");
    expect(b[4]! | (b[5]! << 8) | (b[6]! << 16) | (b[7]! << 24)).toBe(b.length - 8);
    const fourccs: string[] = [];
    let i = 12;
    while (i < b.length) {
      const size = b[i + 4]! | (b[i + 5]! << 8) | (b[i + 6]! << 16) | (b[i + 7]! << 24);
      fourccs.push(latin1(b.subarray(i, i + 4)));
      i += 8 + size + (size & 1);
    }
    expect(i).toBe(b.length);
    expect(fourccs).toEqual(["VP8X", "ALPH", "VP8L"]);
    expect(b[20]).toBe(0x10); // alpha kept, EXIF and XMP flags cleared
    for (const gone of [GPS_LAT, "GPSLatitude"]) expect(has(b, gone)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* MP4 / MOV                                                            */
/* ------------------------------------------------------------------ */

const box = (type: string, ...payload: Part[]): number[] => { const body = bytes(...payload); return [...u32(8 + body.length), ...str(type), ...body]; };
const full = (type: string, ...payload: Part[]): number[] => box(type, u32(0), ...payload);
const keyIndex = (n: number): string => String.fromCharCode(0, 0, 0, n);
const ISO = "+48.8584+002.2945+035.000/";
const ROTATE_90 = [...u32(0), ...u32(0x00010000), ...u32(0), ...u32(0xffff0000), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];

function tkhd(id: number, matrix: number[], w: number, h: number): number[] {
  return box("tkhd", u32(7), u32(0), u32(0), u32(id), u32(0), u32(5000), new Uint8Array(8), u16(0), u16(0), u16(0), u16(0), matrix, u32(w * 65536), u32(h * 65536));
}
function stbl(format: string, sizes: number[], perChunk: number, offset: number): number[] {
  return box("stbl",
    full("stsd", u32(1), box(format, new Uint8Array(8))),
    full("stsz", u32(0), u32(sizes.length), ...sizes.map(u32)),
    full("stsc", u32(1), u32(1), u32(perChunk), u32(1)),
    full("stco", u32(1), u32(offset)));
}
const trak = (id: number, handler: string, format: string, sizes: number[], offset: number, dims: [number, number] = [0, 0], matrix = ROTATE_90): number[] =>
  box("trak", tkhd(id, matrix, dims[0], dims[1]), box("mdia", full("hdlr", u32(0), handler, new Uint8Array(12), "handler\0"), box("minf", stbl(format, sizes, sizes.length, offset))));

const VIDEO = "VIDEOFRAME-0001!";
const GPS_SAMPLES = ["GPS5:48.8584N..", "GPS5:2.2945E..."].map((s) => s.padEnd(16, "."));

function mp4(brand = "isom", opts: { video?: boolean } = {}): Uint8Array {
  const ftyp = box("ftyp", brand, u32(0x200), brand, "iso2", "mp41");
  const mdat = box("mdat", VIDEO, ...GPS_SAMPLES);
  const videoAt = ftyp.length + 8;
  const gpsAt = videoAt + VIDEO.length;
  const mvhd = full("mvhd", u32(0), u32(0), u32(1000), u32(5000), u32(0x00010000), u16(0x0100), new Uint8Array(10), new Uint8Array(36), new Uint8Array(24), u32(3));
  const udta = box("udta",
    box("\u00a9xyz", u16(ISO.length), u16(0x15c7), ISO),
    full("loci", u16(0x15c7), "Eiffel Tower\0", [0], u32(0x0002_4b85), u32(0x0030_dbc0), u32(0x0023_0000), "earth\0", "\0"),
    box("\u00a9nam", u16(7), u16(0x15c7), "My trip"),
    u32(0)); // QuickTime's 4-byte terminator
  const meta = box("meta",
    full("hdlr", u32(0), "mdta", new Uint8Array(12), "\0"),
    full("keys", u32(2), box("mdta", "com.apple.quicktime.location.ISO6709"), box("mdta", "com.apple.quicktime.make")),
    box("ilst",
      box(keyIndex(1), box("data", u32(1), u32(0), ISO)),
      box(keyIndex(2), box("data", u32(1), u32(0), "Apple"))));
  const xmp = box("uuid", [0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac], "<x:xmpmeta>exif:GPSLatitude=48.8584</x:xmpmeta>");
  const moov = box("moov", mvhd,
    ...(opts.video === false ? [] : [trak(1, "vide", "avc1", [VIDEO.length], videoAt, [1920, 1080])]),
    trak(2, "meta", "gpmd", GPS_SAMPLES.map((s) => s.length), gpsAt),
    udta, meta);
  return bytes(ftyp, mdat, moov, xmp);
}

/** Walks a box tree, checking each size lands inside its parent; returns the types it saw, depth-first. */
function walk(b: Uint8Array, from: number, to: number, into = new Set(["moov", "trak", "mdia", "minf", "stbl", "udta"])): string[] {
  const seen: string[] = [];
  let i = from;
  while (i + 8 <= to) {
    const size = be32(b, i);
    if (size === 0) break;
    expect(i + size).toBeLessThanOrEqual(to);
    const type = latin1(b.subarray(i + 4, i + 8));
    seen.push(type);
    if (into.has(type)) seen.push(...walk(b, i + 8, i + size, into));
    i += size;
  }
  return seen;
}

describe("MP4 / MOV", () => {
  it("neutralises location in place: same size, valid boxes, sample offsets untouched", () => {
    const input = mp4();
    expect(has(input, "+48.8584")).toBe(true);
    const out = scrubMedia(input, "video/mp4");
    expect(out).toMatchObject({ mime: "video/mp4", kind: "video", durationMs: 5000, width: 1080, height: 1920 });
    const b = out.bytes;
    expect(b.length).toBe(input.length);
    expect(input).not.toBe(b); // the caller's buffer is not modified
    expect(has(input, "+48.8584")).toBe(true);

    for (const gone of ["+48.8584", "48.8584", "Eiffel", "GPS5", "GPSLatitude"]) expect(has(b, gone)).toBe(false);
    // ©xyz, loci and the XMP uuid became free boxes of the same size; other metadata stays.
    const types = walk(b, 0, b.length);
    expect(types).not.toContain("\u00a9xyz");
    expect(types).not.toContain("loci");
    expect(types.filter((t) => t === "free")).toHaveLength(3);
    expect(types).toContain("\u00a9nam");
    for (const kept of ["My trip", "Apple", VIDEO, "com.apple.quicktime.make"]) expect(has(b, kept)).toBe(true);
    // Everything outside the location payloads is byte-identical.
    let changed = 0;
    for (let i = 0; i < b.length; i++) if (b[i] !== input[i]) changed++;
    expect(changed).toBeGreaterThan(0);
    const videoEnd = be32(input, 0) + 8 + VIDEO.length; // ftyp, mdat header, the video sample
    expect(latin1(b.subarray(0, videoEnd))).toBe(latin1(input.subarray(0, videoEnd)));
    expect(b.subarray(videoEnd, videoEnd + 32).every((x) => x === 0)).toBe(true); // the GPS track's samples
  });

  it("labels QuickTime as video/quicktime and accepts it under either video mime", () => {
    const mov = mp4("qt  ");
    expect(sniffMedia(mov)).toBe("mov");
    expect(scrubMedia(mov, "video/quicktime").mime).toBe("video/quicktime");
    expect(scrubMedia(mov, "video/mp4").mime).toBe("video/quicktime");
  });

  it("refuses a container with no video track", () => {
    expect(refused(() => scrubMedia(mp4("isom", { video: false }), "video/mp4")).code).toBe("no_video");
  });
});

/** A fragmented MP4: empty sample tables in moov, samples described by moof/traf/trun, a GPS track among them. */
function fragmented(): Uint8Array {
  const ftyp = box("ftyp", "iso5", u32(0), "iso5", "iso6", "dash");
  const mvhd = full("mvhd", u32(0), u32(0), u32(1000), u32(2000), u32(0x00010000), u16(0x0100), new Uint8Array(10), new Uint8Array(36), new Uint8Array(24), u32(3));
  const moov = box("moov", mvhd,
    trak(1, "vide", "avc1", [], 0, [1280, 720], [...u32(0x00010000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x00010000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)]),
    trak(2, "meta", "gpmd", [], 0),
    box("mvex", full("trex", u32(1), u32(1), u32(0), u32(0), u32(0)), full("trex", u32(2), u32(1), u32(0), u32(16), u32(0))));
  const moofWith = (videoAt: number, gpsAt: number): number[] => box("moof",
    full("mfhd", u32(1)),
    box("traf", box("tfhd", u32(0x020000), u32(1)), box("trun", u32(0x000201), u32(1), u32(videoAt), u32(VIDEO.length))),
    // No per-sample sizes and no default in tfhd: the size comes from trex.
    box("traf", box("tfhd", u32(0x020000), u32(2)), box("trun", u32(0x000001), u32(2), u32(gpsAt)), box("udta", box("\u00a9xyz", u16(ISO.length), u16(0), ISO))));
  const len = moofWith(0, 0).length;
  const moof = moofWith(len + 8, len + 8 + VIDEO.length);
  return bytes(ftyp, moov, moof, box("mdat", VIDEO, ...GPS_SAMPLES));
}

/** A dashcam clip: GPS blocks as `free` boxes inside mdat, indexed from a `gps ` box in moov. */
function dashcam(): Uint8Array {
  const ftyp = box("ftyp", "isom", u32(0), "isom", "mp41");
  const nmea = "A,4851.4999,N,00217.6700,E,23.5,";
  const gpsBlock = box("free", "GPS ", nmea);
  const mdat = box("mdat", VIDEO, gpsBlock);
  const videoAt = ftyp.length + 8;
  const blockAt = videoAt + VIDEO.length;
  const mvhd = full("mvhd", u32(0), u32(0), u32(1000), u32(1000), u32(0x00010000), u16(0x0100), new Uint8Array(10), new Uint8Array(36), new Uint8Array(24), u32(2));
  // The second index entry points at video data: it has no GPS signature and must be left alone.
  const gps = box("gps ", u32(0x101), u32(0x20261218), u32(blockAt), u32(gpsBlock.length), u32(videoAt), u32(VIDEO.length));
  return bytes(ftyp, mdat, box("moov", mvhd, trak(1, "vide", "avc1", [VIDEO.length], videoAt, [1920, 1080]), gps));
}

describe("MP4 fragments and dashcams", () => {
  it("zeroes a GPS track's samples in moof fragments and scrubs metadata inside them", () => {
    const input = fragmented();
    const out = scrubMedia(input, "video/mp4");
    expect(out).toMatchObject({ kind: "video", width: 1280, height: 720, durationMs: 2000 });
    expect(out.bytes.length).toBe(input.length);
    for (const gone of ["GPS5", "+48.8584"]) expect(has(out.bytes, gone)).toBe(false);
    expect(has(out.bytes, VIDEO)).toBe(true);
    const types = walk(out.bytes, 0, out.bytes.length, new Set(["moov", "moof", "traf", "udta"]));
    expect(types).not.toContain("\u00a9xyz");
    expect(types.filter((t) => t === "trun")).toHaveLength(2);
  });

  it("refuses a fragmented GPS track whose sample sizes cannot be found", () => {
    const input = fragmented();
    // Drop the trex default for the GPS track (track 2 -> 9): its trun has no sizes of its own.
    const at = latin1(input).lastIndexOf("trex") + 8;
    input.set(u32(9), at);
    expect(refused(() => scrubMedia(input, "video/mp4")).code).toBe("location");
  });

  it("zeroes dashcam GPS blocks, neutralises the index and leaves video it points at alone", () => {
    const input = dashcam();
    const out = scrubMedia(input, "video/mp4");
    expect(out.bytes.length).toBe(input.length);
    for (const gone of ["4851.4999", "00217.6700", "GPS "]) expect(has(out.bytes, gone)).toBe(false);
    expect(has(out.bytes, VIDEO)).toBe(true);
    const types = walk(out.bytes, 0, out.bytes.length);
    expect(types).not.toContain("gps ");
    expect(types.filter((t) => t === "free")).toHaveLength(1); // the index; the block keeps its own free header
    expect(has(out.bytes, "free")).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* WebM                                                                 */
/* ------------------------------------------------------------------ */

const ebml = (id: number[], ...payload: Part[]): number[] => { const body = bytes(...payload); return [...id, 0x80 | body.length, ...body]; };
const webm = (doc: string): Uint8Array => bytes(
  ebml([0x1a, 0x45, 0xdf, 0xa3], ebml([0x42, 0x86], [1]), ebml([0x42, 0x82], doc)),
  [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
  ebml([0x15, 0x49, 0xa9, 0x66], ebml([0x2a, 0xd7, 0xb1], u16(1000))),
  ebml([0x12, 0x54, 0xc3, 0x67], ebml([0x73, 0x73], ebml([0x67, 0xc8], ebml([0x45, 0xa3], "LOCATION"), ebml([0x44, 0x87], ISO)))),
  [0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xe7, 0x81, 0x00],
);

describe("WebM", () => {
  it("turns Tags into a Void element of the same size", () => {
    const input = webm("webm");
    const out = scrubMedia(input, "video/webm");
    expect(out).toMatchObject({ mime: "video/webm", kind: "video" });
    expect(out.bytes.length).toBe(input.length);
    expect(has(out.bytes, "+48.8584")).toBe(false);
    expect(has(out.bytes, "LOCATION")).toBe(false);
    const tagsAt = latin1(input).indexOf("\x12\x54\xc3\x67");
    expect(out.bytes[tagsAt]).toBe(0xec);
    // The Void's size runs exactly to the cluster that followed the Tags.
    const sizeLen = 4;
    let size = out.bytes[tagsAt + 1]! & 0x0f;
    for (let k = 2; k <= sizeLen; k++) size = size * 256 + out.bytes[tagsAt + k]!;
    expect(latin1(out.bytes.subarray(tagsAt + 1 + sizeLen + size, tagsAt + 1 + sizeLen + size + 4))).toBe("\x1f\x43\xb6\x75");
  });
});

/** A live recording: unknown-size segment and cluster, a decoy Tags ID inside the frame data, real Tags at the end. */
const webmLive = (): Uint8Array => bytes(
  ebml([0x1a, 0x45, 0xdf, 0xa3], ebml([0x42, 0x82], "webm")),
  [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
  [0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
  ebml([0xa3], [0x81, 0, 0, 0x80], [0x12, 0x54, 0xc3, 0x67, 0x85], "FRAME"),
  ebml([0x12, 0x54, 0xc3, 0x67], ebml([0x73, 0x73], ebml([0x67, 0xc8], ebml([0x45, 0xa3], "LOCATION"), ebml([0x44, 0x87], ISO)))),
);

describe("WebM recorded live", () => {
  it("finds Tags after an unknown-size cluster and leaves look-alike bytes in frames alone", () => {
    const input = webmLive();
    const out = scrubMedia(input, "video/webm");
    expect(out.bytes.length).toBe(input.length);
    expect(has(out.bytes, "+48.8584")).toBe(false);
    expect(has(out.bytes, [0x12, 0x54, 0xc3, 0x67, 0x85, ...str("FRAME")])).toBe(true);
    const tagsAt = latin1(input).lastIndexOf("\x12\x54\xc3\x67");
    expect(out.bytes[tagsAt]).toBe(0xec);
  });
});

/* ------------------------------------------------------------------ */
/* What gets refused                                                    */
/* ------------------------------------------------------------------ */

describe("type checks", () => {
  const png = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], chunk("IHDR", u32(1), u32(1), [8, 6, 0, 0, 0]), chunk("IDAT", [0]), chunk("IEND"));
  const heic = bytes(box("ftyp", "heic", u32(0), "mif1", "heic"), box("meta", u32(0)));

  it("refuses bytes that do not match the declared type", () => {
    expect(refused(() => scrubMedia(png, "image/jpeg")).code).toBe("type_mismatch");
    expect(refused(() => scrubMedia(jpeg(), "video/mp4")).code).toBe("type_mismatch");
    expect(refused(() => scrubMedia(mp4(), "image/png")).code).toBe("type_mismatch");
    expect(refused(() => scrubMedia(png, "image/svg+xml")).code).toBe("type_mismatch");
  });

  it("refuses what it does not recognise, whatever the label says", () => {
    expect(refused(() => scrubMedia(bytes("<html><script>alert(1)</script>"), "image/jpeg")).code).toBe("unsupported_type");
    expect(refused(() => scrubMedia(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'), "image/svg+xml")).code).toBe("unsupported_type");
    expect(refused(() => scrubMedia(bytes("GIF89a", [1, 0, 1, 0, 0, 0, 0, 0x3b]), "image/gif")).status).toBe(415);
    expect(refused(() => scrubMedia(webm("matroska"), "video/x-matroska")).code).toBe("unsupported_type");
    expect(refused(() => scrubMedia(new Uint8Array(0), "image/png")).code).toBe("empty");
  });

  it("asks for a JPEG instead of a HEIC", () => {
    const err = refused(() => scrubMedia(heic, "image/heic"));
    expect(err.code).toBe("heic");
    expect(err.message).toMatch(/JPEG/);
  });

  it("trusts the bytes when the browser sent no type", () => {
    expect(scrubMedia(png, "").mime).toBe("image/png");
    expect(scrubMedia(png, "application/octet-stream").mime).toBe("image/png");
    expect(scrubMedia(png, "image/png; charset=binary").mime).toBe("image/png");
  });
});
