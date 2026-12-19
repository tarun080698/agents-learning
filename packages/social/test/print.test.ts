import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PostDetail, PostMedia } from "@trip/protocol";
import {
  A5_BOOK, A5_TRIM_MM, BLEED_MM, MIN_PRINT_PAGES, SAFETY_MM, pagesPerInch, checkPrintRenderKey, coverSize, deletePrintFiles, gutterMm, interiorPageSize, isPrintPath, luluPrintProvider,
  mockPrintProvider, parseLuluWebhook, planBook, printFilePath, printProvider, printRenderKey, printedPages, signedPrintUrl, spineWidthMm, uploadPrintFile,
  verifyLuluWebhook,
} from "../src/index";

type BookPost = Parameters<typeof planBook>[0];

const photo = (id: string, dayIndex: number | null, kind: PostMedia["kind"] = "image"): PostMedia => ({
  id, kind, src: kind === "embed" ? null : `/api/media/${id}`, alt: "", width: 1600, height: 1200, durationMs: kind === "video" ? 4000 : null, dayIndex,
  url: kind === "embed" ? "https://www.youtube.com/watch?v=dQw4w9WgXcQ" : null, provider: kind === "embed" ? "youtube" : null,
  embed: kind === "embed" ? { title: "Clip", author: null, thumbnail: `/api/media/${id}/thumb`, frame: null } : null,
});

function post(days: number, media: PostMedia[], extra: Partial<BookPost> = {}): BookPost {
  return {
    summary: { days: Array.from({ length: days }, (_, i) => ({ index: i, title: `Day ${i + 1}` })) } as unknown as PostDetail["summary"],
    media, moments: [], changeNotes: "", ...extra,
  };
}

describe("the book's page plan", () => {
  it("opens every day on a left-hand page and pads to an even interior", () => {
    const plan = planBook(post(3, [photo("a", 0), photo("b", 1)], { changeNotes: "Fewer early starts." }));
    expect(plan.pages.map((p) => p.kind)).toEqual(["cover", "title", "glance", "map", "day", "dayPhotos", "day", "dayPhotos", "day", "dayPhotos", "change", "cost", "notes", "back"]);
    expect(plan.interiorPages).toBe(12);
    const interior = plan.pages.filter((p) => p.folio != null);
    expect(interior.map((p) => p.folio)).toEqual(interior.map((_, i) => i + 1));
    expect(plan.pages.filter((p) => p.kind === "day").every((p) => p.side === "verso")).toBe(true);
    expect(plan.pages.filter((p) => p.kind === "dayPhotos").every((p) => p.side === "recto")).toBe(true);
    expect(plan.interiorPages % 2).toBe(0);
    expect(plan.coverMedia).toBe("a");
  });

  it("skips the change page when there is nothing to say, and needs no padding when even", () => {
    const plan = planBook(post(1, []));
    expect(plan.pages.map((p) => p.kind)).toEqual(["cover", "title", "glance", "map", "day", "dayPhotos", "cost", "back"]);
    expect(plan.interiorPages).toBe(6);
    expect(plan.coverMedia).toBeNull();
  });

  it("places each day's own photos, lends loose ones to empty days, and gathers the rest", () => {
    const media = [
      photo("d0a", 0), photo("d0b", 0), photo("d0c", 0), photo("d0d", 0), photo("d0e", 0),
      photo("loose1", null), photo("loose2", 9), photo("clip", 1, "video"), photo("yt", null, "embed"), photo("loose3", null),
    ];
    const plan = planBook(post(3, media, { moments: [{ title: "Lanterns", dayIndex: 2, note: "" }, { title: "Whole trip", dayIndex: null, note: "" }] }));
    const photos = plan.pages.filter((p) => p.kind === "dayPhotos");
    expect(photos.map((p) => p.media)).toEqual([["d0a", "d0b", "d0c", "d0d"], ["d0e"], ["loose1"]]);
    expect(photos[2]!.moments).toEqual([{ title: "Lanterns", dayIndex: 2, note: "" }]);
    expect(plan.pages.find((p) => p.kind === "glance")!.moments).toEqual([{ title: "Whole trip", dayIndex: null, note: "" }]);
    expect(plan.pages.filter((p) => p.kind === "snapshots").map((p) => p.media)).toEqual([["loose2", "yt", "loose3"]]);
    expect(JSON.stringify(plan)).not.toContain("clip");
  });

  it("lends only full-size photos to empty days, never an embed's small thumbnail", () => {
    const plan = planBook(post(2, [photo("yt", null, "embed"), photo("own", 0)]));
    expect(plan.pages.filter((p) => p.kind === "dayPhotos").map((p) => p.media)).toEqual([["own"], []]);
    expect(plan.pages.filter((p) => p.kind === "snapshots").map((p) => p.media)).toEqual([["yt"]]);
  });

  it("pads a printed interior with note pages to the printer's minimum, after the cost page", () => {
    const plan = planBook(post(1, []), { minPages: MIN_PRINT_PAGES });
    expect(plan.interiorPages).toBe(32);
    const kinds = plan.pages.map((p) => p.kind);
    expect(kinds.slice(0, 8)).toEqual(["cover", "title", "glance", "map", "day", "dayPhotos", "cost", "notes"]);
    expect(kinds.filter((k) => k === "notes")).toHaveLength(26);
    expect(kinds.at(-1)).toBe("back");
    expect(planBook(post(1, []), { minPages: 33 }).interiorPages).toBe(34);
    expect(planBook(post(20, []), { minPages: MIN_PRINT_PAGES }).interiorPages).toBe(44);
    expect(printedPages(6)).toBe(32);
    expect(printedPages(41)).toBe(42);
  });
});

