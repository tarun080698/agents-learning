import { expect, test } from "@playwright/test";
import { actionFrom, card, expectNoHorizontalScroll, openFixture, watchConsole } from "./helpers";

/**
 * Home-currency display and the engine's "plans meet reality" cards, on the fixture Studio.
 * ?currency=AUD|INR shows the fixture with a display rate (1 USD = 1.50 AUD, 84.2 INR); ?scenario=changes adds a
 * caution notice, a reopened day plan, a failed dining search and a stay with a rate range.
 */
test.describe("home currency", () => {
  let errors: () => string[];
  test.beforeEach(async ({ page }) => { errors = watchConsole(page); });
  test.afterEach(async () => { expect(errors(), "console errors").toEqual([]); });

  test("without a display rate, prices are in the trip's own currency and nothing is marked approximate", async ({ page }) => {
    await openFixture(page);
    await expect(card(page, "c-flights").getByTestId("price").first()).toContainText("$1,120");
    await expect(page.locator("[data-money-base]")).toHaveCount(0);
    await expect(card(page, "c-review").getByTestId("budget-base")).toHaveCount(0);
  });

  test("AUD leads everywhere a price is shown, with the USD amount beside it", async ({ page, isMobile }) => {
    await openFixture(page, "currency=AUD");
    // options: flights (total) and stays (per night)
    const flight = card(page, "c-flights").getByTestId("price").first();
    await expect(flight).toContainText("A$1,680");
    await expect(flight.locator("[data-money-base]")).toHaveText("· ≈ $1,120");
    const stay = card(page, "c-stay").getByTestId("price").first();
    await expect(stay).toContainText("A$117");
    await expect(stay).toContainText("/ night");
    await expect(stay.locator("[data-money-base]")).toHaveText("· ≈ $78");
    // a decided stay's summary line
    await expect(card(page, "c-stay-dn")).toContainText("A$98 / night");
    // day items and the checklist keep the USD amount on hover and for screen readers
    await card(page, "c-days").locator('[data-day="0"] > button').click().catch(() => {});
    const cost = card(page, "c-checklist").locator("[data-money='AUD']").first();
    await expect(cost).toHaveText(/A\$38/);
    await expect(cost).toHaveAttribute("title", /≈ \$25 · 1 USD = 1\.50 AUD/);
    // review: every line, the total, the cap, and the rate it was converted at
    const review = card(page, "c-review");
    await expect(review.getByTestId("budget-table")).toContainText("A$1,680");
    await expect(review.getByTestId("budget-table")).toContainText("A$2,790");
    await expect(review.getByTestId("budget-table")).toContainText("of A$3,000");
    await expect(review.getByTestId("budget-base")).toHaveText("≈ $1,860 · 1 USD = 1.50 AUD · rate of Nov 21");
    // reveal
    await expect(page.getByTestId("reveal-total")).toContainText("A$2,790");
    await expect(page.getByTestId("reveal-total")).toContainText("≈ $1,860");
    // trip bar meter (wide screens)
    if (!isMobile) {
      const meter = page.getByTestId("budget-meter");
      await expect(meter).toContainText("A$2,031");
      await expect(meter).toContainText("/ A$3,000");
      await expect(meter.locator("[data-money='AUD']")).toHaveAttribute("title", /≈ \$1,354 of \$2,000/);
    }
    await expectNoHorizontalScroll(page);
  });

  test("INR is grouped the Indian way", async ({ page, isMobile }) => {
    await openFixture(page, "currency=INR");
    await expect(card(page, "c-flights").getByTestId("price").first()).toContainText("₹94,304");
    await expect(card(page, "c-review").getByTestId("budget-table")).toContainText("₹1,56,612");
    await expect(card(page, "c-review").getByTestId("budget-table")).toContainText("of ₹1,68,400");
    if (!isMobile) await expect(page.getByTestId("budget-meter")).toContainText("₹1,14,007");
    await expectNoHorizontalScroll(page);
  });

  test("trip details: picking a currency sends one edit_brief with only that field", async ({ page }) => {
    await openFixture(page);
    await page.getByTestId("trip-details-open").click();
    const form = page.getByTestId("trip-details-form");
    const select = form.getByTestId("details-currency");
    await expect(select).toHaveValue("USD");
    await expect(form.getByTestId("details-currency-note")).toContainText("in USD");
    await select.selectOption("AUD");
    await expect(form.getByTestId("details-summary")).toHaveText("Prices in AUD");
    await expect(form.getByTestId("details-currency-note")).toContainText("Prices switch to AUD once a rate is in");
    const action = await actionFrom(page, () => form.getByTestId("details-save").click());
    expect(action).toEqual({ type: "edit_brief", patch: { budget: { displayCurrency: "AUD" } }, confirmed: false });
    // the trip takes it at once: no gate to confirm, the form closes and says what was saved
    await expect(page.getByTestId("toasts")).toContainText("Trip details saved · prices in AUD");
    await expect(page.getByTestId("trip-details-form")).toHaveCount(0);
    await expect(page.locator('[data-card-id] [data-gate="change_brief"]')).toHaveCount(0);
    // until a rate is in, amounts stay as priced (the fixture has no engine to fetch one); with the rate, AUD leads
    await expect(card(page, "c-flights").getByTestId("price").first()).toContainText("$1,120");
    await page.getByTestId("trip-details-open").click();
    await expect(page.getByTestId("trip-details-form").getByTestId("details-currency")).toHaveValue("AUD");
    await openFixture(page, "currency=AUD");
    await expect(card(page, "c-flights").getByTestId("price").first()).toContainText("A$1,680");
  });

  test("trip details: an active rate is explained, and going back to USD sends null", async ({ page }) => {
    await openFixture(page, "currency=AUD");
    await page.getByTestId("trip-details-open").click();
    const form = page.getByTestId("trip-details-form");
    await expect(form.getByTestId("details-currency")).toHaveValue("AUD");
    await expect(form.getByTestId("details-currency-note")).toContainText("1 USD = 1.50 AUD");
    await form.getByTestId("details-currency").selectOption("USD");
    const action = await actionFrom(page, () => form.getByTestId("details-save").click());
    expect(action).toEqual({ type: "edit_brief", patch: { budget: { displayCurrency: null } }, confirmed: false });
    await expect(page.getByTestId("toasts")).toContainText("Trip details saved");
    await expect(page.getByTestId("toasts").getByRole("alert")).toHaveCount(0); // not the "could not switch" refusal
  });

  test("the assumed home currency is a chip on the ask card, and tapping it opens the currency control", async ({ page }) => {
    // priced in the trip's own currency: nothing was assumed, so there is no chip
    await openFixture(page, "until=c-ask");
    await expect(card(page, "c-ask").locator("[data-assumption]").first()).toBeVisible();
    await expect(card(page, "c-ask").locator('[data-assumption="displayCurrency"]')).toHaveCount(0);

    await openFixture(page, "currency=AUD&until=c-ask");
    const ask = card(page, "c-ask");
    const chip = ask.locator('[data-assumption="displayCurrency"]');
    await expect(chip).toContainText("Prices in AUD");
    await chip.click();
    const editor = ask.getByTestId("assumption-editor");
    await expect(editor).toContainText("Change Prices in AUD");
    const select = editor.getByTestId("assumption-currency");
    await expect(select).toHaveValue("AUD");
    await expect(select).toBeFocused();
    await expect(editor.getByRole("button", { name: "Change" })).toBeDisabled(); // nothing to change yet
    await select.selectOption("EUR");
    const picked = await actionFrom(page, () => editor.getByRole("button", { name: "Change" }).click());
    expect(picked).toEqual({ type: "edit_brief", patch: { budget: { displayCurrency: "EUR" } }, confirmed: false });
    await expect(editor).toHaveCount(0);
    await expect(chip).toContainText("Prices in EUR");

    // back to the trip's own currency clears the choice
    await chip.click();
    await ask.getByTestId("assumption-currency").selectOption("USD");
    const cleared = await actionFrom(page, () => ask.getByTestId("assumption-editor").getByRole("button", { name: "Change" }).click());
    expect(cleared).toEqual({ type: "edit_brief", patch: { budget: { displayCurrency: null } }, confirmed: false });
    await expectNoHorizontalScroll(page);
  });

  test("dossier and share page convert too", async ({ page }) => {
    await page.goto("/dev/dossier?map=static&currency=AUD&tab=budget");
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByRole("tabpanel")).toContainText("A$2,790");
    await expect(page.getByTestId("budget-base")).toContainText("≈ $1,860");
    await page.getByRole("tab", { name: "Stays & flights" }).click();
    await expect(page.getByRole("tabpanel")).toContainText("A$1,680");
    await expect(page.getByRole("tabpanel")).toContainText("≈ $1,120");
    await expect(page.getByRole("tabpanel")).toContainText("A$117");

    await page.goto("/dev/share?map=static&currency=AUD");
    await expect(page.getByTestId("share-total")).toHaveText("A$2,790");
    await expect(page.getByTestId("storyboard")).toContainText("≈ $1,860");
    // the same pages in USD say nothing about approximation
    await page.goto("/dev/share?map=static");
    await expect(page.getByTestId("share-total")).toHaveText("$1,860");
    await expect(page.locator("[data-money-base]")).toHaveCount(0);
  });
});

