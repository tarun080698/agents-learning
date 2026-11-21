import { request as playwrightRequest, expect, test } from "@playwright/test";
import { watchConsole } from "./helpers";

/** Pages and routes that need no engine and no session. */
test.describe("public pages and guards", () => {
  test("home: prompt box and rotating examples; the typed idea survives sign-in", async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /Where to\?/ })).toBeVisible();
    await expect(page.locator('[data-testid="prompt-form"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByTestId("examples").getByRole("button")).toHaveCount(4);
    await page.getByTestId("examples").getByRole("button").first().click();
    await expect(page.getByTestId("prompt-input")).not.toHaveValue("");

    await page.getByTestId("prompt-input").fill("Lisbon for a long weekend");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/login\?next=/);
    const next = new URL(page.url()).searchParams.get("next") ?? "";
    expect(next).toBe(`/?prompt=${encodeURIComponent("Lisbon for a long weekend")}`);
    await expect(page.getByText("Lisbon for a long weekend")).toBeVisible(); // the login page says the idea is kept
    expect(await page.evaluate(() => sessionStorage.getItem("pendingPrompt"))).toBe("Lisbon for a long weekend");
    expect(errors()).toEqual([]);
  });

  test("login: sign-in, sign-up toggle and guest are all there", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    await expect(page.getByTestId("login-submit")).toBeEnabled();
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expect(page.getByTestId("guest")).toBeVisible();
    await page.getByTestId("toggle-mode").click();
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  });

  test("protected pages send visitors to /login and remember where they were going", async ({ page }) => {
    for (const path of ["/trips", "/me", "/trips/00000000-0000-4000-8000-000000000000"]) {
      await page.goto(path);
      await page.waitForURL(/\/login\?next=/);
      expect(new URL(page.url()).searchParams.get("next")).toBe(path);
    }
  });

  test("API: no session means 401; bad input is rejected before the engine", async ({ request }) => {
    for (const path of ["/api/trips", "/api/memories", "/api/trips/abc/view", "/api/trips/abc/dossier", "/api/trips/abc/ics"]) {
      expect((await request.get(path)).status(), path).toBe(401);
    }
    expect((await request.post("/api/trips", { data: { prompt: "" } })).status()).toBe(400);
    expect((await request.post("/api/trips/abc/actions", { data: { type: "nope" } })).status()).toBe(400);
    expect((await request.post("/api/trips/abc/actions", { data: { type: "undo" } })).status()).toBe(401);
    expect((await request.post("/api/dev/actions", { data: { type: "duel_pick", cardId: "x", choice: "z" } })).status()).toBe(400);
    expect((await request.get("/api/photo")).status()).toBe(400);
    const bad = await request.get("/api/photo?ref=not-a-photo&w=400");
    expect(bad.status()).toBe(404);
    expect((await request.get("/api/share/not-a-real-token")).status()).toBeGreaterThanOrEqual(404);
  });

  test("works behind another hostname (a tunnel): pages load and redirects stay on that host", async ({ baseURL }) => {
    const api = await playwrightRequest.newContext({ baseURL, extraHTTPHeaders: { host: "studio-e2e.trycloudflare.com", "x-forwarded-host": "studio-e2e.trycloudflare.com", "x-forwarded-proto": "https" }, maxRedirects: 0 });
    const login = await api.get("/login");
    expect(login.status()).toBe(200);
    expect(await login.text()).toContain("Welcome back");
    const guarded = await api.get("/trips");
    expect(guarded.status()).toBe(307);
    const location = guarded.headers()["location"] ?? "";
    expect(location, "a remote visitor must never be bounced to localhost").not.toMatch(/localhost|127\.0\.0\.1/);
    expect(new URL(location, "https://studio-e2e.trycloudflare.com").href).toBe("https://studio-e2e.trycloudflare.com/login?next=%2Ftrips");
    const html = await (await api.get("/")).text();
    expect(html).not.toMatch(/http:\/\/localhost:\d+/);
    await api.dispose();
  });

  test("the /sb path reaches Supabase for browsers that cannot see 127.0.0.1", async ({ request }) => {
    const health = await request.get("/sb/auth/v1/health");
    test.skip(health.status() >= 500, "local Supabase is not running");
    expect(health.status()).toBe(200);
  });

  test("dossier fixture: tabs switch and deep-link", async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto("/dev/dossier?map=static&tab=taxi");
    await expect(page.getByTestId("dossier-title")).toHaveText("Central Vietnam");
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByRole("tab", { name: "Taxi sheet" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("58 Nguyễn Phúc Chu, An Hội, Hội An, Quảng Nam")).toBeVisible();
    const expectIn: Record<string, string | RegExp> = {
      Itinerary: "Lanterns and a soft landing", "Stays & flights": "Lantern Riverside Boutique", Dining: "Morning Glory Original", Checklist: "e-visa",
      Budget: "$1,860", "Booking links": "Vietnam e-visa application", Packing: "Light rain jacket",
    };
    for (const [tab, text] of Object.entries(expectIn)) {
      await page.getByRole("tab", { name: tab }).click();
      await expect(page.getByRole("tabpanel")).toContainText(text);
    }
    await page.getByRole("tab", { name: "Packing" }).click();
    await page.getByLabel("Light rain jacket").check();
    await expect(page).toHaveURL(/tab=packing/);
    await page.reload();
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByLabel("Light rain jacket")).toBeChecked();
    expect(errors()).toEqual([]);
  });

  test("share fixture: a read-only storyboard", async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto("/dev/share?map=static");
    await expect(page.getByTestId("share-title")).toHaveText("Central Vietnam");
    await expect(page.locator("[data-testid='storyboard'] li[data-day]")).toHaveCount(5);
    await expect(page.getByRole("button")).toHaveCount(5); // only the map's day legend: nothing here edits the trip
    await expect(page.getByRole("link", { name: /Plan your own/ })).toBeVisible();
    expect(errors()).toEqual([]);
  });
});
