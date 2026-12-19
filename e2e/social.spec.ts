import { expect, test, type Page, type Route } from "@playwright/test";
import { FEED, JUNE, MAYA, OMAR, QUESTIONS } from "../apps/web/src/fixtures/social";
import { expectNoHorizontalScroll, expectPageFits, watchConsole } from "./helpers";

/**
 * The social pages' main flows, on the fixture pages (/dev/social, /dev/wrapped, /dev/share-kit) with the API calls
 * answered here, so nothing needs a session or a database. The last block reads the real pages on the local stack.
 */

const reply = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** The fixture pages call the bell and saved-trip endpoints without a session: those 401s are not what is being tested. */
const IGNORE = [/Failed to load resource/];

/** A second page of the sample feed: same trips, new ids, so cards do not collide. */
const later = (n: number) => FEED.slice(0, n).map((p) => ({ ...p, id: `${p.id}-later`, shareToken: `${p.shareToken}-later` }));

async function ready(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
}

/** True while keyboard focus is inside the open dialog. */
const focusInDialog = (page: Page) => page.evaluate(() => document.activeElement?.closest("[role=dialog]") != null);

test.describe("timeline", () => {
  test("tabs switch, keep what they loaded, and the next page arrives", async ({ page, isMobile }) => {
    const errors = watchConsole(page, IGNORE);
    const asked: string[] = [];
    await page.route("**/api/feed**", (route) => {
      const u = new URL(route.request().url());
      const tab = u.searchParams.get("tab");
      asked.push(`${tab}${u.searchParams.get("cursor") ? `+${u.searchParams.get("cursor")}` : ""}`);
      if (tab === "for_you" && u.searchParams.get("cursor") === "fixture-page-2") return reply(route, { items: later(3), next: null });
      if (tab === "following") return reply(route, { items: later(1), next: null });
      return reply(route, { items: [], next: null });
    });
    await page.goto("/dev/social?more=1");
    await ready(page);

    const cards = page.getByTestId("feed-list").getByTestId("post-card");
    await expect(cards).toHaveCount(3);
    // the next page is fetched when the end of the list comes near
    await expect(async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect(cards).toHaveCount(6, { timeout: 1500 });
    }).toPass({ timeout: 15_000 });
    expect(asked).toContain("for_you+fixture-page-2");
    await expect(page.getByTestId("timeline-status")).toHaveText("6 trips shown");
    await expect(page.getByText("That is every trip here for now.")).toBeVisible();

    // the tabs are a tab list that names the panel they switch
    const tabs = page.getByRole("tablist", { name: "Timeline" });
    const forYou = tabs.getByRole("tab", { name: "For you" });
    const following = tabs.getByRole("tab", { name: "Following" });
    await expect(forYou).toHaveAttribute("aria-selected", "true");
    await expect(forYou).toHaveAttribute("aria-controls", "tl-panel");
    await page.evaluate(() => window.scrollTo(0, 0));
    await following.click();
    await expect(following).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", { name: "Following" })).toHaveAttribute("data-tab", "following");
    await expect(cards).toHaveCount(1);
    expect(new URL(page.url()).searchParams.get("tab")).toBe("following");

    // back to the first tab: what it had is still there, and nothing is fetched again
    const before = asked.length;
    await forYou.click();
    await expect(cards).toHaveCount(6);
    expect(new URL(page.url()).searchParams.get("tab")).toBeNull();
    expect(asked.length).toBe(before);

    if (!isMobile) {
      // arrow keys move between tabs and focus follows
      await forYou.focus();
      await page.keyboard.press("ArrowRight");
      await expect(following).toBeFocused();
      await expect(following).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("End");
      await expect(tabs.getByRole("tab", { name: "From JFK" })).toBeFocused();
      await page.keyboard.press("Home");
      await expect(forYou).toBeFocused();
    }
    expect(errors()).toEqual([]);
  });

  test("a trip on the timeline links to its page; the whole card is not a second tab stop", async ({ page }) => {
    await page.goto("/dev/social");
    await ready(page);
    const first = page.getByTestId("post-card").first();
    await expect(first.getByTestId("post-link")).toHaveAttribute("href", "/share/fixture-p-lisbon");
    // the card-wide overlay link is hidden from keyboard and screen reader, so each card is one stop for its title
    const overlay = first.locator("a[tabindex='-1'][aria-hidden='true']");
    await expect(overlay.last()).toHaveAttribute("href", "/share/fixture-p-lisbon");
  });

  test("an empty tab says what it is for and offers one way forward", async ({ page }) => {
    await page.goto("/dev/social?view=empty");
    await ready(page);
    await expect(page.getByTestId("timeline-empty")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Copying a trip follows its author" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Find a trip to copy" })).toBeVisible();
  });
});