describe("print-ready files (Lulu's published numbers)", () => {
  const pt = (mm: number): number => (mm * 72) / 25.4;

  it("computes the paperback spine from the page count, matching both of Lulu's formulas", () => {
    for (const pages of [32, 80, 81, 210, 444, 800]) {
      expect(spineWidthMm(pages)).toBeCloseTo((pages / 444 + 0.06) * 25.4, 2);
      expect(spineWidthMm(pages)).toBeCloseTo(pages / 17.48 + 1.524, 1);
    }
    expect(spineWidthMm(32)).toBeCloseTo(3.355, 3);
    expect(spineWidthMm(444)).toBeCloseTo(26.924, 3);
    expect(() => spineWidthMm(0)).toThrow();
    expect(() => spineWidthMm(12.5)).toThrow();
  });

  it("takes the paper into account: more pages per inch is a thinner spine, and the figure is read from the product code", () => {
    expect(pagesPerInch(A5_BOOK)).toBe(444);
    expect(pagesPerInch("0600X0900BWSTDPB060UW444MXX")).toBe(444);
    expect(pagesPerInch("0600X0900FCPRELW080CW526MXX")).toBe(526);
    expect(pagesPerInch("not a product")).toBe(444);
    expect(pagesPerInch("0600X0900FCPRELW080CW999MXX")).toBe(444);
    const thick = spineWidthMm(200, 400), thin = spineWidthMm(200, 500);
    expect(thick).toBeGreaterThan(thin);
    expect(thick).toBeCloseTo((200 / 400 + 0.06) * 25.4, 3);
    // The cover follows the paper: same pages, thinner paper, narrower wrap.
    const thinner = coverSize(200, A5_TRIM_MM, "0583X0827FCPREPB080CW526MXX");
    expect(thinner.spineMm).toBeCloseTo((200 / 526 + 0.06) * 25.4, 3);
    expect(thinner.widthMm).toBeLessThan(coverSize(200).widthMm);
    expect(() => spineWidthMm(200, 0)).toThrow(expect.objectContaining({ code: "paper" }));
    expect(() => spineWidthMm(200, Number.NaN)).toThrow();
  });

  it("grows the spine with the page count and keeps the wrap's height at trim plus bleed top and bottom", () => {
    let last = 0;
    for (const pages of [32, 64, 128, 256, 512, 800]) {
      const c = coverSize(pages);
      expect(c.spineMm).toBeGreaterThan(last);
      last = c.spineMm;
      expect(c.widthMm).toBeCloseTo(2 * (A5_TRIM_MM.width + BLEED_MM) + c.spineMm, 3);
      expect(c.heightMm).toBeCloseTo(A5_TRIM_MM.height + 2 * BLEED_MM, 3);
    }
    expect(SAFETY_MM).toBe(12.7);
  });

  it("sizes the wraparound cover like Lulu's own example (6 x 9 in, 210 pages: 920 x 666 pt)", () => {
    const c = coverSize(210, { width: 152.4, height: 228.6 });
    expect(Math.round(pt(c.widthMm))).toBe(920);
    expect(Math.round(pt(c.heightMm))).toBe(666);
    const a5 = coverSize(32);
    expect(a5.widthMm).toBeCloseTo(2 * (148 + BLEED_MM) + spineWidthMm(32), 3);
    expect(a5.heightMm).toBeCloseTo(216.35, 3);
    expect(a5.spineText).toBe(false);
    expect(coverSize(80).spineText).toBe(false);
    expect(coverSize(82).spineText).toBe(true);
  });

  it("adds 3.175mm of bleed to each side of an interior page, and the gutter grows with the page count", () => {
    expect(interiorPageSize()).toEqual({ widthMm: 154.35, heightMm: 216.35 });
    expect([32, 60, 61, 150, 151, 400, 401, 600, 601].map(gutterMm)).toEqual([13, 13, 16, 16, 25, 25, 29, 29, 32]);
  });
});

