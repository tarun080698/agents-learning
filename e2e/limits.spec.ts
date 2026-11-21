import { expect, test } from "@playwright/test";
import { card, openFixture } from "./helpers";

/**
 * Rate limits, the per-trip research budget and the dev-route gate.
 *
 * The first group needs only the fixture Studio: the API answers are stubbed, the UI is real.
 *
 * The second group exercises the real routes with low limits and needs its own production server, because limits
 * are read from the environment of the server process:
 *
 *   pnpm --filter @trip/web build
 *   RATE_TRIPS_PER_HOUR=0 RATE_ACTIONS_PER_MIN=3 TRIP_COST_CAP_USD=0.5 WEB_PORT=4101 pnpm --filter @trip/web start
 *   E2E_LIMITS_URL=http://localhost:4101 pnpm exec playwright test e2e/limits.spec.ts
 *
 * Nothing in it creates a trip or starts an agent: creation is refused at a limit of zero, the action limit is
 * reached with `focus` (which never starts research), and the spend guard refuses before the engine is called.
 * Set E2E_LIMITS_TRIP to a trip of the test user that has cost more than TRIP_COST_CAP_USD to cover the guard.
 */
test.describe("limits in the Studio (stubbed API)", () => {
  test("a 429 on an action rolls back and says when to try again", async ({ page }) => {
    await openFixture(page, "until=c-duel");
    await page.route("**/api/dev/actions", (route) => route.fulfill({
      status: 429, headers: { "retry-after": "42", "content-type": "application/json" },
      body: JSON.stringify({ ok: false, code: "rate_limited", error: "That is a lot of taps in a short time. Give it 42 seconds and carry on; nothing was lost.", retryAfterSec: 42 }),
    }));
    await card(page, "c-duel").locator('[data-duel="a"]').click();
    const toast = page.getByTestId("toasts").getByRole("alert");
    await expect(toast).toContainText("42 seconds");
    await expect(card(page, "c-duel")).toHaveAttribute("data-card-state", "open"); // rolled back
    await expect(page.getByTestId("studio")).toHaveAttribute("data-pending", "0");
  });

  test("a bare 429 (no body) still gets a message with the wait", async ({ page }) => {
    await openFixture(page, "until=c-duel");
    await page.route("**/api/dev/actions", (route) => route.fulfill({ status: 429, headers: { "retry-after": "90" }, body: "" }));
    await card(page, "c-duel").locator('[data-duel="b"]').click();
    await expect(page.getByTestId("toasts").getByRole("alert")).toContainText("Try again in 2 minutes");
  });

  test("a trip past its research budget shows a standing notice, and refused research is explained", async ({ page }) => {
    await openFixture(page);
    await expect(page.getByTestId("research-notice")).toHaveCount(0);
    await page.route("**/api/dev/actions", (route) => route.fulfill({
      status: 402, headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: false, code: "cost_cap", level: "soft", error: "This trip has used its research budget, so new searches are paused." }),
    }));
    await page.getByRole("textbox", { name: "Message the Concierge" }).fill("Find me something cheaper");
    await page.keyboard.press("Enter");
    const notice = page.getByTestId("research-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute("data-level", "soft");
    await expect(notice).toContainText("Research budget used");
    await expect(notice).toContainText("lock the plan");
    await expect(page.getByTestId("toasts").getByRole("alert")).toContainText("New searches are paused");
  });

  test("the notice is there from the first paint when the trip is already over budget", async ({ page }) => {
    await openFixture(page, "research=hard");
    await expect(page.getByTestId("research-notice")).toHaveAttribute("data-level", "hard");
    await expect(page.getByTestId("research-notice")).toContainText("Research limit reached");
  });

  test("first visit: one dismissible hint, gone for good afterwards", async ({ page }) => {
    await openFixture(page);
    const hint = page.getByTestId("first-run-hint");
    await expect(hint).toContainText("Tap a card, type anything, or press Plan it for me");
    await hint.getByRole("button", { name: "Dismiss this tip" }).click();
    await expect(hint).toBeHidden();
    await page.reload();
    await expect(page.locator('[data-testid="studio"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByTestId("first-run-hint")).toHaveCount(0);
  });
});

const limitsUrl = process.env.E2E_LIMITS_URL;
test.describe("limits on the real routes (low limits via env)", () => {
  test.skip(!limitsUrl, "set E2E_LIMITS_URL to a server started with low limits (see the top of this file)");
  test.use({ baseURL: limitsUrl });
  test.beforeEach(({ isMobile }) => { test.skip(isMobile, "API behaviour: once is enough"); });

  test("dev routes are 404 in a production build", async ({ request }) => {
    test.skip(process.env.E2E_LIMITS_DEV_ROUTES === "1", "this server was started with ENABLE_DEV_ROUTES=1");
    for (const path of ["/dev/studio", "/dev/dossier", "/dev/share"]) expect((await request.get(path)).status(), path).toBe(404);
    expect((await request.post("/api/dev/actions", { data: { type: "undo" } })).status()).toBe(404);
    expect((await request.get("/login")).status()).toBe(200);
  });

  test("dev routes answer when ENABLE_DEV_ROUTES=1", async ({ request }) => {
    test.skip(process.env.E2E_LIMITS_DEV_ROUTES !== "1", "start the server with ENABLE_DEV_ROUTES=1 and set E2E_LIMITS_DEV_ROUTES=1");
    expect((await request.get("/dev/studio")).status()).toBe(200);
    expect((await request.post("/api/dev/actions", { data: { type: "undo" } })).status()).toBe(200);
  });

  test("trip creation and actions are limited per user; the spend guard refuses research on an expensive trip", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByTestId("login-submit")).toBeEnabled();
    await page.getByLabel("Email").fill("test@trip.local");
    await page.getByLabel("Password").fill("trip-test-1234");
    await page.getByTestId("login-submit").click();
    await page.waitForURL((u) => !u.pathname.startsWith("/login"));

    // creation: with RATE_TRIPS_PER_HOUR=0 the very first attempt is refused, so no trip (and no agent run) is created
    const created = await page.request.post("/api/trips", { data: { prompt: "Lisbon for a weekend" } });
    expect(created.status()).toBe(429);
    const body = await created.json() as { code: string; error: string; retryAfterSec: number };
    expect(body.code).toBe("rate_limited");
    expect(body.error).toMatch(/You can start another in \d+ (second|minute|hour)s?\./);
    expect(Number(created.headers()["retry-after"])).toBe(body.retryAfterSec);
    expect(body.retryAfterSec).toBeGreaterThan(0);
    expect(body.retryAfterSec).toBeLessThanOrEqual(86_400);

    // the home page turns that into a toast and keeps what was typed
    await page.goto("/");
    await page.getByTestId("prompt-input").fill("Lisbon for a weekend");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("toasts").getByRole("alert")).toContainText("You can start another in");
    await expect(page.getByTestId("prompt-input")).toHaveValue("Lisbon for a weekend");

    const trip = process.env.E2E_LIMITS_TRIP;
    test.skip(!trip, "set E2E_LIMITS_TRIP to cover the action limit and the spend guard");
    // spend guard first (while the action window is fresh): elective research is refused with 402, before the engine
    const refine = await page.request.post(`/api/trips/${trip}/actions`, { data: { type: "say", text: "find something cheaper" } });
    expect(refine.status()).toBe(402);
    expect(await refine.json()).toMatchObject({ ok: false, code: "cost_cap", level: expect.stringMatching(/soft|hard/) });
    const view = await page.request.get(`/api/trips/${trip}/view`);
    expect(view.headers()["x-trip-research"]).toMatch(/soft|hard/);

    // action limit: `focus` never starts research; with RATE_ACTIONS_PER_MIN=3 the window fills at once
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await page.request.post(`/api/trips/${trip}/actions`, { data: { type: "focus", slotId: "flights" } })).status());
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(3);
    expect(statuses.at(-1)).toBe(429);

    // and the Studio shows the standing notice for that trip
    await page.goto(`/trips/${trip}`);
    await expect(page.getByTestId("research-notice")).toBeVisible();
  });
});