test.describe("the Copy sheet", () => {
  test("opens from the keyboard, traps focus, closes with Escape and hands focus back", async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard use is a desktop concern");
    const errors = watchConsole(page, IGNORE);
    await page.goto("/dev/social?view=trip");
    await ready(page);
    const cta = page.getByTestId("copy-cta");
    await cta.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Make it yours" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect.poll(() => focusInDialog(page), { message: "focus moves into the sheet" }).toBe(true);
    expect(await page.evaluate(() => document.body.style.overflow), "the page behind does not scroll").toBe("hidden");

    // Tab and Shift+Tab never leave the sheet, however long they are held
    for (let i = 0; i < 45; i++) {
      await page.keyboard.press("Tab");
      expect(await focusInDialog(page), `Tab ${i + 1} stays inside`).toBe(true);
    }
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await focusInDialog(page), `Shift+Tab ${i + 1} stays inside`).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(cta).toBeFocused();
    expect(await page.evaluate(() => document.body.style.overflow), "scrolling is back").toBe("");
    expect(errors()).toEqual([]);
  });

  test("the steppers and choices in the sheet can be used from the keyboard", async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard use is a desktop concern");
    await page.goto("/dev/social?view=trip");
    await ready(page);
    await page.getByTestId("copy-cta").focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Make it yours" });
    await expect(dialog).toBeVisible();
    const adults = dialog.getByRole("group", { name: "Adults" });
    await adults.getByRole("button", { name: "One more adults" }).focus();
    await page.keyboard.press("Enter");
    await expect(adults.locator("output")).toHaveText("3");
    await adults.getByRole("button", { name: "One fewer adults" }).focus();
    await page.keyboard.press("Space");
    await expect(adults.locator("output")).toHaveText("2");
    const budget = dialog.getByRole("radiogroup", { name: "Budget" });
    await budget.getByRole("radio", { name: "Lean" }).focus();
    await page.keyboard.press("Enter");
    await expect(budget.getByRole("radio", { name: "Lean" })).toHaveAttribute("aria-checked", "true");
    await expect(budget.getByRole("radio", { name: "Keep theirs" })).toHaveAttribute("aria-checked", "false");
  });

  test("opens by tap, closes with its button and hands focus back", async ({ page }) => {
    await page.goto("/dev/social?view=trip");
    await ready(page);
    const cta = page.getByTestId("copy-cta");
    await cta.click();
    const dialog = page.getByRole("dialog", { name: "Make it yours" });
    await expect(dialog).toBeVisible();
    // a sheet that mounts on the tap must finish fading in: once it stopped half way, and the page showed through it
    await expect.poll(() => dialog.evaluate((el) => getComputedStyle(el).opacity), { message: "the sheet is opaque" }).toBe("1");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
    await expect(cta).toBeFocused();
  });

  test("signed out, copying sends the visitor to sign in and keeps the trip", async ({ page }) => {
    await page.goto("/dev/social?view=trip&signed=0");
    await ready(page);
    await page.getByTestId("copy-cta").click();
    await page.waitForURL(/\/login\?next=/);
    const next = new URL(page.url()).searchParams.get("next") ?? "";
    expect(next).toContain("copy=fixture-p-lisbon");
  });
});

