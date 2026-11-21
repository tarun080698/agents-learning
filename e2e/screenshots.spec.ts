import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * Design reference shots of the fixture Studio and the other screens, saved to e2e/screenshots/.
 * Named <screen>-<desktop|mobile>-<light|dark>.jpg. Not assertions about pixels: a record to look at.
 */
const OUT = path.join("e2e", "screenshots");
/** Dark gets the screens where the theme matters most; light gets everything. */
const DARK_ONLY = new Set(["studio-top", "studio-stays", "studio-days", "studio-reveal", "studio-early", "home", "share", "dossier", "dossier-booking", "studio-debrief"]);

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500);
}

async function scrollLaneTo(page: Page, cardId: string | "top"): Promise<void> {
  await page.evaluate((id) => {
    const lane = document.querySelector<HTMLElement>('[data-testid="lane"]');
    if (!lane) return;
    if (id === "top") { lane.scrollTop = 0; return; }
    const el = lane.querySelector<HTMLElement>(`[data-card-id="${id}"]`);
    if (el) lane.scrollTop = el.offsetTop - 12;
  }, cardId);
  await page.waitForTimeout(450);
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`screenshots (${scheme})`, () => {
    test.use({ colorScheme: scheme });

    test("studio", async ({ page }, info) => {
      const shoot = async (screen: string) => {
        if (scheme === "dark" && !DARK_ONLY.has(screen)) return;
        await page.screenshot({ path: path.join(OUT, `${screen}-${info.project.name}-${scheme}.jpg`), type: "jpeg", quality: 84 });
      };
      await page.goto("/dev/studio?map=static");
      await expect(page.locator('[data-testid="studio"][data-hydrated="true"]')).toBeVisible();
      await settle(page);
      for (const [shot, at] of [["studio-top", "top"], ["studio-duel-route", "c-duel"], ["studio-flights", "c-msg-flights"], ["studio-stays", "c-stay"], ["studio-days", "c-msg-days"], ["studio-details", "c-dining"], ["studio-review", "c-gate"]] as const) {
        await scrollLaneTo(page, at);
        await shoot(shot);
      }
      await page.evaluate(() => { const lane = document.querySelector<HTMLElement>('[data-testid="lane"]'); if (lane) lane.scrollTop = lane.scrollHeight; });
      await page.waitForTimeout(450);
      await shoot("studio-reveal");

      await page.goto("/dev/studio?map=static&state=early");
      await settle(page);
      await shoot("studio-early");

      await page.goto("/dev/studio?map=static&state=done");
      await settle(page);
      await shoot("studio-done");
    });

    test("after the plan", async ({ page }, info) => {
      const shoot = async (screen: string) => {
        if (scheme === "dark" && !DARK_ONLY.has(screen)) return;
        await page.screenshot({ path: path.join(OUT, `${screen}-${info.project.name}-${scheme}.jpg`), type: "jpeg", quality: 84 });
      };
      for (const [shot, url, at] of [
        ["studio-vibe", "/dev/studio?map=static&scenario=vibe&until=c-vibe", "c-vibe"], ["studio-mismatch", "/dev/studio?map=static&scenario=mismatch", "c-mismatch"],
        ["studio-debrief", "/dev/studio?map=static&scenario=after", "c-debrief"], ["studio-after", "/dev/studio?map=static&scenario=after", "c-reveal"],
      ] as const) {
        await page.goto(url);
        await expect(page.locator('[data-testid="studio"][data-hydrated="true"]')).toBeVisible();
        await settle(page);
        await scrollLaneTo(page, at);
        await shoot(shot);
      }
      // the booking list as the Studio shows it: in a sheet over the conversation
      await page.goto("/dev/studio?map=static&scenario=mismatch");
      await expect(page.locator('[data-testid="studio"][data-hydrated="true"]')).toBeVisible();
      await page.getByTestId("attach-confirmation").click();
      await expect(page.getByTestId("booking-panel")).toBeVisible();
      await settle(page);
      await shoot("studio-bookings");
      for (const [shot, url] of [["dossier-booking", "/dev/dossier?map=static&tab=booking"], ["dossier-updates", "/dev/dossier?map=static&tab=updates"]] as const) {
        await page.goto(url);
        await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
        await settle(page);
        await page.getByRole("tabpanel").scrollIntoViewIfNeeded();
        await page.evaluate(() => { const tabs = document.querySelector("[data-tab-strip]"); if (tabs) window.scrollTo(0, tabs.getBoundingClientRect().top + window.scrollY - 8); });
        await page.waitForTimeout(300);
        await shoot(shot);
      }
    });

    test("other screens", async ({ page }, info) => {
      const shoot = async (screen: string) => {
        if (scheme === "dark" && !DARK_ONLY.has(screen)) return;
        await page.screenshot({ path: path.join(OUT, `${screen}-${info.project.name}-${scheme}.jpg`), type: "jpeg", quality: 84 });
      };
      for (const [shot, url] of [["home", "/"], ["login", "/login"], ["dossier", "/dev/dossier?map=static"], ["dossier-stays", "/dev/dossier?map=static&tab=stays"], ["share", "/dev/share?map=static"]] as const) {
        await page.goto(url);
        await settle(page);
        await shoot(shot);
      }
      await page.goto("/dev/share?map=static");
      await settle(page);
      await page.locator("[data-testid='storyboard'] li[data-day='1']").scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await shoot("share-days");
    });
  });
}
