import { expect, test } from "@playwright/test";
import { openFixture } from "./helpers";

/** Performance budgets that are cheap to hold on every run (fixture Studio; numbers for real trips are in the build notes). */
test.describe("performance budgets", () => {
  test("a tap paints its optimistic result in under 100 ms", async ({ page }) => {
    const samples: number[] = [];
    for (const [until, selector] of [["c-duel", '[data-card-id="c-duel"] [data-duel="a"]'], ["c-stay", '[data-card-id="c-stay"] [data-choose="st-homestay"]'], ["c-flights", '[data-card-id="c-flights"] [data-testid="you-pick"]']] as const) {
      await openFixture(page, `until=${until}`);
      await page.waitForTimeout(300);
      const ms = await page.evaluate((sel) => new Promise<number>((resolve, reject) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el) { reject(new Error(`missing ${sel}`)); return; }
        let t0 = 0;
        const obs = new MutationObserver(() => {
          // the optimistic state is in the DOM: the next frame is the paint
          if (document.querySelector('[data-testid="studio"]:not([data-pending="0"])')) { obs.disconnect(); requestAnimationFrame(() => resolve(performance.now() - t0)); }
        });
        obs.observe(document.body, { subtree: true, childList: true, attributes: true });
        t0 = performance.now();
        el.click();
        setTimeout(() => reject(new Error("no optimistic update within 3 s")), 3000);
      }), selector);
      samples.push(ms);
    }
    expect(Math.max(...samples), `tap to paint, ms: ${samples.map((s) => s.toFixed(0)).join(", ")}`).toBeLessThan(100);
  });

  test("cards do not shift the layout, and the map script waits for the first card", async ({ page, isMobile }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __cls: number };
      w.__cls = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) w.__cls += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    });
    let firstCardAt: number | null = null;
    let mapsAt: number | null = null;
    page.on("request", (r) => { if (mapsAt == null && /maps\.googleapis\.com\/maps\/api\/js/.test(r.url())) mapsAt = Date.now(); });
    await page.goto("/dev/studio"); // live map allowed: this is the path real trips take
    await page.locator('[data-testid="studio"] [data-card-id]').first().waitFor();
    firstCardAt = Date.now();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(800);
    // no browser key configured means no request at all, which also satisfies "not before the first card"
    if (mapsAt != null) expect(mapsAt, "the Maps script was requested before the first card was on screen").toBeGreaterThanOrEqual(firstCardAt - 50);
    // phones have no map in the Studio, so the script is never asked for there
    if (isMobile) expect(mapsAt, "the Maps script must not load in the Studio on a phone").toBeNull();
    const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
    expect(cls, "cumulative layout shift").toBeLessThan(0.05);
    // photos are lazy unless they belong to the step on screen
    const eagerOffscreen = await page.evaluate(() => Array.from(document.images).filter((i) => i.src.includes("/api/photo") && i.loading !== "lazy" && i.getBoundingClientRect().top > innerHeight * 2).length);
    expect(eagerOffscreen).toBe(0);
  });
});