test.describe("Ask the traveler", () => {
  test("a question is sent, shown at the top and announced once", async ({ page }) => {
    const errors = watchConsole(page, IGNORE);
    let sent: Record<string, unknown> | null = null;
    await page.route("**/api/posts/*/questions", async (route) => {
      if (route.request().method() === "POST") {
        sent = route.request().postDataJSON() as Record<string, unknown>;
        return reply(route, { id: "q-new", body: sent.body, place: sent.place ?? null, answer: null, answeredAt: null, createdAt: new Date().toISOString(), asker: MAYA, mine: true }, 201);
      }
      return reply(route, { questions: QUESTIONS });
    });
    await page.goto("/dev/social?view=trip");
    await ready(page);

    const section = page.getByTestId("questions");
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByRole("heading", { name: "Something to ask Maya?" })).toBeVisible();
    await expect(section.getByText("Was the riverside hotel in Porto noisy at night?")).toBeVisible();
    await expect(section.getByText("Only on Friday, when the bars")).toBeVisible(); // the answered one shows its answer
    await expect(section.getByText("Waiting for Maya to answer.")).toBeVisible();

    const box = section.getByLabel("Your question for Maya Lee");
    const ask = section.getByRole("button", { name: "Ask", exact: true });
    await expect(ask).toBeDisabled();
    await box.fill("hi");
    await expect(ask).toBeDisabled(); // three characters at least
    await box.fill("Is Porto worth a second night?");
    await expect(ask).toBeEnabled();
    const about = section.getByRole("radiogroup", { name: "About which place (optional)" });
    await about.getByRole("radio", { name: "Porto" }).click();
    await expect(about.getByRole("radio", { name: "Porto" })).toHaveAttribute("aria-checked", "true");
    await ask.click();

    await expect(section.getByText("Is Porto worth a second night?").first()).toBeVisible();
    expect(sent).toEqual({ body: "Is Porto worth a second night?", place: "Porto" });
    await expect(box).toHaveValue("");
    await expect(page.getByTestId("ask-status")).toHaveText("Your question for Maya Lee was sent.");
    // the new question is the first in the list
    await expect(section.locator("ul > li").first()).toContainText("Is Porto worth a second night?");
    expect(errors()).toEqual([]);
  });

  test("a refusal is spoken as an alert and offers a way forward", async ({ page }) => {
    await page.route("**/api/posts/*/questions", (route) =>
      route.request().method() === "POST" ? reply(route, { error: "Questions need an account.", code: "guest" }, 403) : reply(route, { questions: [] }));
    await page.goto("/dev/social?view=trip");
    await ready(page);
    const section = page.getByTestId("questions");
    await section.getByLabel("Your question for Maya Lee").fill("Is the tram worth it?");
    await section.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(section.getByRole("alert")).toContainText("Questions need an account.");
    await expect(section.getByRole("link", { name: "Create an account" })).toBeVisible();
  });

  test("signed out, the form is replaced by a sign-in link that comes back to the questions", async ({ page }) => {
    await page.route("**/api/posts/*/questions", (route) => reply(route, { questions: QUESTIONS }));
    await page.goto("/dev/social?view=trip&signed=0");
    await ready(page);
    const link = page.getByTestId("questions").getByRole("link", { name: "Sign in" });
    await expect(link).toHaveAttribute("href", /\/login\?next=.*%23ask$/);
    await expect(page.getByTestId("questions").getByLabel("Your question for Maya Lee")).toHaveCount(0);
  });

  test("the author sees an answer box with a name, and Hide", async ({ page }) => {
    await page.route("**/api/posts/*/questions", (route) => reply(route, { questions: QUESTIONS }));
    await page.goto("/dev/social?view=self");
    await ready(page);
    const section = page.getByTestId("questions");
    await expect(section.getByRole("heading", { name: "Questions about your trip" })).toBeVisible();
    await expect(section.getByLabel("Your answer")).toHaveCount(1); // only the unanswered one
    await expect(section.getByRole("button", { name: "Hide" })).toBeVisible();
    await expect(section.getByRole("button", { name: "Answer", exact: true })).toBeDisabled();
  });
});

