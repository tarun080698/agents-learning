import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ToolError, cacheKey, checkSources, dedupeByName, fetchPlacePhoto, fx, geo, getToolUsageTotals, isOfficialSource, photoUrl, places, resetToolUsageTotals,
  routes, setToolCacheStore, stableStringify, weather, withToolUsage, type ToolCacheStore,
} from "../src/index";

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
let calls: { url: string; init: RequestInit }[] = [];
function mockFetch(handler: Handler) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }));
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const header = (init: RequestInit, name: string) => (init.headers as Record<string, string>)[name];

beforeEach(() => {
  process.env.GOOGLE_MAPS_API_KEY = "test-google-key";
  delete process.env.DATABASE_URL;
  setToolCacheStore(undefined);
  resetToolUsageTotals();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const RAW_PLACE = {
  id: "ChIJabc123def456", displayName: { text: "Little Riverside Hoi An" }, formattedAddress: "09 Phan Boi Chau, Hoi An", location: { latitude: 15.8765, longitude: 108.3331 },
  rating: 4.7, userRatingCount: 2310, priceLevel: "PRICE_LEVEL_MODERATE", types: ["lodging", "hotel", "point_of_interest"], businessStatus: "OPERATIONAL",
  googleMapsUri: "https://maps.google.com/?cid=1", editorialSummary: { text: "Refined riverside hotel." },
  photos: [{ name: "places/ChIJabc123def456/photos/AAAAphotoRef1" }, { name: "places/ChIJabc123def456/photos/AAAAphotoRef2" }, { name: "bad" }],
  regularOpeningHours: { weekdayDescriptions: ["Monday: Open 24 hours"], periods: [{ open: { day: 1, hour: 9, minute: 0 }, close: { day: 1, hour: 17, minute: 30 } }] },
};

describe("places", () => {
  it("searchText posts the query with a field mask and returns compact places", async () => {
    mockFetch(() => json({ places: [RAW_PLACE, { id: "no-location" }] }));
    const { result, usage } = await withToolUsage(() => places.searchText({ query: "boutique hotel An Hoi", near: { lat: 15.87551, lng: 108.32549 }, radiusM: 1500, includedType: "lodging", maxResults: 6, minRating: 4.3 }));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://places.googleapis.com/v1/places:searchText");
    expect(header(calls[0]!.init, "X-Goog-Api-Key")).toBe("test-google-key");
    expect(header(calls[0]!.init, "X-Goog-FieldMask")).toContain("places.userRatingCount");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      textQuery: "boutique hotel An Hoi", pageSize: 6, languageCode: "en", includedType: "lodging", minRating: 4.5,
      locationBias: { circle: { center: { latitude: 15.876, longitude: 108.325 }, radius: 1500 } },
    });
    expect(result).toEqual([{
      placeId: "ChIJabc123def456", name: "Little Riverside Hoi An", address: "09 Phan Boi Chau, Hoi An", lat: 15.8765, lng: 108.3331, rating: 4.7, reviewCount: 2310, priceLevel: 2,
      types: ["lodging", "hotel", "point_of_interest"], photoRefs: ["places/ChIJabc123def456/photos/AAAAphotoRef1", "places/ChIJabc123def456/photos/AAAAphotoRef2"],
      businessStatus: "OPERATIONAL", googleMapsUri: "https://maps.google.com/?cid=1", editorialSummary: "Refined riverside hotel.",
      regularOpeningHours: { weekdayDescriptions: ["Monday: Open 24 hours"], periods: [{ day: 1, open: "09:00", close: "17:30" }] },
    }]);
    expect(usage).toMatchObject({ calls: 1, cacheHits: 0, usd: 0.04 });
    expect(getToolUsageTotals().byTool["places.searchText"]).toEqual({ calls: 1, cacheHits: 0, usd: 0.04 });
  });

  it("details fetches one place and rejects malformed ids", async () => {
    mockFetch(() => json(RAW_PLACE));
    const p = await places.details("places/ChIJabc123def456");
    expect(calls[0]!.url).toBe("https://places.googleapis.com/v1/places/ChIJabc123def456?languageCode=en");
    expect(header(calls[0]!.init, "X-Goog-FieldMask")).toContain("regularOpeningHours.weekdayDescriptions");
    expect(p.name).toBe("Little Riverside Hoi An");
    await expect(places.details("../etc/passwd")).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("fails with a config error when the key is missing, without calling out", async () => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    mockFetch(() => json({}));
    await expect(places.searchText({ query: "x" })).rejects.toMatchObject({ name: "ToolError", code: "config", retryable: false });
    expect(calls).toHaveLength(0);
  });

  it("photoUrl builds the proxy URL and fetchPlacePhoto downloads without leaking the key", async () => {
    const ref = "places/ChIJabc123def456/photos/AAAAphotoRef1";
    expect(photoUrl(ref)).toBe("/api/photo?ref=places%2FChIJabc123def456%2Fphotos%2FAAAAphotoRef1&w=800");
    expect(photoUrl(ref, 5000)).toMatch(/&w=1600$/);
    mockFetch((url) => (url.includes("/media?")
      ? json({ name: `${ref}/media`, photoUri: "https://lh3.googleusercontent.com/p/abc=w400" })
      : new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } })));
    const photo = await fetchPlacePhoto(ref, 400);
    expect(calls[0]!.url).toBe(`https://places.googleapis.com/v1/${ref}/media?maxWidthPx=400&skipHttpRedirect=true`);
    expect(header(calls[0]!.init, "X-Goog-Api-Key")).toBe("test-google-key");
    expect(calls[1]!.url).toBe("https://lh3.googleusercontent.com/p/abc=w400");
    expect(header(calls[1]!.init, "X-Goog-Api-Key")).toBeUndefined();
    expect(photo.contentType).toBe("image/jpeg");
    expect([...photo.bytes]).toEqual([1, 2, 3]);
    await expect(fetchPlacePhoto("https://evil.example/x", 400)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(fetchPlacePhoto("places/abcde/photos/../../secret", 400)).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("http behaviour shared by every tool", () => {
  it("retries once on a 5xx and then succeeds", async () => {
    let n = 0;
    mockFetch(() => (++n === 1 ? json({ error: "boom" }, 503) : json({ places: [RAW_PLACE] })));
    const out = await places.searchText({ query: "retry me" });
    expect(n).toBe(2);
    expect(out).toHaveLength(1);
  });

  it("does not retry a 4xx and reports a typed, scrubbed error", async () => {
    mockFetch(() => json({ error: { message: "API key not valid: key=AIzaSyA1234567890abcdefghijklmnop" } }, 403));
    const err = await places.searchText({ query: "forbidden" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolError);
    expect(err).toMatchObject({ tool: "places.searchText", code: "http", status: 403, retryable: false });
    expect((err as Error).message).not.toContain("AIzaSy");
    expect(calls).toHaveLength(1);
  });

  it("gives up after one retry with a retryable error", async () => {
    mockFetch(() => json({}, 429));
    await expect(fx.rate("USD", "EUR")).rejects.toMatchObject({ code: "http", status: 429, retryable: true });
    expect(calls).toHaveLength(2);
  });

  it("times out after 8 s per attempt", async () => {
    vi.useFakeTimers();
    mockFetch((_url, init) => new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")))));
    const pending = weather.forecast(15.88, 108.33, "2026-11-22", "2026-11-24", { now: new Date("2026-11-21T00:00:00Z") }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(8_000);
    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(8_000);
    const err = await pending;
    expect(err).toMatchObject({ code: "timeout", retryable: true });
    expect(calls).toHaveLength(2);
  });

  it("stops immediately when the caller aborts", async () => {
    mockFetch(() => json({}));
    const controller = new AbortController();
    controller.abort();
    await expect(places.searchText({ query: "x" }, { signal: controller.signal })).rejects.toMatchObject({ code: "aborted" });
    expect(calls).toHaveLength(0);
  });
});

describe("routes", () => {
  const a = { lat: 16.0439, lng: 108.1994 }, b = { lat: 15.8801, lng: 108.338 }, c = { lat: 16.0605, lng: 108.2465 };

  it("matrix maps route elements to minutes[origin][destination]", async () => {
    mockFetch(() => json([
      { originIndex: 0, destinationIndex: 1, duration: "1080s", condition: "ROUTE_EXISTS" },
      { originIndex: 0, destinationIndex: 0, duration: "2700s", condition: "ROUTE_EXISTS" },
    ]));
    const { result, usage } = await withToolUsage(() => routes.matrix([a], [b, c], "DRIVE"));
    expect(result).toEqual([[45, 18]]);
    expect(calls[0]!.url).toBe("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix");
    expect(header(calls[0]!.init, "X-Goog-FieldMask")).toBe("originIndex,destinationIndex,duration,condition");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.travelMode).toBe("DRIVE");
    expect(body.origins[0].waypoint.location.latLng).toEqual({ latitude: 16.0439, longitude: 108.1994 });
    expect(usage.usd).toBeCloseTo(0.01);
  });

  it("falls back to a haversine estimate on any upstream error", async () => {
    mockFetch(() => json({ error: "PERMISSION_DENIED" }, 403));
    const drive = await routes.matrixDetailed([a], [b], "DRIVE");
    expect(drive.source).toBe("estimate");
    expect(drive.minutes[0]![0]).toBeGreaterThan(35);
    expect(drive.minutes[0]![0]).toBeLessThan(75);
    const walk = await routes.matrix([{ lat: 15.8752, lng: 108.3248 }], [{ lat: 15.877, lng: 108.328 }], "WALK");
    expect(walk[0]![0]).toBeGreaterThanOrEqual(4);
    expect(walk[0]![0]).toBeLessThanOrEqual(10);
  });

  it("estimates without calling out when there is no key, and fills missing cells", async () => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    mockFetch(() => json([]));
    expect((await routes.matrixDetailed([a], [b])).source).toBe("estimate");
    expect(calls).toHaveLength(0);
    process.env.GOOGLE_MAPS_API_KEY = "test-google-key";
    mockFetch(() => json([{ originIndex: 0, destinationIndex: 0, duration: "600s", condition: "ROUTE_EXISTS" }, { originIndex: 0, destinationIndex: 1, condition: "ROUTE_NOT_FOUND" }]));
    const mixed = await routes.matrixDetailed([a], [c, b]);
    expect(mixed.source).toBe("mixed");
    expect(mixed.minutes[0]![0]).toBe(10);
    expect(mixed.minutes[0]![1]).toBeGreaterThan(30);
  });

  it("geo.haversineKm is accurate", () => {
    expect(geo.haversineKm({ lat: 21.0285, lng: 105.8542 }, { lat: 10.7769, lng: 106.7009 })).toBeGreaterThan(1130);
    expect(geo.haversineKm({ lat: 21.0285, lng: 105.8542 }, { lat: 10.7769, lng: 106.7009 })).toBeLessThan(1150);
    expect(geo.haversineKm(a, a)).toBe(0);
    expect(geo.estimateMinutes(a, a)).toBe(0);
  });
});

describe("weather", () => {
  it("climate averages the month over five archive years", async () => {
    const time: string[] = [], hi: number[] = [], lo: number[] = [], rain: number[] = [];
    for (const year of [2021, 2022, 2023, 2024, 2025]) {
      for (let day = 1; day <= 28; day++) {
        time.push(`${year}-02-${String(day).padStart(2, "0")}`); hi.push(26); lo.push(20); rain.push(day <= 4 ? 5 : 0);
        time.push(`${year}-07-${String(day).padStart(2, "0")}`); hi.push(35); lo.push(27); rain.push(0);
      }
    }
    mockFetch(() => json({ daily: { time, temperature_2m_max: hi, temperature_2m_min: lo, precipitation_sum: rain } }));
    const out = await weather.climate(15.8801, 108.338, 2, { now: new Date("2026-11-21T00:00:00Z") });
    expect(out).toMatchObject({ month: 2, avgHighC: 26, avgLowC: 20, rainDays: 4, precipMm: 20, years: [2021, 2025] });
    expect(calls[0]!.url).toContain("archive-api.open-meteo.com/v1/archive?latitude=15.88&longitude=108.34&start_date=2021-01-01&end_date=2025-12-31");
    await expect(weather.climate(15.88, 108.33, 13)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("forecast returns days in range and null out of range", async () => {
    const now = new Date("2026-11-21T10:00:00Z");
    mockFetch(() => json({ daily: { time: ["2026-11-22", "2026-11-23"], weather_code: [2, 63], temperature_2m_max: [27.1, 25], temperature_2m_min: [21, 20.5], precipitation_probability_max: [20, 80], precipitation_sum: [0, 12.4] } }));
    const out = await weather.forecast(15.88, 108.33, "2026-11-22", "2026-11-23", { now });
    expect(out?.days).toEqual([
      { date: "2026-11-22", highC: 27.1, lowC: 21, precipProbability: 20, precipMm: 0, weatherCode: 2, summary: "partly cloudy" },
      { date: "2026-11-23", highC: 25, lowC: 20.5, precipProbability: 80, precipMm: 12.4, weatherCode: 63, summary: "rain" },
    ]);
    expect(await weather.forecast(15.88, 108.33, "2027-02-22", "2027-02-26", { now })).toBeNull();
    expect(await weather.forecast(15.88, 108.33, "2026-11-01", "2026-11-03", { now })).toBeNull();
    expect(calls).toHaveLength(1);
    mockFetch(() => json({ reason: "out of range" }, 400));
    expect(await weather.forecast(15.88, 108.33, "2026-11-22", "2026-11-23", { now })).toBeNull();
  });
});

describe("fx", () => {
  it("reads the Frankfurter rate", async () => {
    mockFetch(() => json({ amount: 1, base: "USD", date: "2026-11-20", rates: { EUR: 0.92 } }));
    expect(await fx.rate("usd", "eur")).toEqual({ from: "USD", to: "EUR", rate: 0.92, date: "2026-11-20", source: "https://frankfurter.dev/" });
    expect(calls[0]!.url).toBe("https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR");
    expect((await fx.convert(100, "USD", "EUR")).amount).toBeCloseTo(92);
  });

  it("falls back for currencies the ECB does not publish, and short-circuits identical currencies", async () => {
    mockFetch((url) => (url.includes("frankfurter") ? json({ message: "not found" }, 404) : json({ result: "success", time_last_update_utc: "Fri, 20 Nov 2026 00:02:31 +0000", rates: { VND: 26350 } })));
    const out = await fx.rate("USD", "VND");
    expect(out).toMatchObject({ rate: 26350, date: "2026-11-20", source: "https://www.exchangerate-api.com/docs/free" });
    expect(calls.map((c) => c.url)).toEqual(["https://api.frankfurter.dev/v1/latest?base=USD&symbols=VND", "https://open.er-api.com/v6/latest/USD"]);
    mockFetch(() => json({}));
    expect((await fx.rate("USD", "USD")).rate).toBe(1);
    expect(calls).toHaveLength(0);
    await expect(fx.rate("dollars", "VND")).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("cache", () => {
  it("builds stable keys from the tool name and sorted arguments", () => {
    expect(stableStringify({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[1,{"y":2,"z":1}]},"b":1}');
    expect(cacheKey("fx.rate", { to: "VND", from: "USD" })).toBe('fx.rate:{"from":"USD","to":"VND"}');
    expect(cacheKey("fx.rate", { to: "VND", from: "USD" })).toBe(cacheKey("fx.rate", { from: "USD", to: "VND" }));
    expect(cacheKey("places.searchText", { query: "x".repeat(600) })).toMatch(/^places\.searchText:sha256:[0-9a-f]{64}$/);
  });

  it("serves the second call from the cache with the right TTL and counts the hit", async () => {
    const rows = new Map<string, { value: unknown; ttl: number }>();
    const store: ToolCacheStore = { get: async (k) => rows.get(k)?.value, set: async (k, value, ttl) => void rows.set(k, { value, ttl }) };
    setToolCacheStore(store);
    mockFetch(() => json({ amount: 1, base: "USD", date: "2026-11-20", rates: { EUR: 0.92 } }));
    const first = await fx.rate("USD", "EUR");
    const { result: second, usage } = await withToolUsage(() => fx.rate("USD", "EUR"));
    expect(second).toEqual(first);
    expect(calls).toHaveLength(1);
    expect(usage).toMatchObject({ calls: 0, cacheHits: 1 });
    expect([...rows.values()][0]!.ttl).toBe(12 * 3600);

    mockFetch(() => json({ places: [RAW_PLACE] }));
    await places.searchText({ query: "Hoi An  ", maxResults: 8 });
    await places.searchText({ query: "hoi an" });
    expect(calls).toHaveLength(1);
    expect([...rows.entries()].find(([k]) => k.startsWith("places.searchText"))![1].ttl).toBe(7 * 86400);
  });

  it("is skipped when the store fails", async () => {
    setToolCacheStore({ get: async () => { throw new Error("relation tool_cache does not exist"); }, set: async () => { throw new Error("down"); } });
    mockFetch(() => json({ amount: 1, base: "USD", date: "2026-11-20", rates: { EUR: 0.92 } }));
    expect((await fx.rate("USD", "EUR")).rate).toBe(0.92);
  });
});

describe("validators", () => {
  const at = "2026-11-21T00:00:00.000Z";
  it("checkSources enforces grounding", () => {
    expect(checkSources([{ url: "https://evisa.gov.vn/", title: "Vietnam e-visa portal", retrievedAt: at }])).toEqual({ ok: true, problems: [], officialCount: 1 });
    expect(checkSources([])).toMatchObject({ ok: false, problems: ["no sources"] });
    expect(checkSources(undefined).ok).toBe(false);
    const bad = checkSources([{ url: "ftp://x", title: "", retrievedAt: "yesterday" }, { url: "https://example.com/a", title: "t", retrievedAt: at }, { url: "http://localhost:3000", title: "t", retrievedAt: at }]);
    expect(bad.ok).toBe(false);
    expect(bad.problems).toEqual(["source 1: url is not http(s)", "source 1: missing title", "source 1: retrievedAt is not a date", "source 2: placeholder or private host", "source 3: placeholder or private host"]);
    expect(checkSources([{ url: "https://en.wikivoyage.org/wiki/Vietnam", title: "Wikivoyage", retrievedAt: at }], { requireOfficial: true })).toMatchObject({ ok: false, problems: ["no official source"] });
  });

  it("isOfficialSource recognises government and allow-listed hosts", () => {
    for (const url of ["https://evisa.gov.vn/", "https://travel.state.gov/content/travel.html", "https://www.gov.uk/foreign-travel-advice/vietnam", "https://wwwnc.cdc.gov/travel", "https://www.mofa.go.jp/", "https://www.diplomatie.gouv.fr/", "https://www.safetravel.govt.nz/vietnam", "https://whc.unesco.org/en/list/948/", "https://vietnam.travel/"]) expect(isOfficialSource(url), url).toBe(true);
    for (const url of ["https://en.wikipedia.org/wiki/Vietnam", "https://vietnam-evisa.com/", "https://evisa.gov.vn.example.org/", "https://tripadvisor.com", "not a url", "https://governor.com"]) expect(isOfficialSource(url), url).toBe(false);
  });

  it("dedupeByName keeps the first of each venue", () => {
    const out = dedupeByName([{ name: "Little Riverside Hoi An" }, { name: "The Little Riverside Hội An Hotel & Spa" }, { name: "Anantara Hoi An Resort" }, { name: "little riverside hoi an." }]);
    expect(out.map((o) => o.name)).toEqual(["Little Riverside Hoi An", "Anantara Hoi An Resort"]);
  });
});