test.describe("trip details: archive", () => {
  test("Archive trip asks first, then sends the archive action and leaves for the trips list", async ({ page }) => {
    await openFixture(page);
    await page.getByTestId("trip-details-open").click();
    const archive = page.getByTestId("trip-details-form").getByTestId("details-archive");
    await archive.getByRole("button", { name: "Archive trip" }).click();
    // the first tap only asks, and the safe answer has the focus
    await expect(archive).toContainText("Archive this trip?");
    await expect(archive).toContainText("Nothing is deleted");
    await expect(archive.getByRole("button", { name: "Keep it" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(archive.getByRole("button", { name: "Archive trip" })).toBeFocused();
    await expect(archive.getByTestId("details-archive-confirm")).toHaveCount(0);

    await archive.getByRole("button", { name: "Archive trip" }).click();
    const action = await actionFrom(page, () => archive.getByTestId("details-archive-confirm").click());
    expect(action).toEqual({ type: "archive", archived: true });
    // /trips, or the sign-in page in front of it: the fixture Studio has no session
    await page.waitForURL((u) => u.pathname === "/trips" || (u.pathname === "/login" && u.searchParams.get("next") === "/trips"));
  });
});

test.describe("when plans meet reality", () => {
  let errors: () => string[];
  test.beforeEach(async ({ page }) => { errors = watchConsole(page); });
  test.afterEach(async () => { expect(errors(), "console errors").toEqual([]); });

  test("a caution is a notice with nothing to answer, placed before the route options", async ({ page }) => {
    await openFixture(page, "scenario=changes");
    const caution = card(page, "c-caution");
    await expect(caution).toContainText("A tight fit, honestly");
    await expect(caution).toContainText("Heads up");
    await expect(caution.getByRole("button")).toHaveCount(0);
    const order = await page.locator("[data-card-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-card-id")));
    expect(order.indexOf("c-caution")).toBeLessThan(order.indexOf("c-route"));
    // up to two duels sit before the route card
    expect(order.indexOf("c-duel-done")).toBeLessThan(order.indexOf("c-route"));
    expect(order.indexOf("c-duel")).toBeLessThan(order.indexOf("c-route"));
  });

  test("a failed dining search offers retry or skip, and each sends its choice", async ({ page }) => {
    await openFixture(page, "scenario=changes");
    const failed = card(page, "c-dining-failed");
    await expect(failed).toContainText("I couldn't line up places to eat");
    await expect(failed.getByRole("button")).toHaveText(["Try again", "Skip for now"]);
    expect(await actionFrom(page, () => failed.getByRole("button", { name: "Try again" }).click())).toEqual({ type: "notice_choice", cardId: "c-dining-failed", choice: "retry" });
    await expect(failed.locator("[data-collapsed]")).toContainText("Try again");

    await openFixture(page, "scenario=changes");
    expect(await actionFrom(page, () => card(page, "c-dining-failed").locator('[data-choice="skip"]').click())).toEqual({ type: "notice_choice", cardId: "c-dining-failed", choice: "skip" });
  });

  test("a reopened day plan says which days changed and why, and asks again", async ({ page }) => {
    await openFixture(page, "scenario=changes");
    // which days comes from the card's own `reopened` field ({ days: [4, 5], reason }); the cause from the step above it
    const days = card(page, "c-days");
    const banner = days.getByTestId("days-reopened");
    await expect(banner).toContainText("Days 4 and 5 changed after your choice for Stays · Da Nang");
    await expect(banner).toContainText("Nothing goes back into the plan until you accept it");
    await expect(days.locator("[data-changed]")).toHaveCount(2);
    await expect(days.locator('[data-day="3"] [data-changed]')).toHaveText("Changed");
    await expect(days.locator('[data-day="0"] [data-changed]')).toHaveCount(0);
    // the first changed day is the one that is open
    await expect(days.locator('[data-day="3"] > button')).toHaveAttribute("aria-expanded", "true");
    await expect(days.locator("[data-accept]")).toHaveText(/Accept the changes/);
    expect(await actionFrom(page, () => days.locator("[data-accept]").click())).toEqual({ type: "accept", cardId: "c-days" });
    await expect(days.getByTestId("days-reopened")).toHaveCount(0);

    // an ordinary first plan carries none of that
    await openFixture(page);
    await expect(card(page, "c-days").getByTestId("days-reopened")).toHaveCount(0);
    await expect(card(page, "c-days").locator("[data-accept]")).toHaveText(/Looks good/);
  });

  test("flights say when they leave before the trip starts; stays show how firm the rate is", async ({ page }) => {
    await openFixture(page, "scenario=changes&currency=AUD");
    const flights = card(page, "c-flights");
    await expect(flights.locator('[data-option="fl-icn"]').getByTestId("leaves-before")).toHaveText("Leaves the day before");
    await expect(flights.locator('[data-option="fl-stopover"]').getByTestId("leaves-before")).toHaveText("Leaves 2 days before");
    await expect(flights.locator('[data-option="fl-icn"]')).toContainText("01:05");
    await expect(flights.locator('[data-option="fl-icn"]')).toContainText("Feb 21");

    const range = card(page, "c-stay").locator('[data-option="st-riverside"]').getByTestId("rate-range");
    await expect(range).toContainText("Usually A$105–A$143 a night");
    await expect(range).toContainText("(≈ $70–$95)");
    await expect(range).toContainText("Typical for this kind of place in Hoi An on these dates");
    // the estimate is not also repeated in the fact list
    await expect(card(page, "c-stay").locator('[data-option="st-riverside"]')).not.toContainText("check the live rate");
    await expect(card(page, "c-stay").locator('[data-option="st-homestay"]').getByTestId("rate-range")).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });
});