test.describe("profiles", () => {
  test("shows the follow, the stars, and opens the followers list as a sheet that gives focus back", async ({ page, isMobile }) => {
    const errors = watchConsole(page, IGNORE);
    await page.route("**/api/profiles/maya_lee/people**", (route) => reply(route, { people: [JUNE, OMAR] }));
    await page.goto("/dev/social?view=profile");
    await ready(page);
    const profile = page.getByTestId("profile");
    await expect(profile.getByRole("heading", { level: 1 })).toContainText("Maya Lee");
    // there is no follow button by design: copying a trip and locking the copy follows its author, and says so
    await expect(profile.getByText("You follow @maya_lee because you copied one of their trips.")).toBeVisible();
    await expect(profile.getByText("Stars").first()).toBeVisible();
    await expect(profile.getByRole("button", { name: /Trusted guide/ })).toHaveAttribute("aria-expanded", "false");

    const followers = profile.getByRole("button", { name: /followers$/ });
    if (isMobile) await followers.click(); else { await followers.focus(); await page.keyboard.press("Enter"); }
    const dialog = page.getByRole("dialog", { name: "Followers" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("link")).toHaveCount(4); // an avatar link and a name link for each of the two people, in this layout
    await expect.poll(() => focusInDialog(page)).toBe(true);
    if (isMobile) await dialog.getByRole("button", { name: "Close" }).click(); else await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(followers).toBeFocused();
    expect(errors()).toEqual([]);
  });

  test("the earned tick explains itself from the keyboard and closes with Escape", async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard use is a desktop concern");
    await page.goto("/dev/social?view=profile");
    await ready(page);
    const tick = page.getByTestId("profile").getByRole("button", { name: /Trusted guide/ });
    await tick.focus();
    await page.keyboard.press("Enter");
    await expect(tick).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("tooltip")).toContainText("Earned, never bought");
    await page.keyboard.press("Escape");
    await expect(tick).toHaveAttribute("aria-expanded", "false");
    await expect(tick).toBeFocused();
  });

  test("the more menu takes focus, mutes, and gives focus back on Escape", async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard use is a desktop concern");
    let muted: string | null = null;
    await page.route("**/api/profiles/maya_lee/mute", (route) => { muted = route.request().method(); return reply(route, { muted: route.request().method() === "POST" }); });
    await page.goto("/dev/social?view=profile");
    await ready(page);
    // the profile header carries one menu for phones and one for wide screens: only one is shown
    const menu = page.locator("[data-testid=profile-menu]:visible");
    await menu.focus();
    await page.keyboard.press("Enter");
    const item = page.getByRole("menuitem", { name: /Mute @maya_lee/ });
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(item).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(item).toBeHidden();
    await expect(menu).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(item).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => muted).toBe("POST");
    await expect(page.getByTestId("profile").getByText("Muted. Their trips stay out of your Following tab.")).toBeVisible();
  });

  test("saving a trip (the bookmark) is a toggle that says what it did", async ({ page }) => {
    const calls: string[] = [];
    await page.route("**/api/posts/*/save", (route) => { calls.push(route.request().url()); return reply(route, { saved: true }); });
    await page.goto("/dev/social?view=profile");
    await ready(page);
    const save = page.getByTestId("save").first();
    await expect(save).toHaveAttribute("aria-pressed", "false");
    await expect(save).toHaveAccessibleName("Save this trip");
    await save.click();
    await expect(save).toHaveAttribute("aria-pressed", "true");
    await expect(save).toHaveAccessibleName(/Saved\. Tap to remove/);
    expect(calls).toHaveLength(1);
  });

  test("your own profile has Trips and Saved tabs that name their panel", async ({ page, isMobile }) => {
    await page.route("**/api/me/saved**", (route) => reply(route, { items: [FEED[1]] }));
    await page.goto("/dev/social?view=me");
    await ready(page);
    const tabs = page.getByRole("tablist", { name: "Your profile" });
    await expect(tabs.getByRole("tab", { name: "Trips" })).toHaveAttribute("aria-controls", "pf-panel");
    await expect(page.getByRole("tabpanel", { name: "Trips" })).toBeVisible();
    await tabs.getByRole("tab", { name: "Saved" }).click();
    await expect(page.getByRole("tabpanel", { name: "Saved" })).toBeVisible();
    await expect(page.getByTestId("profile-posts").getByTestId("post-card")).toHaveCount(1);
    if (!isMobile) {
      await tabs.getByRole("tab", { name: "Saved" }).focus();
      await page.keyboard.press("ArrowLeft");
      await expect(tabs.getByRole("tab", { name: "Trips" })).toBeFocused();
    }
  });
});

