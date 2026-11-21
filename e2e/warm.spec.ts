import { expect, test, type Page } from "@playwright/test";

/**
 * The home page's prompt box tells the server "someone is about to type" so the worker keeps its model connection
 * warm. Every request to /api/warm is answered here, in the browser: nothing in this file reaches the server's
 * route, the database or the worker.
 */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

async function watchWarm(page: Page): Promise<string[]> {
  const calls: string[] = [];
  await page.route("**/api/warm", (route) => { calls.push(route.request().method()); return route.fulfill({ status: 204, body: "" }); });
  // The home page lists recent trips; their photos are not what is being tested.
  await page.route("**/api/photo**", (route) => route.fulfill({ contentType: "image/png", body: PIXEL }));
  return calls;
}
const ready = (page: Page) => expect(page.locator('[data-testid="prompt-form"][data-hydrated="true"]')).toBeVisible();

test.describe("warm-up on focus", () => {
  test("signed in: the first focus of the prompt sends one POST /api/warm, and no later focus sends another", async ({ page, request }) => {
    const health = await request.get("/sb/auth/v1/health").catch(() => null);
    test.skip(!health || health.status() !== 200, "local Supabase is not running");
    const calls = await watchWarm(page);
    // sign in and land somewhere without a prompt box
    await page.goto("/login?next=%2Fme");
    await expect(page.getByTestId("login-submit")).toBeEnabled();
    await page.getByLabel("Email").fill("test@trip.local");
    await page.getByLabel("Password").fill("trip-test-1234");
    await page.getByTestId("login-submit").click();
    await page.waitForURL((u) => u.pathname === "/me");
    expect(calls).toEqual([]);

    await page.goto("/");
    await ready(page);
    const input = page.getByTestId("prompt-input");
    await input.focus();
    await expect.poll(() => calls.length).toBe(1);
    expect(calls).toEqual(["POST"]);

    // leave the box and come back, by keyboard, by pointer and through an example: still the one request
    await input.blur();
    await input.focus();
    await page.keyboard.press("Tab");
    await input.click();
    await page.getByTestId("examples").getByRole("button").first().click();
    await expect(input).toBeFocused();
    await input.pressSequentially(" and slow mornings");
    await page.waitForTimeout(400);
    expect(calls).toEqual(["POST"]);

    // a new page load may ask once more (the server limits it to one per user every two minutes)
    await page.reload();
    await ready(page);
    await page.getByTestId("prompt-input").focus();
    await expect.poll(() => calls.length).toBe(2);
  });

  test("signed out: focusing the prompt sends nothing", async ({ page }) => {
    const calls = await watchWarm(page);
    await page.goto("/");
    await ready(page);
    await expect(page.getByTestId("sign-in-link")).toBeVisible();
    const input = page.getByTestId("prompt-input");
    await input.focus();
    await input.blur();
    await input.click();
    await input.pressSequentially("Lisbon");
    await page.waitForTimeout(400);
    expect(calls).toEqual([]);
  });

  test("the route itself is for signed-in callers only", async ({ request }) => {
    // Signed out, the route answers before it touches the limiter or the worker.
    const res = await request.post("/api/warm");
    expect(res.status()).toBe(401);
  });
});
