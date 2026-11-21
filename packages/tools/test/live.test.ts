import { afterAll, describe, expect, it } from "vitest";
import { closeToolCache, fetchPlacePhoto, fx, getToolUsageTotals, places, routes, weather } from "../src/index";

/** Live smoke tests against the real services. Run with: RUN_LIVE=1 pnpm --filter @trip/tools test:live */
const live = process.env.RUN_LIVE === "1";
if (live) process.loadEnvFile(new URL("../../../.env.local", import.meta.url));

describe.skipIf(!live)("tools (live)", () => {
  afterAll(async () => {
    console.log("tool usage", JSON.stringify(getToolUsageTotals()));
    await closeToolCache();
  });

  it("places.searchText finds lodging in Hoi An and a photo downloads", async () => {
    const results = await places.searchText({ query: "boutique hotel An Hoi Hoi An", near: { lat: 15.8755, lng: 108.3255 }, radiusM: 1500, includedType: "lodging", maxResults: 5, minRating: 4 });
    expect(results.length).toBeGreaterThan(0);
    const first = results[0]!;
    expect(first.placeId).toBeTruthy();
    expect(Math.abs(first.lat - 15.88)).toBeLessThan(0.1);
    const detail = await places.details(first.placeId);
    expect(detail.name).toBe(first.name);
    const ref = results.flatMap((r) => r.photoRefs)[0];
    expect(ref).toBeTruthy();
    const photo = await fetchPlacePhoto(ref!, 200);
    expect(photo.contentType).toMatch(/^image\//);
    expect(photo.bytes.byteLength).toBeGreaterThan(1000);
  }, 30_000);

  it("routes.matrix returns a plausible Da Nang airport to Hoi An drive", async () => {
    const out = await routes.matrixDetailed([{ lat: 16.0439, lng: 108.1994 }], [{ lat: 15.8801, lng: 108.338 }], "DRIVE");
    console.log("routes source:", out.source, out.minutes);
    expect(out.minutes[0]![0]).toBeGreaterThan(25);
    expect(out.minutes[0]![0]).toBeLessThan(90);
  }, 30_000);

  it("weather.climate and forecast answer for Hoi An", async () => {
    const feb = await weather.climate(15.8801, 108.338, 2);
    console.log("climate", JSON.stringify(feb));
    expect(feb.avgHighC).toBeGreaterThan(20);
    expect(feb.avgHighC).toBeLessThan(33);
    expect(feb.avgLowC).toBeLessThan(feb.avgHighC);
    const today = new Date();
    const start = new Date(today.getTime() + 86_400_000).toISOString().slice(0, 10);
    const end = new Date(today.getTime() + 3 * 86_400_000).toISOString().slice(0, 10);
    const fc = await weather.forecast(15.8801, 108.338, start, end);
    expect(fc?.days.length).toBe(3);
    expect(await weather.forecast(15.8801, 108.338, "2031-02-22", "2031-02-26")).toBeNull();
  }, 30_000);

  it("fx.rate answers for EUR and VND", async () => {
    const eur = await fx.rate("USD", "EUR");
    expect(eur.rate).toBeGreaterThan(0.5);
    expect(eur.rate).toBeLessThan(1.5);
    const vnd = await fx.rate("USD", "VND");
    console.log("fx", JSON.stringify(vnd));
    expect(vnd.rate).toBeGreaterThan(15_000);
    expect(vnd.rate).toBeLessThan(40_000);
  }, 30_000);
});