test.describe("notifications", () => {
  test("mark all read: the rows turn read, the count clears, it is announced and focus stays on the page", async ({ page, isMobile }) => {
    const errors = watchConsole(page, IGNORE);
    await page.goto("/dev/social?view=notifications");
    await ready(page);
    const rows = page.getByTestId("notification");
    await expect(rows).toHaveCount(4);
    await expect(page.locator('[data-testid="notification"][data-read="false"]')).toHaveCount(2);
    await expect(page.getByText("2 new")).toBeVisible();
    // unread is said in words, not only with a dot
    await expect(rows.first()).toContainText("unread");

    const readAll = page.getByRole("button", { name: "Mark all read" });
    if (isMobile) await readAll.click(); else { await readAll.focus(); await page.keyboard.press("Enter"); }
    await expect(page.locator('[data-testid="notification"][data-read="false"]')).toHaveCount(0);
    await expect(page.getByText("All caught up")).toBeVisible();
    await expect(readAll).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: "All notifications marked as read" })).toBeAttached();
    // the button that had focus is gone: focus moved to the heading rather than to nowhere
    await expect(page.getByRole("heading", { level: 1, name: "Notifications" })).toBeFocused();
    expect(errors()).toEqual([]);
  });

  test("a row reads as one sentence with its kind and time, and links where it says", async ({ page }) => {
    await page.goto("/dev/social?view=notifications");
    await ready(page);
    const first = page.getByTestId("notification").first();
    await expect(first).toHaveAttribute("href", "/share/fixture-p-lisbon");
    await expect(first).toContainText("Copied your trip");
    // a row with nowhere to go is a button, not a dead link
    await expect(page.getByTestId("notification").nth(2)).toHaveJSProperty("tagName", "BUTTON");
  });

  test("with nothing to show it says so and points at one next step", async ({ page }) => {
    await page.goto("/dev/social?view=notifications-empty");
    await ready(page);
    await expect(page.getByTestId("notifications-empty")).toContainText("Nothing yet");
    await expect(page.getByRole("link", { name: "Post one of your trips" })).toBeVisible();
  });
});

