import { readFile } from "node:fs/promises";
import path from "node:path";

/** The brand faces, as the image renderer wants them: a family name, the file's bytes, its weight and style. */
export interface OgFont { name: string; data: ArrayBuffer; weight: 400 | 500 | 600; style: "normal" | "italic" }

export const FACE = { display: "Instrument Serif", text: "Hanken Grotesk", mono: "DM Mono" } as const;

const FILES: { file: string; name: string; weight: OgFont["weight"]; style: OgFont["style"] }[] = [
  // Order matters for glyphs a face lacks: the renderer falls back through this list. Hanken Grotesk carries
  // Vietnamese ("Hội An", "Huế"); Instrument Serif and DM Mono do not, so it comes before them.
  { file: "HankenGrotesk-Regular.ttf", name: FACE.text, weight: 400, style: "normal" },
  { file: "HankenGrotesk-SemiBold.ttf", name: FACE.text, weight: 600, style: "normal" },
  { file: "InstrumentSerif-Regular.ttf", name: FACE.display, weight: 400, style: "normal" },
  { file: "InstrumentSerif-Italic.ttf", name: FACE.display, weight: 400, style: "italic" },
  { file: "DMMono-Regular.ttf", name: FACE.mono, weight: 400, style: "normal" },
  { file: "DMMono-Medium.ttf", name: FACE.mono, weight: 500, style: "normal" },
];

/** Where the font files sit. The app runs from apps/web (dev and `next start`), so the path is project-relative. */
export const FONT_DIR = path.join(process.cwd(), "src", "app", "_og", "fonts");

const holder = globalThis as typeof globalThis & { __ogFonts?: Promise<OgFont[]> };

/** Reads the six files once per server process; a failed read is retried on the next image, not cached. */
export function ogFonts(): Promise<OgFont[]> {
  holder.__ogFonts ??= Promise.all(
    FILES.map(async (f) => {
      const buf = await readFile(path.join(FONT_DIR, f.file));
      return { name: f.name, weight: f.weight, style: f.style, data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
    }),
  ).catch((err: unknown) => {
    holder.__ogFonts = undefined;
    throw err;
  });
  return holder.__ogFonts;
}
