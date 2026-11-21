import { expect, test, type Page } from "@playwright/test";
import { actionFrom, card, openFixture, watchConsole } from "./helpers";

/** Conversation scrolling, send buttons on every free-text field inside a card, and the phone layout without a map. */

const lane = (page: Page) => page.getByTestId("lane");
const gap = (page: Page) => lane(page).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
/** The lane has come to rest at the end of the feed. */
async function expectAtBottom(page: Page): Promise<void> {
  await expect.poll(() => gap(page), { timeout: 4000, message: "the lane should rest at the bottom" }).toBeLessThanOrEqual(2);
}

test.describe("conversation scrolling", () => {
  let errors: () => string[];
  test.beforeEach(async ({ page }) => { errors = watchConsole(page); });
  test.afterEach(async () => { expect(errors(), "console errors").toEqual([]); });

  test("sending a message in a long feed lands at the bottom; the window never scrolls", async ({ page }) => {
    await openFixture(page);
    expect(await lane(page).evaluate((el) => el.scrollHeight > el.clientHeight * 4), "the fixture feed is long").toBe(true);
    await page.getByRole("textbox", { name: "Message the Concierge" }).fill("Make day 3 slower");
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-card-type="user_message"]').last()).toContainText("Make day 3 slower");
    await expectAtBottom(page);
    // it stays there: the old bug sent the lane to the very top a moment after the card animated in
    await page.waitForTimeout(900);
    expect(await gap(page)).toBeLessThanOrEqual(2);
    expect(await lane(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.locator('[data-card-type="user_message"]').last()).toBeInViewport();
  });

  test("the traveler's own send wins even after scrolling far up", async ({ page }) => {
    await openFixture(page);
    await lane(page).evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(150);
    await page.getByRole("textbox", { name: "Message the Concierge" }).fill("And add a cooking class");
    await page.getByTestId("send").click();
    await expectAtBottom(page);
    await expect(page.getByTestId("new-below")).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test("answering a card far up the feed does not throw the reader to the top", async ({ page }) => {
    await openFixture(page);
    await card(page, "c-duel").scrollIntoViewIfNeeded();
    const before = await lane(page).evaluate((el) => el.scrollTop);
    await card(page, "c-duel").locator('[data-duel="a"]').click();
    await page.waitForTimeout(900);
    const after = await lane(page).evaluate((el) => el.scrollTop);
    expect(after, "the lane must not jump to the top").toBeGreaterThan(Math.min(before, 200) - 1);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
});

test.describe("send buttons on free-text fields", () => {
  test("options: the refine box has a Send button, disabled when empty, that posts the refine", async ({ page }) => {
    await openFixture(page);
    const form = card(page, "c-flights").getByTestId("refine-form");
    const send = form.getByRole("button", { name: "Send" });
    await expect(send).toBeVisible();
    await expect(send).toBeDisabled();
    await form.getByRole("textbox").fill("nothing before 9 am");
    await expect(send).toBeEnabled();
    const box = await send.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(page.viewportSize()!.width <= 780 ? 44 : 36);
    expect(await actionFrom(page, () => send.click())).toEqual({ type: "refine", slotId: "flights", text: "nothing before 9 am" });
    await expect(form.getByRole("textbox")).toHaveValue("");
    await expect(send).toBeDisabled(); // busy, then empty
  });

  test("the Send button shows a busy state while the action is in flight", async ({ page }) => {
    await openFixture(page);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/dev/actions", async (route) => { await held; await route.continue(); });
    const form = card(page, "c-stay").getByTestId("refine-form");
    await form.getByRole("textbox").fill("closer to the river");
    await form.getByRole("button", { name: "Send" }).click();
    await expect(form.locator("[data-send]")).toHaveAttribute("aria-busy", "true");
    await expect(form.locator("[data-send]")).toBeDisabled();
    release();
    await expect(form.locator("[data-send]")).not.toHaveAttribute("aria-busy", "true");
  });

  test("day plan: each open day's refine box has a Send button that posts for that day", async ({ page }) => {
    await openFixture(page);
    const days = card(page, "c-days");
    const form = days.getByTestId("day-refine-form");
    const send = form.getByRole("button", { name: "Send" });
    await expect(send).toBeDisabled();
    await days.getByRole("textbox", { name: "Refine day 1" }).fill("start after ten");
    expect(await actionFrom(page, () => send.click())).toEqual({ type: "refine", slotId: "days", text: "start after ten", dayIndex: 0 });
  });

  test("reject reason and ask-card text fields have one too; Enter still submits", async ({ page }) => {
    await openFixture(page);
    const route = card(page, "c-route");
    await route.locator('[data-reject="route-north"]').click();
    const reason = route.getByRole("textbox", { name: /Reason/ });
    const send = route.locator("form", { has: page.getByRole("textbox", { name: /Reason/ }) }).getByRole("button", { name: "Send" });
    await expect(send).toBeDisabled();
    await reason.fill("too cold");
    expect(await actionFrom(page, () => send.click())).toEqual({ type: "reject", slotId: "route", optionId: "route-north", reason: "too cold" });

    const ask = card(page, "c-ask");
    await ask.locator('[data-assumption="origin"]').click();
    const editor = ask.getByTestId("assumption-editor");
    await expect(editor.getByRole("button", { name: "Send" })).toBeDisabled();
    await editor.getByRole("textbox").fill("BOS");
    await expect(editor.getByRole("button", { name: "Send" })).toBeEnabled();
    const typed = await actionFrom(page, () => page.keyboard.press("Enter"));
    expect(typed.type).toMatch(/edit_brief|say/);
  });

  test("no text field inside a card is left without a way to send it", async ({ page }) => {
    for (const q of ["", "scenario=after", "scenario=intake"]) {
      await openFixture(page, q);
      // open what hides inputs: an assumption editor, a reject form
      await card(page, "c-ask").locator("[data-assumption]").first().click({ timeout: 1500 }).catch(() => {});
      await page.locator("[data-reject]").first().click({ timeout: 1500 }).catch(() => {});
      const orphans = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-card-id] input[type="text"], [data-card-id] input:not([type]), [data-card-id] textarea'))
        .filter((el) => el.getBoundingClientRect().width > 0)
        .filter((el) => { const form = el.closest("form") ?? el.closest("[data-card-id]"); return !form?.querySelector('button[type="submit"], [data-send], [data-testid="debrief-send"]'); })
        .map((el) => el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? "input"));
      expect(orphans, `text fields without a send button (${q || "default"})`).toEqual([]);
    }
  });
});

test.describe("phone layout before lock", () => {
  test.beforeEach(({ isMobile }) => { test.skip(!isMobile, "phone layout"); });

  test("no map, strip or toggle in the Studio, and the Maps script is never requested", async ({ page }) => {
    const maps: string[] = [];
    page.on("request", (r) => { if (/maps\.googleapis\.com|maps\.gstatic\.com/.test(r.url())) maps.push(r.url()); });
    await page.goto("/dev/studio"); // live map allowed: nothing but the layout keeps it away
    await expect(page.locator('[data-testid="studio"][data-hydrated="true"]')).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1200);
    await expect(page.getByTestId("map")).toHaveCount(0);
    await expect(page.getByTestId("map-toggle")).toHaveCount(0);
    expect(maps).toEqual([]);
    // the screen is the bar, the conversation and the composer; the board is still one tap away in its sheet
    const boxes = await page.evaluate(() => ["trip-bar", "lane", "composer"].map((id) => { const r = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect(); return { id, top: Math.round(r.top), bottom: Math.round(r.bottom) }; }));
    expect(boxes[0]!.top).toBe(0);
    expect(Math.abs(boxes[1]!.top - boxes[0]!.bottom)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes[2]!.top - boxes[1]!.bottom)).toBeLessThanOrEqual(1);
    expect(boxes[2]!.bottom).toBe(page.viewportSize()!.height);
    await page.getByTestId("open-board").click();
    await expect(page.getByRole("dialog", { name: "Trip board" })).toBeVisible();
  });

  test("once locked, the map is back as a strip in the Studio, and the reveal still links to it in the dossier", async ({ page }) => {
    await openFixture(page, "state=done");
    // after the lock the plan is something to look at: a collapsible strip under the trip bar (see ground.spec.ts)
    await expect(page.getByTestId("map-strip").getByTestId("map")).toBeVisible();
    await expect(page.getByTestId("map-toggle")).toHaveAttribute("aria-expanded", "true");
    const link = page.getByTestId("open-map");
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", /\/dev\/dossier\?tab=itinerary$/);
    await page.goto("/dev/dossier?map=static&tab=itinerary");
    await expect(page.getByTestId("map")).toBeVisible();
  });
});

test("desktop keeps its map beside the conversation", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop layout");
  await openFixture(page);
  await expect(page.getByTestId("map")).toBeVisible();
  await expect(page.getByTestId("open-map")).toBeHidden();
});
