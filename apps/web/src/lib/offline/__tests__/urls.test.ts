import { describe, expect, it } from "vitest";
import { loadedUrls, staticUrlsIn, tripUrls, unneeded } from "../urls";

describe("offline dossier addresses", () => {
  it("names the page and its two data routes", () => {
    expect(tripUrls("t1")).toEqual({ page: "/trips/t1/dossier", data: ["/api/trips/t1/dossier", "/api/trips/t1/view"] });
  });

  it("finds every build file the page HTML points at, once", () => {
    const html = `<link rel="stylesheet" href="/_next/static/css/app.css?v=1&amp;x=2"/><script src="/_next/static/chunks/main-abc.js" async></script>
      <link rel="preload" href="/_next/static/media/serif.woff2" as="font"/><script>self.__next_f.push([1,"\\"/_next/static/chunks/main-abc.js\\""])</script>`;
    expect(staticUrlsIn(html)).toEqual(["/_next/static/css/app.css?v=1&x=2", "/_next/static/chunks/main-abc.js", "/_next/static/media/serif.woff2"]);
  });

  it("keeps same-site build files and our own photos, not other sites or trip data", () => {
    const origin = "https://trip.example";
    const got = loadedUrls([
      { name: "https://trip.example/_next/static/chunks/map-1.js", initiatorType: "script" },
      { name: "https://trip.example/api/media/abc", initiatorType: "img" },
      { name: "https://trip.example/api/trips/t1/view", initiatorType: "fetch" },
      { name: "https://maps.googleapis.com/x.png", initiatorType: "img" },
      { name: "not a url" },
    ], origin);
    expect(got).toEqual(["/_next/static/chunks/map-1.js", "/api/media/abc"]);
  });

  it("drops build files no saved trip needs, and never touches the rest", () => {
    expect(unneeded(["/_next/static/a.js", "/_next/static/b.js", "/trips/t1/dossier"], ["/_next/static/a.js"])).toEqual(["/_next/static/b.js"]);
  });
});
