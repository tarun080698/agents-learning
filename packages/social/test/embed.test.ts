import { describe, expect, it, vi } from "vitest";
import { SocialError } from "../src/db";
import { parseEmbed, resolveEmbed } from "../src/embed";

const YT = "dQw4w9WgXcQ";
const TT = "7234567890123456789";

describe("parseEmbed", () => {
  it.each([
    [`https://www.youtube.com/watch?v=${YT}&t=42s&si=tracking`, `https://www.youtube.com/watch?v=${YT}`],
    [`https://youtu.be/${YT}?si=abc`, `https://www.youtube.com/watch?v=${YT}`],
    [`https://m.youtube.com/watch?v=${YT}`, `https://www.youtube.com/watch?v=${YT}`],
    [`youtube.com/shorts/${YT}`, `https://www.youtube.com/shorts/${YT}`],
    [`https://www.youtube.com/embed/${YT}`, `https://www.youtube.com/watch?v=${YT}`],
    [`https://www.youtube.com/live/${YT}?feature=share`, `https://www.youtube.com/watch?v=${YT}`],
  ])("YouTube: %s", (input, url) => {
    expect(parseEmbed(input)).toEqual({ provider: "youtube", id: YT, url, iframeSrc: `https://www.youtube-nocookie.com/embed/${YT}` });
  });

  it.each([
    [`https://www.tiktok.com/@travel.with.sam/video/${TT}?is_from_webapp=1`, `https://www.tiktok.com/@travel.with.sam/video/${TT}`],
    [`https://m.tiktok.com/v/${TT}.html`, `https://www.tiktok.com/embed/v2/${TT}`],
    [`https://www.tiktok.com/embed/v2/${TT}`, `https://www.tiktok.com/embed/v2/${TT}`],
  ])("TikTok: %s", (input, url) => {
    expect(parseEmbed(input)).toEqual({ provider: "tiktok", id: TT, url, iframeSrc: `https://www.tiktok.com/embed/v2/${TT}` });
  });

  it("keeps a TikTok short link as pasted, with no ID until oEmbed names it", () => {
    expect(parseEmbed("https://vm.tiktok.com/ZMabc123/")).toEqual({ provider: "tiktok", id: null, url: "https://vm.tiktok.com/ZMabc123/", iframeSrc: null });
    expect(parseEmbed("vt.tiktok.com/ZSxyz789")).toMatchObject({ id: null, url: "https://vt.tiktok.com/ZSxyz789/" });
    expect(parseEmbed("https://www.tiktok.com/t/ZTR4abcd/")).toMatchObject({ id: null, url: "https://www.tiktok.com/t/ZTR4abcd/" });
  });

  it.each([
    ["https://www.instagram.com/p/C1a2B3c4D5e/?igsh=xyz", "p", "C1a2B3c4D5e"],
    ["https://instagram.com/reel/C9z8Y7x6W5v/", "reel", "C9z8Y7x6W5v"],
    ["https://www.instagram.com/reels/C9z8Y7x6W5v/", "reel", "C9z8Y7x6W5v"],
    ["https://www.instagram.com/tv/B_abc-123/", "p", "B_abc-123"],
    ["https://www.instagram.com/some.traveler/p/C1a2B3c4D5e/", "p", "C1a2B3c4D5e"],
    ["https://www.instagram.com/some.traveler/reel/C9z8Y7x6W5v/", "reel", "C9z8Y7x6W5v"],
  ])("Instagram: %s", (input, kind, id) => {
    expect(parseEmbed(input)).toEqual({
      provider: "instagram", id, url: `https://www.instagram.com/${kind}/${id}/`, iframeSrc: `https://www.instagram.com/${kind}/${id}/embed`,
    });
  });

  it.each([
    "https://vimeo.com/123456",
    "https://www.youtube.com/channel/UC123",
    `https://www.youtube.com/watch?v=${YT}x`,
    `https://youtube.com.evil.example/watch?v=${YT}`,
    `https://evil.example/?u=https://youtu.be/${YT}`,
    `https://user:pass@www.youtube.com/watch?v=${YT}`,
    `https://www.youtube.com:8443/watch?v=${YT}`,
    `javascript:alert(1)//youtu.be/${YT}`,
    `ftp://youtu.be/${YT}`,
    "https://www.instagram.com/stories/someone/3123456789/",
    "https://www.instagram.com/someone/",
    "https://www.tiktok.com/@someone",
    "https://vm.tiktok.com/abc/def/",
    "just some words",
    "",
    `https://youtu.be/${YT}`.padEnd(2100, "a"),
  ])("rejects %s", (input) => {
    let err: unknown;
    try { parseEmbed(input); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(SocialError);
    expect((err as SocialError).code).toBe("bad_link");
  });
});

const jsonResponse = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("resolveEmbed", () => {
  it("adds YouTube's oEmbed title, author and thumbnail", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ title: "Hoi An at night", author_name: "Sam", thumbnail_url: "https://i.ytimg.com/vi/x/hqdefault.jpg" }));
    const r = await resolveEmbed(`https://youtu.be/${YT}`, { fetch: fetchMock as unknown as typeof fetch });
    expect(r).toMatchObject({ provider: "youtube", id: YT, info: { title: "Hoi An at night", author: "Sam", thumbnail: "https://i.ytimg.com/vi/x/hqdefault.jpg" } });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${YT}`)}`);
  });

  it("names a TikTok short link's video from oEmbed, without fetching the short link itself", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ title: "Street food", author_name: "Sam", author_unique_id: "sam.eats", embed_product_id: TT }));
    const r = await resolveEmbed("https://vm.tiktok.com/ZMabc123/", { fetch: fetchMock as unknown as typeof fetch });
    expect(r).toMatchObject({ provider: "tiktok", id: TT, url: `https://www.tiktok.com/@sam.eats/video/${TT}`, iframeSrc: `https://www.tiktok.com/embed/v2/${TT}`, pasted: "https://vm.tiktok.com/ZMabc123/" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url.startsWith("https://www.tiktok.com/oembed?url=")).toBe(true);
  });

  it("ignores an oEmbed answer that names a bad ID or an unsafe thumbnail", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ title: "x", embed_product_id: "../../evil", thumbnail_url: "javascript:alert(1)" }));
    const r = await resolveEmbed("https://vm.tiktok.com/ZMabc123/", { fetch: fetchMock as unknown as typeof fetch });
    expect(r).toMatchObject({ id: null, iframeSrc: null, info: { title: "x", thumbnail: null } });
  });

  it.each([
    ["a failed request", async () => { throw new TypeError("network down"); }],
    ["an error status", async () => jsonResponse({ error: "nope" }, 404)],
    ["a body that is not JSON", async () => new Response("<html>", { status: 200 })],
  ])("falls back quietly on %s", async (_label, impl) => {
    const r = await resolveEmbed(`https://www.youtube.com/watch?v=${YT}`, { fetch: vi.fn(impl) as unknown as typeof fetch });
    expect(r).toMatchObject({ provider: "youtube", id: YT, iframeSrc: `https://www.youtube-nocookie.com/embed/${YT}`, info: { title: null, author: null, thumbnail: null } });
  });

  it("gives up after the timeout", async () => {
    const slow = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")));
    }));
    const started = Date.now();
    const r = await resolveEmbed(`https://youtu.be/${YT}`, { fetch: slow as unknown as typeof fetch, timeoutMs: 50 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(r.info.title).toBeNull();
  });

  it("skips Instagram oEmbed without a Meta token", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}));
    const r = await resolveEmbed("https://www.instagram.com/p/C1a2B3c4D5e/", { fetch: fetchMock as unknown as typeof fetch, metaToken: null });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r).toMatchObject({ provider: "instagram", iframeSrc: "https://www.instagram.com/p/C1a2B3c4D5e/embed", info: { title: null } });
  });

  it("sends the Meta token in a header, never in the URL", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ author_name: "someone", thumbnail_url: "https://scontent.cdninstagram.com/x.jpg" }));
    const r = await resolveEmbed("https://www.instagram.com/reel/C9z8Y7x6W5v/", { fetch: fetchMock as unknown as typeof fetch, metaToken: "app|secret-token" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("graph.facebook.com");
    expect(url).not.toContain("secret-token");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer app|secret-token");
    expect(r.info).toEqual({ title: null, author: "someone", thumbnail: "https://scontent.cdninstagram.com/x.jpg" });
  });
});
