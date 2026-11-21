import { expect, test, type Page } from "@playwright/test";
import { expectNoHorizontalScroll, watchConsole } from "./helpers";

/**
 * Signed-in pages that only read: the insights dashboard, the trips list and the home page's recent trips.
 * Needs local Supabase and the seeded test user; creates nothing and starts no agent.
 *
 * Other work may be creating trips in the same database while this runs (trial journeys, the mock journey), so
 * a number read from the API and the same number on the page can be a trip or two apart. Counts are compared
 * with that slack; what must hold exactly is the shape.
 */
const SLACK = 6;
const near = (shown: string | null, expected: number): boolean => Math.abs(Number(shown) - expected) <= SLACK;
async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await expect(page.getByTestId("login-submit")).toBeEnabled();
  await page.getByLabel("Email").fill("test@trip.local");
  await page.getByLabel("Password").fill("trip-test-1234");
  await page.getByTestId("login-submit").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

test.describe("insights and trips (signed in, read-only)", () => {
  test.beforeEach(async ({ request, page }) => {
    // These pages list every trip of the test user; their photos are not what is being tested, and fetching one
    // that is not cached yet would call the photo provider.
    await page.route("**/api/photo**", (route) => route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") }));
    const health = await request.get("/sb/auth/v1/health").catch(() => null);
    test.skip(!health || health.status() !== 200, "local Supabase is not running");
  });

  test("/admin is for signed-in accounts only", async ({ page, request }) => {
    expect((await request.get("/api/admin/insights")).status()).toBe(401);
    await page.goto("/admin");
    await page.waitForURL(/\/login\?next=/);
    expect(new URL(page.url()).searchParams.get("next")).toBe("/admin");
  });

  test("insights: funnel, time to lock, cost, agents, engagement and recent trips", async ({ page }) => {
    const errors = watchConsole(page);
    await signIn(page);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("How the journey is going");

    const api = await page.request.get("/api/admin/insights");
    expect(api.status()).toBe(200);
    const data = await api.json() as {
      trips: { total: number; locked: number }; funnel: { all: { step: string; count: number; fromStart: number }[] };
      timeToLock: { real: { locked: number }; mock: { locked: number } }; cost: { totalUsd: number; byAgent: { agent: string; usd: number }[] };
      agents: { agent: string; total: number; retryEvents: number; stalled: number }[]; reliability: { stalledNow: number; slotFailures: { slot: string; count: number }[] }; recent: { id: string; shareToken: string | null }[];
    };
    test.skip(data.trips.total === 0, "no trips in this database yet");

    // the funnel is monotonic and matches the page
    const counts = data.funnel.all.map((r) => r.count);
    expect(data.funnel.all.map((r) => r.step)).toEqual(["created", "brief", "route", "flights", "stays", "days", "locked"]);
    expect(counts[0]).toBe(data.trips.total);
    for (let i = 1; i < counts.length; i++) expect(counts[i] as number, `step ${i}`).toBeLessThanOrEqual(counts[i - 1] as number);
    expect(counts.at(-1)).toBe(data.trips.locked);
    const funnel = page.getByTestId("insights-funnel");
    await expect(funnel.locator("tbody tr")).toHaveCount(7);
    const shownCreated = await funnel.locator('tr[data-step="created"] [data-count]').textContent();
    const shownLocked = await funnel.locator('tr[data-step="locked"] [data-count]').textContent();
    expect(near(shownCreated, data.trips.total), `created: page ${shownCreated}, API ${data.trips.total}`).toBe(true);
    expect(near(shownLocked, data.trips.locked), `locked: page ${shownLocked}, API ${data.trips.locked}`).toBe(true);
    expect(Number(shownLocked)).toBeLessThanOrEqual(Number(shownCreated));
    // the page's own funnel is monotonic too
    const shown = (await funnel.locator("tbody [data-count]").allTextContents()).map(Number);
    for (let i = 1; i < shown.length; i++) expect(shown[i] as number, `page step ${i}`).toBeLessThanOrEqual(shown[i - 1] as number);

    await expect(page.getByTestId("insights-lock").locator('[data-mode="real"]')).toContainText(/\d+ locked/);
    await expect(page.getByTestId("insights-lock").locator('[data-mode="mock"]')).toContainText(/\d+ locked/);
    // per-agent spend adds up to the total
    const sum = data.cost.byAgent.reduce((a, r) => a + r.usd, 0);
    expect(Math.abs(sum - data.cost.totalUsd)).toBeLessThan(0.01);
    expect(Math.abs((await page.getByTestId("insights-agents").locator("tbody tr").count()) - data.agents.length)).toBeLessThanOrEqual(1);
    // retries, revivals and stalled tasks sit beside latency; failures and reopens have their own section
    await expect(page.getByTestId("insights-agents").getByRole("columnheader", { name: "Retries" })).toBeVisible();
    await expect(page.getByTestId("insights-agents").getByRole("columnheader", { name: "Stalled now" })).toBeVisible();
    await expect(page.getByTestId("insights-reliability")).toContainText("Slots failed");
    await expect(page.getByTestId("insights-reliability")).toContainText("Slots reopened");
    await expect(page.getByTestId("insights-engagement")).toContainText("Duels shown");
    await expect(page.getByTestId("insights-engagement")).toContainText("Refines per slot");

    // recent trips link to the Studio and, once locked, to the public share page
    const recent = page.getByTestId("insights-recent");
    expect(await recent.locator("tbody tr").count()).toBeGreaterThan(0);
    expect(await recent.locator("tbody tr").count()).toBeLessThanOrEqual(30);
    // any row still on the page (new trips may have pushed older ones off the list of thirty)
    for (const t of data.recent.slice(0, 8)) {
      const row = recent.locator(`tr[data-trip="${t.id}"]`);
      if ((await row.count()) === 0) continue;
      await expect(row.getByRole("link", { name: "Studio" })).toHaveAttribute("href", `/trips/${t.id}`);
      if (t.shareToken) await expect(row.getByRole("link", { name: "Share" })).toHaveAttribute("href", `/share/${t.shareToken}`);
    }

    // a narrower range still renders
    await page.getByRole("link", { name: "24 hours" }).click();
    await expect(page).toHaveURL(/days=1/);
    await expect(page.getByRole("link", { name: "24 hours" })).toHaveAttribute("aria-current", "page");
    await expectNoHorizontalScroll(page);
    expect(errors()).toEqual([]);
  });

  test("trips: cards carry status, dates, progress, a total and a way back in", async ({ page }) => {
    await signIn(page);
    const list = await (await page.request.get("/api/trips")).json() as { trips: { id: string; status: string; version: number }[]; extras: Record<string, { photo: string | null; total: number | null; final: boolean }> };
    test.skip(list.trips.length === 0, "the test user has no trips yet");
    expect(Object.keys(list.extras).length).toBeGreaterThan(0);

    await page.goto("/trips");
    const grid = page.getByTestId("trips-grid");
    await expect(grid.locator("article").first()).toBeVisible();
    const cards = await grid.locator("article").count();
    expect(Math.abs(cards - list.trips.length), `cards ${cards}, API ${list.trips.length}`).toBeLessThanOrEqual(SLACK);
    const ready = list.trips.find((t) => t.status === "ready");
    if (ready) {
      const cardEl = grid.locator(`article[data-trip="${ready.id}"]`);
      await expect(cardEl).toContainText(`Ready · v${ready.version}`);
      await expect(cardEl.getByRole("progressbar")).toBeVisible();
      await expect(cardEl.getByTestId("resume")).toHaveAttribute("href", `/trips/${ready.id}`);
      if (list.extras[ready.id]?.total) await expect(cardEl.getByTestId("trip-total")).toContainText("$");
    }
    const withPhoto = list.trips.find((t) => list.extras[t.id]?.photo);
    if (withPhoto) await expect(grid.locator(`article[data-trip="${withPhoto.id}"] img`)).toHaveAttribute("src", /^\/api\/photo\?ref=/);

    // home: the three most recent, with Resume / Open
    await page.goto("/");
    await expect(page.getByTestId("recent-trips").locator("article")).toHaveCount(Math.min(3, list.trips.length));
    await expect(page.getByTestId("express-explainer")).toContainText("Plan it for me");
  });
});
