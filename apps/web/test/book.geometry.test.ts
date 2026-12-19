import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { A5_TRIM_MM, BLEED_MM, MIN_PRINT_PAGES, SAFETY_MM, coverSize, gutterMm, interiorPageSize, spineWidthMm } from "@trip/social";
import { GOOD_PRINT_PPI, MIN_PRINT_PPI, auditPlacements, effectivePpi } from "../src/lib/media/printRes";

/*
 * The printed book's geometry, checked where it is written: the stylesheet. The numbers the printer's files must have
 * (trim plus 3.175 mm bleed, words inside the 12.7 mm safety margin, a cover wrap sized by the spine formula) live in
 * @trip/social; these tests fail if the CSS drifts away from them. The rendered files themselves are measured by the
 * worker (page count and size of each PDF) and by ImageAudit (photo resolution).
 */

const css = readFileSync(new URL("../src/app/share/[token]/book/book.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const coverPage = readFileSync(new URL("../src/app/share/[token]/book/print/cover/page.tsx", import.meta.url), "utf8");
const interiorPage = readFileSync(new URL("../src/app/share/[token]/book/print/interior/page.tsx", import.meta.url), "utf8");

type Rules = Map<string, Map<string, string>>;
function parse(text: string): Rules {
  const rules: Rules = new Map();
  for (const m of text.matchAll(/([^{}@][^{}]*)\{([^{}]*)\}/g)) {
    for (const sel of m[1]!.split(",").map((x) => x.trim().replace(/\s+/g, " ")).filter(Boolean)) {
      const props = rules.get(sel) ?? new Map<string, string>();
      for (const d of m[2]!.split(";")) {
        const i = d.indexOf(":");
        if (i > 0) props.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
      }
      rules.set(sel, props);
    }
  }
  return rules;
}
const rules = parse(css);
const mm = (v: string | undefined): number => {
  const m = /^(-?[\d.]+)mm$/.exec(v ?? "");
  if (!m) throw new Error(`not a millimetre length: ${v}`);
  return Number(m[1]);
};
const prop = (sel: string, name: string): string => {
  const v = rules.get(sel)?.get(name);
  if (v === undefined) throw new Error(`${sel} has no ${name}`);
  return v;
};
const atPage = (name: string): { w: number; h: number } => {
  const m = new RegExp(`@page ${name}\\s*\\{[^}]*size:\\s*([\\d.]+)mm\\s+([\\d.]+)mm`).exec(css);
  if (!m) throw new Error(`no @page ${name}`);
  return { w: Number(m[1]), h: Number(m[2]) };
};

describe("page sizes in the stylesheet", () => {
  it("is A5 on screen and trim plus bleed in the print files, from the printer's numbers", () => {
    expect(atPage("tsbook")).toEqual({ w: A5_TRIM_MM.width, h: A5_TRIM_MM.height });
    const bleed = interiorPageSize();
    expect(atPage("tsbleed")).toEqual({ w: bleed.widthMm, h: bleed.heightMm });
    expect(mm(prop(".tsb-print", "--bleed"))).toBe(BLEED_MM);
    expect(prop(".tsb-print .tsb-page", "width")).toBe(`calc(${A5_TRIM_MM.width}mm + 2 * var(--bleed))`);
    expect(prop(".tsb-print .tsb-page", "height")).toBe(`calc(${A5_TRIM_MM.height}mm + 2 * var(--bleed))`);
    for (const side of ["--bt", "--br", "--bb", "--bl"]) expect(prop(".tsb-print .tsb-page", side)).toBe("var(--bleed)");
    expect([prop(".tsb-page", "width"), prop(".tsb-page", "height")]).toEqual([`${A5_TRIM_MM.width}mm`, `${A5_TRIM_MM.height}mm`]);
    expect(prop(".tsb-print .tsb-page", "page")).toBe("tsbleed");
  });

  it("lays the wraparound cover out as back panel, spine, front panel, each at trim size, with bleed on the outer edges only", () => {
    expect(mm(prop(".tsb-panel", "width"))).toBe(A5_TRIM_MM.width);
    expect(mm(prop(".tsb-panel", "height"))).toBe(A5_TRIM_MM.height);
    expect(prop(".tsb-panel", "top")).toBe("var(--bleed)");
    // Back: bleed on its left, top and bottom; front: on its right, top and bottom; nothing runs into the spine.
    expect(prop(".tsb-panel-back", "left")).toBe("var(--bleed)");
    expect(prop(".tsb-panel-back", "--br")).toBe("0mm");
    expect(prop(".tsb-panel-front", "--bl")).toBe("0mm");
    expect(prop(".tsb-panel-front", "left")).toBe("calc(var(--bleed) + 148mm + var(--spine))");
    expect(prop(".tsb-spine", "left")).toBe("calc(var(--bleed) + 148mm)");
    expect(prop(".tsb-spine", "width")).toBe("var(--spine)");
    // The page sets the spread's size and --spine from the one tested function.
    expect(coverPage).toContain("coverSize(t.billedPages)");
    expect(coverPage).toContain("--spine");
    expect(coverPage).toContain("size.widthMm");
    expect(interiorPage).toContain("minPages: MIN_PRINT_PAGES");
    expect(interiorPage).toContain("gutterMm(interior.length)");
  });

  it("makes the spread exactly as wide as two covers, two bleeds and the spine", () => {
    for (const pages of [MIN_PRINT_PAGES, 48, 100, 300]) {
      const c = coverSize(pages);
      const panels = 2 * A5_TRIM_MM.width;
      expect(c.widthMm).toBeCloseTo(panels + 2 * BLEED_MM + spineWidthMm(pages), 3);
      expect(c.heightMm).toBeCloseTo(A5_TRIM_MM.height + 2 * BLEED_MM, 3);
    }
  });
});

describe("words stay inside the safety margin", () => {
  // Offsets from the trim edge, in mm. Photos and backgrounds are meant to run into the bleed; words are not.
  const wordsAt: [selector: string, names: string[]][] = [
    [".tsb-body", ["top", "bottom"]],
    [".tsb-brand", ["top", "left"]],
    [".tsb-cover-words", ["left", "right", "bottom"]],
    [".tsb-cover-plain .tsb-cover-map", ["top", "left", "right"]],
    [".tsb-back-words", ["left", "right"]],
    [".tsb-backcover .tsb-brand", ["top"]],
    [".tsb-back-foot", ["left", "right", "bottom"]],
    [".tsb-print .tsb-folio", ["bottom"]],
  ];

  it.each(wordsAt)("%s", (selector, names) => {
    for (const name of names) expect(mm(prop(selector, name)), `${selector} ${name}`).toBeGreaterThanOrEqual(SAFETY_MM);
  });

  it("keeps the page margins (outer and the inside margin the binding eats) at or beyond it, for every page count", () => {
    expect(mm(prop(".tsb", "--out"))).toBeGreaterThanOrEqual(SAFETY_MM);
    expect(mm(prop(".tsb", "--in"))).toBeGreaterThanOrEqual(SAFETY_MM);
    // The print page widens the inside margin with Lulu's table, and never below the screen book's.
    for (const pages of [32, 60, 61, 150, 151, 400, 401, 600, 800]) expect(Math.max(18, gutterMm(pages))).toBeGreaterThanOrEqual(SAFETY_MM);
    expect(interiorPage).toContain("Math.max(18, gutterMm(");
    // Recto pages are bound on the left, verso on the right: the wide margin is always the inside one.
    expect(prop(".tsb-recto .tsb-body", "left")).toBe("var(--in)");
    expect(prop(".tsb-recto .tsb-body", "right")).toBe("var(--out)");
    expect(prop(".tsb-verso .tsb-body", "left")).toBe("var(--out)");
    expect(prop(".tsb-verso .tsb-body", "right")).toBe("var(--in)");
  });

  it("runs photos, covers and shading into the bleed on the outer sides, not the binding side", () => {
    expect(prop(".tsb-recto .tsb-bleed", "right")).toBe("calc(-1 * var(--br))");
    expect(prop(".tsb-verso .tsb-bleed", "left")).toBe("calc(-1 * var(--bl))");
    expect(prop(".tsb-bleed", "top")).toBe("calc(-1 * var(--bt))");
    expect(prop(".tsb-cover-img", "top")).toBe("calc(-1 * var(--bt))");
    expect(prop(".tsb-cover-shade", "bottom")).toBe("calc(-1 * var(--bb))");
    expect(prop(".tsb-trim", "top")).toBe("var(--bt)");
    expect(prop(".tsb-trim", "left")).toBe("var(--bl)");
  });
});

describe("photo resolution for print", () => {
  it("is the dots per inch of a picture drawn to cover its box", () => {
    // 2560 px across a full 154.35 mm bleed page is about 421 dpi; 1000 px across it is about 165.
    expect(effectivePpi({ naturalWidth: 2560, naturalHeight: 1707, widthMm: 154.35, heightMm: 134 })).toBeGreaterThan(GOOD_PRINT_PPI);
    expect(Math.round(effectivePpi({ naturalWidth: 1000, naturalHeight: 1500, widthMm: 154.35, heightMm: 134 })!)).toBe(165);
    // Cover means the larger scale wins: a wide photo in a tall box is limited by its height.
    expect(Math.round(effectivePpi({ naturalWidth: 3000, naturalHeight: 1000, widthMm: 100, heightMm: 100 })!)).toBe(254);
    expect(effectivePpi({ naturalWidth: 0, naturalHeight: 10, widthMm: 10, heightMm: 10 })).toBeNull();
    expect(effectivePpi({ naturalWidth: 10, naturalHeight: 10, widthMm: 0, heightMm: 10 })).toBeNull();
  });

  it("flags what is below 150 dpi and reports the lowest", () => {
    const a = auditPlacements([
      { naturalWidth: 2560, naturalHeight: 1920, widthMm: 148, heightMm: 128 },
      { naturalWidth: 480, naturalHeight: 360, widthMm: 148, heightMm: 128 },
      { naturalWidth: 640, naturalHeight: 640, widthMm: 60, heightMm: 60 },
      { naturalWidth: 0, naturalHeight: 0, widthMm: 60, heightMm: 60 },
    ]);
    expect(a).toEqual({ images: 3, low: 1, minPpi: 71 });
    expect(MIN_PRINT_PPI).toBe(150);
    expect(auditPlacements([])).toEqual({ images: 0, low: 0, minPpi: null });
  });
});