test.describe("moderator queue", () => {
  test("taking down asks first, keeps focus with the question, and clearing a report moves focus to the page", async ({ page, isMobile }) => {
    const acted: string[] = [];
    await page.route("**/api/admin/reports/*", async (route) => {
      acted.push(`${new URL(route.request().url()).pathname.split("/").pop()}:${(route.request().postDataJSON() as { action: string }).action}`);
      return reply(route, { ok: true });
    });
    await page.goto("/dev/social?view=reports");
    await ready(page);
    const reports = page.getByTestId("report");
    await expect(reports).toHaveCount(2);
    await expect(reports.first().getByRole("heading", { level: 2 })).toContainText("Lisbon and Porto, slowly");
    await expect(reports.nth(1)).toContainText("Held automatically");

    const take = reports.first().getByRole("button", { name: "Take down" });
    if (isMobile) await take.click(); else { await take.focus(); await page.keyboard.press("Enter"); }
    const cancel = reports.first().getByRole("button", { name: "Cancel" });
    await expect(reports.first().getByText("Take it off the timeline")).toBeVisible();
    await expect(cancel).toBeFocused();
    if (isMobile) await cancel.click(); else await page.keyboard.press("Enter");
    await expect(reports.first().getByRole("button", { name: "Take down" })).toBeFocused();

    await reports.first().getByRole("button", { name: "Dismiss reports" }).click();
    await expect(reports).toHaveCount(1);
    expect(acted).toEqual(["r1:dismiss"]);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  });

  test("an empty queue says so", async ({ page }) => {
    await page.goto("/dev/social?view=reports-empty");
    await ready(page);
    await expect(page.getByTestId("reports-empty")).toContainText("No open reports");
  });
});

test.describe("Trip Wrapped", () => {
  test("a slide can be paused, stepped and named; with reduced motion it is a still with no pause control", async ({ page, browser, isMobile }) => {
    await page.goto("/dev/wrapped");
    await ready(page);
    const canvas = page.getByTestId("wrapped-canvas");
    await expect(canvas).toHaveAttribute("role", "img");
    await expect(canvas).toHaveAccessibleName(/\S/);
    const first = await canvas.getAttribute("data-slide");
    const pause = page.getByTestId("wrapped-pause");
    await expect(pause).toHaveAccessibleName("Pause");
    await pause.click();
    await expect(pause).toHaveAccessibleName("Play");
    await expect(page.getByRole("status").or(page.locator("p.sr-only[aria-live]")).first()).toContainText("Paused");
    await page.getByRole("button", { name: "Next slide" }).click();
    await expect(canvas).not.toHaveAttribute("data-slide", first ?? "");
    await expect(page.getByRole("button", { name: "Previous slide" })).toBeEnabled();
    if (!isMobile) {
      await page.keyboard.press("ArrowLeft");
      await expect(canvas).toHaveAttribute("data-slide", first ?? "");
    }

    const still = await browser.newContext({ reducedMotion: "reduce", viewport: page.viewportSize() ?? undefined, hasTouch: isMobile });
    const quiet = await still.newPage();
    await quiet.goto("/dev/wrapped");
    await quiet.waitForLoadState("networkidle");
    await expect(quiet.getByTestId("wrapped-canvas")).toBeVisible();
    await expect(quiet.getByTestId("wrapped-pause")).toHaveCount(0);
    const start = await quiet.getByTestId("wrapped-canvas").getAttribute("data-slide");
    await quiet.waitForTimeout(2500);
    expect(await quiet.getByTestId("wrapped-canvas").getAttribute("data-slide"), "nothing advances on its own").toBe(start);
    await still.close();
  });
});

