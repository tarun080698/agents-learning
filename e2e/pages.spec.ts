import { request as playwrightRequest, expect, test } from "@playwright/test";
import { actionFrom, expectPageFits, postFrom, watchConsole } from "./helpers";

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
    // the booking upload and the monitor check belong to the trip's owner too
    expect((await request.post("/api/trips/abc/monitor", { data: { force: true } })).status()).toBe(401);
    expect((await request.post("/api/trips/abc/bookings", { multipart: { file: { name: "c.txt", mimeType: "text/plain", buffer: Buffer.from("Booking reference: ZX8K2P") } } })).status()).toBe(401);
    expect((await request.post("/api/dev/bookings", { data: {} })).status()).toBe(400);
    expect((await request.post("/api/dev/actions", { data: { type: "booking_resolve", bookingId: "b", choice: "keep" } })).status()).toBe(400);
    expect((await request.post("/api/dev/actions", { data: { type: "debrief_answer", cardId: "c", pace: "fine" } })).status()).toBe(400);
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
      Budget: "$1,860", Booking: "Vietnam e-visa application", Updates: "Heavy rain likely on Day 3 in Hoi An", Packing: "Light rain jacket",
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

  test("dossier fixture: the status, the booking progress and the way back in are in the header", async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto("/dev/dossier?map=static");
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByTestId("dossier-status")).toHaveText("Ready · v1");
    await expect(page.getByTestId("dossier-booking")).toHaveText("1 of 3 booked");
    expect(await actionFrom(page, () => page.getByTestId("im-back").click())).toEqual({ type: "debrief_start" });
    await page.waitForURL(/\/dev\/studio\?scenario=after/); // on to the three questions
    await expect(page.getByTestId("debrief")).toBeVisible();

    await page.goto("/dev/dossier?map=static");
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    expect(await actionFrom(page, () => page.getByTestId("archive-trip").click())).toEqual({ type: "archive", archived: true });

    for (const [status, label] of [["booked", "Booked · v1"], ["traveling", "Traveling · v1"], ["completed", "Completed · v1"]] as const) {
      await page.goto(`/dev/dossier?map=static&status=${status}`);
      await expect(page.getByTestId("dossier-status")).toHaveText(label);
      await expect(page.getByTestId("dossier-status")).toHaveAttribute("data-status", status);
    }
    // archived: read-only, with a way back; nothing else on the page changes the trip
    await page.goto("/dev/dossier?map=static&status=archived&tab=booking");
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByTestId("dossier-status")).toHaveText("Archived");
    await expect(page.getByTestId("archived-banner")).toContainText("This trip is archived");
    await expect(page.getByTestId("archive-trip")).toHaveCount(0);
    await expect(page.getByTestId("im-back")).toHaveCount(0);
    await expect(page.getByTestId("booking-attach")).toHaveCount(0);
    await expect(page.getByTestId("booking-remove")).toHaveCount(0);
    expect(await actionFrom(page, () => page.getByTestId("restore").click())).toEqual({ type: "archive", archived: false });
    expect(errors()).toEqual([]);
  });

  test("dossier fixture: the Booking tab lists what to book, what is booked and what needs a look", async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto("/dev/dossier?map=static&tab=booking");
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByRole("tab", { name: "Booking", exact: true })).toHaveAttribute("aria-selected", "true");
    const panel = page.getByTestId("booking-panel");
    await expect(panel.getByTestId("booking-progress")).toHaveText("1 of 3 booked");
    const rows = panel.getByTestId("bookable");
    expect(await rows.evaluateAll((els) => els.map((el) => `${el.getAttribute("data-slot")}:${el.getAttribute("data-booked")}`))).toEqual(["flights:true", "stay:hoi-an:false", "stay:da-nang:false", "days:false"]);
    const flights = panel.locator('[data-testid="bookable"][data-slot="flights"]');
    for (const text of ["Korean Air", "ZX8K2P", "JFK → DAD · KE82, KE461", "$1,120", "Alex Morgan", "korean-air-e-ticket.pdf", "non-refundable after departure"]) await expect(flights).toContainText(text);
    const hoiAn = panel.locator('[data-testid="bookable"][data-slot="stay:hoi-an"]');
    await expect(hoiAn.getByTestId("booking-review")).toContainText("Confirmation is for Feb 23–26, the plan has Feb 22–25.");
    expect(await actionFrom(page, () => hoiAn.locator('[data-resolve="update_plan"]').click())).toEqual({ type: "booking_resolve", bookingId: "bk-hoi-an", choice: "update_plan" });
    // an activity can be attached anyway or discarded, but the plan is not rewritten from it
    await expect(panel.locator('[data-testid="bookable"][data-item="cooking-class"]')).toContainText("Not booked");

    // paste with a row as the hint; then the general entry with a file
    const daNang = panel.locator('[data-testid="bookable"][data-slot="stay:da-nang"]');
    await daNang.getByTestId("booking-attach").click();
    await panel.getByTestId("booking-paste").fill("Hotel: My Khe Beachfront Hotel");
    expect(await actionFrom(page, () => panel.getByTestId("booking-submit").click())).toEqual({ type: "booking_submit", text: "Hotel: My Khe Beachfront Hotel", slotId: "stay:da-nang" });
    await expect(panel.getByTestId("booking-pending")).toBeVisible();
    await expect(panel.getByTestId("booking-pending")).toHaveCount(0, { timeout: 6000 });
    await panel.getByTestId("booking-any").click();
    await expect(panel.getByTestId("booking-demo-note")).toBeVisible();
    await panel.getByTestId("booking-file").setInputFiles({ name: "e-ticket.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 fixture") });
    const upload = postFrom(page, /^\/api\/dev\/bookings$/, async () => undefined);
    expect(await actionFrom(page, () => panel.getByTestId("booking-submit").click())).toEqual({ type: "booking_submit", fileId: "00000000-0000-4000-8000-00000000f11e", fileName: "e-ticket.pdf" });
    await upload;
    await expect(panel.getByTestId("booking-pending")).toBeVisible();
    await daNang.getByTestId("booking-mark").click();
    await panel.getByTestId("booking-code").fill("MK-77102");
    expect(await actionFrom(page, () => panel.getByTestId("booking-mark-submit").click())).toEqual({ type: "booking_mark", slotId: "stay:da-nang", code: "MK-77102" });
    expect(await actionFrom(page, () => flights.getByTestId("booking-remove").click())).toEqual({ type: "booking_remove", bookingId: "bk-flights" });
    // the booking links are still there, under the list
    await expect(page.getByTestId("booking-links")).toContainText("Korean Air · JFK ⇄ DAD via ICN");
    await expectPageFits(page);
    expect(errors()).toEqual([]);
  });

  test("dossier fixture: the Updates tab lists the monitor's findings and checks on demand", async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto("/dev/dossier?map=static&tab=updates");
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByRole("tab", { name: "Updates" })).toHaveAttribute("aria-selected", "true");
    const rows = page.getByTestId("update-row");
    expect(await rows.evaluateAll((els) => els.map((el) => `${el.getAttribute("data-kind")}:${el.getAttribute("data-severity")}`))).toEqual(["all_clear:info", "checkin:info", "deadline:critical", "weather:warning"]);
    // status is text as well as colour
    await expect(rows.nth(0)).toContainText("All clear");
    await expect(rows.nth(1)).toContainText("Good to know");
    await expect(rows.nth(2)).toContainText("Needs attention");
    await expect(rows.nth(2)).toContainText("Deadline passed: e-visa");
    await expect(rows.nth(3)).toContainText("Heads up");
    await expect(page.getByTestId("last-checked")).toContainText("Last checked");
    const check = await postFrom(page, /^\/api\/dev\/monitor$/, () => page.getByTestId("check-now").click());
    expect(check.postDataJSON()).toEqual({ force: true });
    await expect(page.getByTestId("check-now")).toBeEnabled();
    await expectPageFits(page);

    // when checks are off the button says why instead of doing nothing
    await page.goto("/dev/dossier?map=static&tab=updates&status=completed");
    await expect(page.getByTestId("check-now")).toBeDisabled();
    await expect(page.getByTestId("updates")).toContainText("The trip is over, so there is nothing left to check.");
    expect(errors()).toEqual([]);
  });

  test("share fixture: booked items carry a mark and nothing that identifies the booking", async ({ page }) => {
    await page.goto("/dev/share?map=static");
    await expect(page.getByTestId("share-title")).toHaveText("Central Vietnam");
    await expect(page.locator('[data-booked-mark="flights"]')).toHaveText("Booked");
    await expect(page.locator('[data-booked-mark^="stay:"]')).toHaveCount(0); // neither stay is booked in the fixture
    const text = (await page.locator("body").innerText()) + (await page.content());
    for (const secret of ["ZX8K2P", "Alex Morgan", "korean-air-e-ticket", "HX-20417"]) expect(text, secret).not.toContain(secret);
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
