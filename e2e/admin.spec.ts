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

  test("the header carries a way to /admin for a signed-in account, and not for a visitor", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("sign-in-link")).toBeVisible();
    await expect(page.getByTestId("admin-link")).toHaveCount(0);
    await signIn(page);
    await page.goto("/trips");
    const link = page.getByTestId("admin-link");
    await expect(link).toBeVisible();
    await expect(link).toHaveAccessibleName("Admin");
    await link.click();
    await page.waitForURL(/\/admin$/);
    await expect(page.getByTestId("flags")).toBeVisible();
    await expect(page.getByTestId("admin-link")).toHaveAttribute("aria-current", "page");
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
      byFlags: { key: string; groups: { value: string | number | boolean | null; trips: number }[] }[];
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

    // under the funnel: the same numbers per flag value, for flags that were varied; otherwise it says so
    const byFlag = page.getByTestId("insights-funnel").getByTestId("insights-by-flag");
    await expect(byFlag).toContainText("By flag");
    if (data.byFlags.length === 0) await expect(byFlag.getByTestId("by-flag-empty")).toHaveText("Every trip in this range ran with the same flags.");
    else {
      await expect(byFlag.getByRole("columnheader", { name: "Median to lock" })).toBeVisible();
      expect(await byFlag.locator("tbody tr").count()).toBeGreaterThanOrEqual(2);
    }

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

  test("agent models: every agent has a row, the Booking Assistant included, with average time and cost per run", async ({ page }) => {
    await signIn(page);
    await page.goto("/admin");
    const models = page.getByTestId("agent-models");
    const api = await (await page.request.get("/api/admin/agent-settings")).json() as { agents: { agent: string; name: string; last7d: { runs: number; usd: number; avgSeconds: number | null; avgUsd: number | null } }[] };
    await expect(models.locator("tbody tr")).toHaveCount(api.agents.length);
    const booking = models.getByTestId("agent-row-booking_assistant");
    await expect(booking).toContainText("Booking Assistant");
    await expect(booking.getByLabel("Model for Booking Assistant")).toHaveValue("claude-haiku-5-5");
    await expect(models.getByRole("columnheader", { name: "Avg per run · 7 d" })).toBeVisible();
    for (const a of api.agents) {
      expect(Object.keys(a.last7d).sort(), a.agent).toEqual(["avgSeconds", "avgUsd", "runs", "usd"]);
      const cell = models.getByTestId(`agent-row-${a.agent}`).getByTestId("agent-avg");
      if (a.last7d.runs === 0) await expect(cell).toContainText("—");
      // "avg 6.2 s · $0.004/run"; the seconds are missing only when no finished task is on record for those runs
      else await expect(cell).toHaveText(/^avg (?:(?:\d+\.\d s|\d+(?::\d\d)+) · )?<?\$\d+\.\d{3}\/run$/);
    }
    for (const a of api.agents.filter((x) => x.last7d.runs > 0)) expect(a.last7d.avgUsd, a.agent).toBeCloseTo(a.last7d.usd / a.last7d.runs, 6);
  });

  test("flags: eleven flags in three groups, each with its control and its default marked", async ({ page }) => {
    const errors = watchConsole(page);
    await signIn(page);
    await page.goto("/admin");
    const flags = page.getByTestId("flags");
    await expect(flags.getByRole("heading", { name: "Flags" })).toBeVisible();
    await expect(flags.getByTestId("flags-note")).toContainText("apply to trips created from now on");
    await expect(flags.getByTestId("flags-note")).toContainText("Monitor flags apply at once");
    // right after "Agent models", before the numbers
    const order = await page.locator('[data-testid="agent-models"], [data-testid="flags"], [data-testid="insights-tiles"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    expect(order.slice(0, 2)).toEqual(["agent-models", "flags"]);

    const api = await (await page.request.get("/api/admin/flags")).json() as { specs: { key: string; kind: string; group: string; label: string }[]; defaults: Record<string, unknown>; values: Record<string, unknown>; overridden: string[]; updatedAt: Record<string, string>; journey: string[] };
    expect(api.specs).toHaveLength(11);
    expect(api.defaults).toMatchObject({ "duels.max": 4, "monitor.price_recheck": false });
    await expect(flags.getByTestId("flag-row")).toHaveCount(11);
    const groups = await flags.getByTestId("flag-group").evaluateAll((els) => els.map((e) => [e.getAttribute("data-group"), e.querySelectorAll('[data-testid="flag-row"]').length]));
    expect(groups).toEqual([["Engagement", 6], ["Speed and cost", 3], ["After the plan", 2]]);

    const row = (key: string) => flags.locator(`[data-testid="flag-row"][data-key="${key}"]`);
    for (const spec of api.specs) {
      const r = row(spec.key);
      const overridden = api.overridden.includes(spec.key);
      await expect(r, spec.key).toHaveAttribute("data-overridden", String(overridden));
      await expect(r).toContainText(spec.label);
      // a flag at its default says so and offers nothing to reset; an overridden one offers the way back
      await expect(r.getByTestId("flag-default")).toHaveCount(overridden ? 0 : 1);
      await expect(r.getByTestId("flag-reset")).toHaveCount(overridden ? 1 : 0);
      const control = r.getByTestId("flag-control");
      if (spec.kind === "boolean") {
        await expect(control).toHaveRole("switch");
        await expect(control).toHaveAttribute("aria-checked", String(api.values[spec.key]));
      } else if (spec.kind === "number") {
        await expect(control).toHaveValue(String(api.values[spec.key]));
        await expect(control).toHaveAttribute("min", /^\d+$/);
        await expect(control).toHaveAttribute("max", "5");
      } else {
        await expect(control).toHaveRole("radiogroup");
        await expect(control.getByRole("radio", { checked: true })).toHaveAttribute("data-value", String(api.values[spec.key]));
      }
    }
    await expect(row("duels.style").getByRole("radio")).toHaveText(["Duels", "Vibe board"]);

    // the two newer flags are named for what they do: the budget question, and travel times that are billed
    await expect(row("ask.budget").getByTestId("flag-label")).toHaveText("Ask for the budget (one optional question)");
    await expect(row("ask.budget")).toContainText("new trips");
    await expect(row("days.measured_travel").getByTestId("flag-label")).toHaveText("Measured travel times (uses Google Routes, costs money)");
    await expect(row("days.measured_travel").getByTestId("flag-costs")).toHaveText("Costs money");

    // the flags that spend money say so. They are looked at, never touched.
    const paid = row("monitor.price_recheck");
    await expect(paid.getByTestId("flag-costs")).toHaveText("Costs money");
    await expect(flags.getByTestId("flag-costs")).toHaveCount(2);
    await expect(paid.getByTestId("flag-control")).toHaveAttribute("aria-checked", "false");
    expect(errors()).toEqual([]);
  });

  test("flags: changing Duels per trip to 3 survives a reload, and Reset puts the default back", async ({ page }) => {
    await signIn(page);
    const before = await (await page.request.get("/api/admin/flags")).json() as { overridden: string[] };
    test.skip(before.overridden.includes("duels.max"), "duels.max is overridden in this database: someone is using it, so it is left alone");
    await page.goto("/admin");
    const flags = page.getByTestId("flags");
    const row = flags.locator('[data-testid="flag-row"][data-key="duels.max"]');
    try {
      await expect(row).toHaveAttribute("data-overridden", "false");
      await expect(row.getByTestId("flag-control")).toHaveValue("4");
      // by keyboard: type the number, Enter saves it
      await row.getByTestId("flag-control").fill("3");
      await row.getByTestId("flag-control").press("Enter");
      await expect(row).toHaveAttribute("data-overridden", "true");
      await expect(row.getByTestId("flag-changed")).toHaveText("Changed");
      await expect(row.getByTestId("flag-default")).toHaveCount(0);
      await expect(row).toContainText("default 4");
      await expect(flags.getByTestId("flags-message")).toHaveText("Duels per trip: 3. Trips created from now on get it.");
      await expect(flags.getByTestId("flags-note")).toContainText("1 of 11 changed from the default");

      await page.reload();
      await expect(row).toHaveAttribute("data-overridden", "true");
      await expect(row.getByTestId("flag-control")).toHaveValue("3");
      expect(((await (await page.request.get("/api/admin/flags")).json()) as { values: Record<string, unknown> }).values["duels.max"]).toBe(3);

      // the section as an admin sees it, with one flag changed: wide, then at phone width
      await flags.screenshot({ path: "e2e/screenshots/admin-flags.png" });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(row.getByTestId("flag-reset")).toBeVisible();
      await expectNoHorizontalScroll(page);
      const box = await flags.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 390, "the Flags section fits a 390 px screen").toBe(true);
      await flags.screenshot({ path: "e2e/screenshots/admin-flags-mobile.png" });
      await page.setViewportSize({ width: 1440, height: 900 });

      await row.getByTestId("flag-reset").click();
      await expect(row).toHaveAttribute("data-overridden", "false");
      await expect(row.getByTestId("flag-control")).toHaveValue("4");
      await expect(row.getByTestId("flag-default")).toHaveText("Default");
      await expect(row.getByTestId("flag-reset")).toHaveCount(0);
      await expect(flags.getByTestId("flags-message")).toHaveText("Duels per trip is back to its default (4). Trips created from now on get it.");
    } finally {
      // Whatever happened above, no override is left behind: the table is shared with a running worker.
      const res = await page.request.post("/api/admin/flags", { data: { key: "duels.max", value: 4 } });
      expect(res.status()).toBe(200);
      expect(((await res.json()) as { overridden: string[] }).overridden).not.toContain("duels.max");
    }
  });

  test("flags: turning on the paid flag takes a second, explicit tap (nothing is sent in this test)", async ({ page }) => {
    await signIn(page);
    // Nothing this test does may reach the server: every write to the flags route is dropped here.
    const writes: string[] = [];
    await page.route("**/api/admin/flags", (route) => {
      if (route.request().method() === "GET") return route.continue();
      writes.push(route.request().postData() ?? "");
      return route.abort();
    });
    await page.goto("/admin");
    const paid = page.getByTestId("flags").locator('[data-testid="flag-row"][data-key="monitor.price_recheck"]');
    test.skip((await paid.getAttribute("data-overridden")) === "true", "the paid flag is on in this database: not touching it");
    const control = paid.getByTestId("flag-control");
    await control.focus();
    await page.keyboard.press("Space");
    // the first tap only asks
    const confirm = paid.getByTestId("flag-confirm");
    await expect(confirm).toContainText("This spends money");
    await expect(confirm.getByRole("button")).toHaveText(["Keep it off", "Turn on, paid"]);
    await expect(confirm.getByRole("button", { name: "Keep it off" })).toBeFocused();
    await expect(control).toHaveAttribute("aria-checked", "false");
    expect(writes).toEqual([]);
    await page.keyboard.press("Enter"); // "Keep it off"
    await expect(confirm).toHaveCount(0);
    await expect(control).toBeFocused(); // back where the keyboard was
    await expect(control).toHaveAttribute("aria-checked", "false");
    await expect(paid).toHaveAttribute("data-overridden", "false");
    expect(writes).toEqual([]);
  });

  test("the flags route is for admins: signed out it answers 401 and changes nothing", async ({ request }) => {
    expect((await request.get("/api/admin/flags")).status()).toBe(401);
    expect((await request.post("/api/admin/flags", { data: { key: "duels.max", value: 4 } })).status()).toBe(401);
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
      if (list.extras[ready.id]?.total) await expect(cardEl.getByTestId("trip-total")).toContainText(/\d/);
    }
    const withPhoto = list.trips.find((t) => list.extras[t.id]?.photo);
    if (withPhoto) await expect(grid.locator(`article[data-trip="${withPhoto.id}"] img`)).toHaveAttribute("src", /^\/api\/photo\?ref=/);

    // home: the three most recent, with Resume / Open
    await page.goto("/");
    await expect(page.getByTestId("recent-trips").locator("article")).toHaveCount(Math.min(3, list.trips.length));
    await expect(page.getByTestId("express-explainer")).toContainText("Plan it for me");
  });
});