test.describe("sheets from the public trip page", () => {
  test("the report sheet names its reasons, needs one before it can be sent, and returns focus", async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard use is a desktop concern");
    await page.goto("/dev/social?view=trip");
    await ready(page);
    const open = page.getByRole("button", { name: "Report this trip" });
    await open.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Report this trip" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("radiogroup", { name: "What is wrong" }).getByRole("radio")).toHaveCount(5);
    await expect(dialog.getByRole("button", { name: "Send report" })).toBeDisabled();
    await dialog.getByRole("radio", { name: /Spam or advertising/ }).click();
    await expect(dialog.getByRole("button", { name: "Send report" })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("the share sheet opens and closes by keyboard and returns focus", async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard use is a desktop concern");
    await page.goto("/dev/social?view=trip");
    await ready(page);
    const open = page.getByTestId("share-open");
    await open.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect.poll(() => focusInDialog(page)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });
});

/* ------------------------------------------------------------------ nothing scrolls sideways at 390 px */

const PHONE_PAGES = [
  "/dev/social", "/dev/social?signed=0", "/dev/social?view=empty", "/dev/social?view=trip", "/dev/social?view=trip&signed=0", "/dev/social?view=self", "/dev/social?view=profile",
  "/dev/social?view=me", "/dev/social?view=composer", "/dev/social?view=composer-live", "/dev/social?view=notifications", "/dev/social?view=reports", "/dev/social?view=join",
  "/dev/social?view=join-closed", "/dev/social?view=join-missing", "/dev/share-kit", "/dev/wrapped", "/dev/wrapped?case=big", "/dev/dossier?map=static",
];

test.describe("a phone, 390 px wide", () => {
  for (const path of PHONE_PAGES) {
    test(`no horizontal scroll on ${path}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(path);
      await ready(page);
      await expectPageFits(page);
      await expectNoHorizontalScroll(page);
    });
  }

  test("a long title and a long caption wrap instead of pushing the page wide", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dev/social?view=trip");
    await ready(page);
    await page.evaluate(() => {
      const t = document.querySelector<HTMLElement>("[data-testid=share-title]");
      if (t) t.textContent = "Lisbonandportoandtheentirewestcoastofportugalinthelateautumnslowly and then some more words after";
      const c = document.querySelector<HTMLElement>("[data-testid=caption]");
      if (c) c.textContent = "A".repeat(400);
    });
    await expectPageFits(page);
  });
});

/* ------------------------------------------------------------------ real pages (local stack, read only) */

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await expect(page.getByTestId("login-submit")).toBeEnabled();
  await page.getByLabel("Email").fill("test@trip.local");
  await page.getByLabel("Password").fill("trip-test-1234");
  await page.getByTestId("login-submit").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

test.describe("real pages, signed in (read only)", () => {
  test.beforeEach(async ({ request, page }) => {
    const health = await request.get("/sb/auth/v1/health").catch(() => null);
    test.skip(!health || health.status() !== 200, "local Supabase is not running");
    await page.route("**/api/photo**", (route) => route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") }));
    // opening a trip counts a view: this spec writes nothing
    await page.route("**/api/posts/*/view", (route) => route.fulfill({ status: 204 }));
  });

  test("the timeline loads its first page, opens a trip, and shows the trip's page", async ({ page }) => {
    test.setTimeout(240_000);
    const errors = watchConsole(page, IGNORE);
    await signIn(page);
    await page.goto("/timeline", { timeout: 90_000 });
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Trips people");
    const cards = page.getByTestId("feed-list").getByTestId("post-card");
    await expect(cards.first()).toBeVisible({ timeout: 30_000 });
    const link = cards.first().getByTestId("post-link");
    const title = (await link.innerText()).trim();
    const href = await link.getAttribute("href");
    await link.click();
    await page.waitForURL(/\/share\//, { timeout: 90_000 });
    expect(new URL(page.url()).pathname).toBe(href);
    await expect(page.getByTestId("share-title")).toHaveText(title, { timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    expect(errors()).toEqual([]);
  });

  test("the real pages fit a 390 px phone", async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page);
    const feed = (await (await page.request.get("/api/feed?tab=for_you", { timeout: 60_000 })).json()) as { items: { shareToken: string; author: { handle: string } }[] };
    const first = feed.items[0];
    if (!first) throw new Error("the seeded database has no shared trip");
    for (const path of ["/timeline", "/timeline?tab=popular", `/u/${first.author.handle}`, "/u/test", `/share/${first.shareToken}`, "/notifications", "/from/JFK", "/to/vietnam", "/wrapped", "/join/not-a-real-invite", "/admin/reports"]) {
      await page.goto(path, { timeout: 90_000 });
      await ready(page);
      const { doc, vw } = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: window.innerWidth }));
      expect(doc, `${path.replace(first.shareToken, "<token>")} is wider than the phone`).toBeLessThanOrEqual(vw);
    }
  });
});
