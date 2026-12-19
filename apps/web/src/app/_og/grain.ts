import { deflateSync } from "node:zlib";

/*
 * The paper grain the canvas cards lay over everything, as a small tiling PNG: the image renderer has no canvas,
 * but it repeats a background image. Same recipe as the cards (share-kit/paint.ts grainCanvas): seeded noise,
 * light and dark specks, faint alpha.
 */

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

type Pixel = (rnd: () => number) => [number, number, number, number];

function png(size: number, seed: number, pixel: Pixel): Buffer {
  let s = seed >>> 0;
  const rnd = (): number => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const row = size * 4 + 1;
  const raw = Buffer.alloc(row * size);
  for (let y = 0; y < size; y++) {
    raw[y * row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(rnd);
      const i = y * row + 1 + x * 4;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGBA, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0)),
  ]);
}

/** An RGBA PNG, `size` px square, of seeded noise: light and dark specks at low alpha. Exported for the test. */
export function grainPng(size = 180, strength = 34, seed = 1337): Buffer {
  return png(size, seed, (rnd) => {
    const v = rnd();
    if (rnd() > 0.16) return [0, 0, 0, 0];
    const a = v > 0.5 ? Math.round(strength * 0.8) : Math.round(strength * 0.6);
    return v > 0.5 ? [255, 250, 240, a] : [40, 34, 26, a];
  });
}

/** Worn ink: sparse specks of the paper's color, laid over a stamp so it looks pressed by hand. */
export function speckPng(rgb: readonly [number, number, number], size = 96, density = 0.07, seed = 7): Buffer {
  return png(size, seed, (rnd) => {
    const hit = rnd() < density;
    const a = rnd();
    return hit ? [rgb[0], rgb[1], rgb[2], Math.round(150 + a * 105)] : [0, 0, 0, 0];
  });
}

const tiles = new Map<string, string>();
const dataUrl = (key: string, make: () => Buffer): string => {
  let url = tiles.get(key);
  if (!url) { url = `data:image/png;base64,${make().toString("base64")}`; tiles.set(key, url); }
  return url;
};

/** The grain tile as a data URL, built once per process. */
export const grainUrl = (): string => dataUrl("grain", () => grainPng());

/** The worn-ink tile for a stamp on paper of color `hex` (#rrggbb). */
export function speckUrl(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  const rgb: [number, number, number] = m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : [244, 239, 229];
  return dataUrl(`speck:${rgb.join(",")}`, () => speckPng(rgb));
}