describe("the render key", () => {
  const order = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";
  const other = "0a1b2c3d-4e5f-4c6d-8e7f-6f1c2d3e4b5a";

  it("opens the print pages for its own order, until it expires", () => {
    const saved = { r: process.env.PRINT_RENDER_SECRET, s: process.env.SUPABASE_SERVICE_ROLE_KEY };
    try {
      delete process.env.PRINT_RENDER_SECRET; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      expect(() => printRenderKey(order)).toThrow(expect.objectContaining({ code: "not_configured" }));
      process.env.PRINT_RENDER_SECRET = "test-render-secret";
      keyChecks();
    } finally {
      for (const [k, v] of [["PRINT_RENDER_SECRET", saved.r], ["SUPABASE_SERVICE_ROLE_KEY", saved.s]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });

  function keyChecks(): void {
    const key = printRenderKey(order, { now: 1_800_000_000_000 });
    expect(checkPrintRenderKey(order, key, 1_800_000_000_000)).toBe(true);
    expect(checkPrintRenderKey(order.toUpperCase(), key, 1_800_000_000_000)).toBe(true);
    expect(checkPrintRenderKey(other, key, 1_800_000_000_000)).toBe(false);
    expect(checkPrintRenderKey(order, key, 1_800_000_000_000 + 31 * 60_000)).toBe(false);
    const [exp, sig] = key.split(".");
    expect(checkPrintRenderKey(order, `${Number(exp) + 3600}.${sig}`, 1_800_000_000_000)).toBe(false);
    expect(checkPrintRenderKey(order, `${exp}.${sig!.slice(0, -1)}A`, 1_800_000_000_000)).toBe(sig!.endsWith("A"));
    for (const bad of [null, undefined, "", "x.y", `${exp}`, `${exp}.${sig}.x`]) expect(checkPrintRenderKey(order, bad, 1_800_000_000_000)).toBe(false);
  }
});

describe("Lulu webhooks", () => {
  const secret = "lulu-api-secret";
  const body = JSON.stringify({
    topic: "PRINT_JOB_STATUS_CHANGED",
    data: { id: 98765, external_id: "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f", status: { name: "SHIPPED", changed: "2026-12-18T10:00:00Z" },
      line_items: [{ tracking_id: "1Z", tracking_urls: ["https://track.example/1Z"] }], shipping_address: { name: "Never logged" } },
  });

  it("checks the Lulu-HMAC-SHA256 signature over the raw body (hex or base64)", () => {
    const mac = createHmac("sha256", secret).update(body, "utf8").digest();
    expect(verifyLuluWebhook(body, mac.toString("hex"), secret)).toBe(true);
    expect(verifyLuluWebhook(body, mac.toString("hex").toUpperCase(), secret)).toBe(true);
    expect(verifyLuluWebhook(body, mac.toString("base64"), secret)).toBe(true);
    expect(verifyLuluWebhook(`${body} `, mac.toString("hex"), secret)).toBe(false);
    expect(verifyLuluWebhook(body, mac.toString("hex"), "other")).toBe(false);
    expect(verifyLuluWebhook(body, null, secret)).toBe(false);
    expect(verifyLuluWebhook(body, "", secret)).toBe(false);
  });

  it("reads a status change, and ignores anything else", () => {
    expect(parseLuluWebhook(JSON.parse(body))).toEqual({
      provider: "lulu", printRef: "98765", externalId: "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f", status: "shipped", statusName: "SHIPPED", tracking: "https://track.example/1Z",
    });
    expect(parseLuluWebhook({ topic: "PRINT_JOB_STATUS_CHANGED", data: { id: "1", status: { name: "ERROR" } } })).toMatchObject({ status: "unknown", statusName: "ERROR", tracking: null });
    expect(parseLuluWebhook({ topic: "OTHER", data: { id: 1, status: { name: "SHIPPED" } } })).toBeNull();
    expect(parseLuluWebhook({ topic: "PRINT_JOB_STATUS_CHANGED", data: { id: "../1", status: { name: "SHIPPED" } } })).toBeNull();
    expect(parseLuluWebhook(null)).toBeNull();
  });
});

describe("print partners", () => {
  const quote = { pages: 30, quantity: 2, level: "MAIL" as const, address: { countryCode: "US" } };

  it("quotes sample prices from the mock, billing at least 32 even pages", async () => {
    const q = await mockPrintProvider.quote(quote);
    expect(q).toMatchObject({ provider: "mock", sample: true, currency: "USD", pages: 30, billedPages: 32, quantity: 2, product: A5_BOOK, tax: 0 });
    expect(q.total).toBeCloseTo(q.unit * 2 + q.shipping, 2);
    expect((await mockPrintProvider.quote({ ...quote, pages: 41 })).billedPages).toBe(42);
    const abroad = await mockPrintProvider.quote({ ...quote, address: { countryCode: "VN" } });
    expect(abroad.shipping).toBeGreaterThan(q.shipping);
    await expect(mockPrintProvider.quote({ ...quote, quantity: 0 })).rejects.toMatchObject({ code: "quantity", status: 400 });
    await expect(mockPrintProvider.quote({ ...quote, address: { countryCode: "usa" } })).rejects.toMatchObject({ code: "country" });
    await expect(mockPrintProvider.quote({ ...quote, pages: 801 })).rejects.toMatchObject({ code: "pages" });
    const order = await mockPrintProvider.submit({ externalId: "o1", title: "Vietnam", interiorUrl: "https://x/i.pdf", coverUrl: "https://x/c.pdf", pages: 32, quantity: 1, level: "MAIL", email: "a@b.c",
      address: { name: "A", street1: "1 Road", city: "Town", postcode: "1", countryCode: "US", phone: "1" } });
    expect(order).toMatchObject({ provider: "mock", status: "created" });
    expect(await mockPrintProvider.status(order.id)).toMatchObject({ id: order.id, status: "created" });
  });

  it("uses Lulu only with the flag and both keys", () => {
    const saved = { f: process.env.PRINT_ORDERS, k: process.env.LULU_CLIENT_KEY, s: process.env.LULU_CLIENT_SECRET };
    try {
      process.env.LULU_CLIENT_KEY = "k"; process.env.LULU_CLIENT_SECRET = "s";
      delete process.env.PRINT_ORDERS;
      expect(printProvider().name).toBe("mock");
      process.env.PRINT_ORDERS = "1";
      expect(printProvider().name).toBe("lulu");
      delete process.env.LULU_CLIENT_SECRET;
      expect(printProvider().name).toBe("mock");
    } finally {
      for (const [k, v] of [["PRINT_ORDERS", saved.f], ["LULU_CLIENT_KEY", saved.k], ["LULU_CLIENT_SECRET", saved.s]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });

  it("speaks Lulu's Print API shape (against a fake)", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/openid-connect/token")) return Response.json({ access_token: "lulu-at", expires_in: 3600 });
      if (url.endsWith("/print-job-cost-calculations/")) {
        return Response.json({ currency: "USD", total_cost_incl_tax: "41.20", total_tax: "3.10", line_item_costs: [{ total_cost_excl_tax: "28.00" }], shipping_cost: { total_cost_excl_tax: "10.10" } });
      }
      if (url.endsWith("/print-jobs/12345/")) return Response.json({ id: 12345, status: { name: "SHIPPED" }, line_items: [{ tracking_urls: ["https://track/1"] }] });
      if (url.endsWith("/print-jobs/777/status/")) return Response.json({ name: "CANCELED", changed: "2026-12-18T10:00:00Z" });
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const lulu = luluPrintProvider({ clientKey: "key", clientSecret: "secret", sandbox: true, fetch: fake });
    const q = await lulu.quote({ pages: 40, quantity: 2, level: "GROUND", address: { countryCode: "GB", city: "London", postcode: "N1" } });
    expect(q).toMatchObject({ provider: "lulu", sample: false, billedPages: 40, unit: 14, shipping: 10.1, tax: 3.1, total: 41.2 });
    expect(calls[0]!.url).toBe("https://api.sandbox.lulu.com/auth/realms/glasstree/protocol/openid-connect/token");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("key:secret").toString("base64")}`);
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({
      line_items: [{ page_count: 40, pod_package_id: A5_BOOK, quantity: 2 }], shipping_address: { country_code: "GB", city: "London", postcode: "N1" }, shipping_option: "GROUND",
    });
    expect(await lulu.status("12345")).toEqual({ provider: "lulu", id: "12345", status: "shipped", tracking: "https://track/1" });
    expect(calls.filter((c) => c.url.endsWith("/openid-connect/token"))).toHaveLength(1);
    await expect(lulu.status("../x")).rejects.toMatchObject({ code: "not_found" });
    expect(await lulu.cancel("777")).toEqual({ provider: "lulu", id: "777", status: "cancelled", tracking: null });
    const cancel = calls.find((c) => c.url.endsWith("/print-jobs/777/status/"))!;
    expect(cancel.init.method).toBe("PUT");
    expect(JSON.parse(cancel.init.body as string)).toEqual({ name: "CANCELED" });
    expect(lulu.mode).toBe("sandbox");
    expect(mockPrintProvider.mode).toBe("mock");
  });
});

describe("print files in storage", () => {
  const order = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";

  it("live under the order in the private print bucket, and reach the printer through a signed link", async () => {
    const saved = { u: process.env.NEXT_PUBLIC_SUPABASE_URL, k: process.env.SUPABASE_SERVICE_ROLE_KEY };
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://storage.test/";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    try {
      const path = printFilePath(order, "interior");
      expect(path).toMatch(/^orders\/6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f\/interior-[0-9a-f-]{36}\.pdf$/);
      expect(isPrintPath(path)).toBe(true);
      expect(isPrintPath(`posts/${order}/${order}.jpg`)).toBe(false);
      expect(isPrintPath(`orders/${order}/../x.pdf`)).toBe(false);
      expect(() => printFilePath("x", "cover")).toThrow();

      const calls: { url: string; init: RequestInit }[] = [];
      const fake = (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (url.includes("/object/sign/")) return Response.json({ signedURL: `/object/sign/print-files/${path}?token=abc` });
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch;
      await uploadPrintFile(path, new Uint8Array([37, 80, 68, 70]), { fetch: fake });
      expect(calls[0]!.url).toBe(`http://storage.test/storage/v1/object/print-files/${path}`);
      expect(calls[0]!.init.headers).toMatchObject({ "content-type": "application/pdf", "x-upsert": "false", authorization: "Bearer service-key" });
      expect(await signedPrintUrl(path, 3600, { fetch: fake })).toBe(`http://storage.test/storage/v1/object/sign/print-files/${path}?token=abc`);
      expect(JSON.parse(calls[1]!.init.body as string)).toEqual({ expiresIn: 3600 });
      await deletePrintFiles([path, "posts/x.jpg"], { fetch: fake });
      expect(JSON.parse(calls[2]!.init.body as string)).toEqual({ prefixes: [path] });
      await expect(uploadPrintFile("orders/x.pdf", new Uint8Array(1), { fetch: fake })).rejects.toMatchObject({ code: "bad_path" });
      const refused = (async () => new Response("{}", { status: 400 })) as unknown as typeof fetch;
      await expect(signedPrintUrl(path, 3600, { fetch: refused })).rejects.toMatchObject({ code: "storage_failed" });
    } finally {
      for (const [k, v] of [["NEXT_PUBLIC_SUPABASE_URL", saved.u], ["SUPABASE_SERVICE_ROLE_KEY", saved.k]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });
});
