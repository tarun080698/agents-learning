import { expect, test } from "@playwright/test";
import { CARD_TYPES, actionFrom, card, expectNoHorizontalScroll, openFixture, watchConsole } from "./helpers";

/** Fixture Studio (/dev/studio): no engine, no auth. Actions POST to a validating echo route. */
test.describe("studio fixture", () => {
  let errors: () => string[];
  test.beforeEach(async ({ page }) => { errors = watchConsole(page, [/status of 500/, /status of 409/]); });
  test.afterEach(async () => { expect(errors(), "console errors").toEqual([]); });

  test("renders every card type", async ({ page }) => {
    await openFixture(page);
    for (const type of CARD_TYPES) await expect(page.locator(`[data-card-type="${type}"]`).first(), type).toBeAttached();
    // every option kind gets its own body
    await expect(card(page, "c-route").getByText("Hoi An 3N + Da Nang 1N")).toBeVisible();
    await expect(card(page, "c-flights").getByText("21h 36m").first()).toBeVisible();
    await expect(card(page, "c-stay").getByText("8 min walk")).toBeVisible();
    await expect(card(page, "c-stay").locator("[data-pick]")).toHaveCount(1);
    await expect(card(page, "c-stay").getByTestId("because")).toContainText("Eight minutes on foot");
    // an answered card is a compact summary that still says what was chosen
    await expect(card(page, "c-stay-dn")).toHaveAttribute("data-card-state", "answered");
    await expect(card(page, "c-stay-dn")).toContainText("My Khe Beachfront Hotel");
    await expect(card(page, "c-stay-dn")).toContainText("picked for you");
  });

  test("trip bar, crew, board and map reflect the view", async ({ page, isMobile }) => {
    await openFixture(page);
    await expect(page.getByTestId("trip-title")).toHaveText("Central Vietnam");
    await expect(page.getByRole("progressbar", { name: /2 of 8 decisions/ })).toBeVisible();
    await expect(page.getByTestId("crew-live")).toContainText("Food Scout");
    await expect(page.getByTestId("map")).toHaveAttribute("data-map", "static");
    await expect(page.locator('[data-pin="stay-da-nang"]')).toBeAttached();
    await expect(page.locator('[data-path="day-0"]')).toBeAttached();
    if (isMobile) {
      await page.getByTestId("open-board").click();
      await expect(page.getByRole("dialog", { name: "Trip board" }).locator('[data-slot-chip="flights"]')).toBeVisible();
      await page.keyboard.press("Escape");
      await page.getByTestId("crew-pill").click();
      await expect(page.getByTestId("crew-list")).toContainText("Logistics Officer");
    } else {
      await expect(page.getByTestId("budget-meter")).toContainText("$1,354");
      await expect(page.locator('[data-slot-chip="stay:da-nang"]')).toHaveAttribute("data-status", "decided");
      await page.getByRole("list", { name: "Crew" }).locator('[data-crew="food_scout"]').hover();
      await expect(page.getByTestId("crew-popover")).toContainText("Checking which places need booking");
    }
  });

  test("ask: chips answer both questions in one action", async ({ page }) => {
    await openFixture(page);
    const ask = card(page, "c-ask");
    await ask.getByRole("button", { name: "Feb", exact: true }).click();
    const action = await actionFrom(page, () => ask.getByRole("button", { name: "Unhurried" }).click());
    expect(action).toEqual({ type: "answer", cardId: "c-ask", answers: { dates: "2027-02", pace: "relaxed" } });
    await expect(ask).toHaveAttribute("data-card-state", "answered");
    await expect(ask.locator("[data-collapsed]")).toContainText("Feb");
  });

  test("ask: date range picker answers with an ISO range", async ({ page }) => {
    await openFixture(page, "state=early");
    const ask = card(page, "c-ask");
    await ask.getByRole("button", { name: "Pick dates" }).click();
    const picker = ask.getByTestId("date-range");
    await picker.locator("button[data-day]:not([disabled])").nth(3).click();
    const action = await actionFrom(page, () => picker.getByRole("button", { name: /Confirm dates/ }).click());
    expect(action.type).toBe("answer");
    const dates = (action.answers as Record<string, string>).dates ?? "";
    expect(dates).toMatch(/^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/);
    const [start, end] = dates.split("..") as [string, string];
    expect((Date.parse(end) - Date.parse(start)) / 86_400_000).toBe(4); // the brief already says 4 nights
  });

  test("ask: assumption chips edit the brief inline", async ({ page }) => {
    await openFixture(page);
    const ask = card(page, "c-ask");
    await ask.locator('[data-assumption="travelers"]').click();
    const preset = await actionFrom(page, () => ask.getByTestId("assumption-editor").getByRole("button", { name: "Two of us" }).click());
    expect(preset).toEqual({ type: "edit_brief", patch: { travelers: { adults: 2, children: 0 } }, confirmed: false });
    await expect(ask.locator('[data-assumption="travelers"]')).toContainText("Two of us");

    await ask.locator('[data-assumption="origin"]').click();
    await ask.getByTestId("assumption-editor").getByRole("textbox").fill("bos");
    const typed = await actionFrom(page, () => page.keyboard.press("Enter"));
    // both halves of the origin travel together, so the old city never stays attached to a new airport
    expect(typed).toEqual({ type: "edit_brief", patch: { origin: { airport: "BOS", city: "Boston" } }, confirmed: false });
    await expect(ask.locator('[data-assumption="origin"]')).toContainText("From BOS");

    // one tap on a suggested airport does the same
    await ask.locator('[data-assumption="origin"]').click();
    const tapped = await actionFrom(page, () => ask.getByTestId("airport-suggestions").locator('[data-airport="ORD"]').click());
    expect(tapped).toEqual({ type: "edit_brief", patch: { origin: { airport: "ORD", city: "Chicago" } }, confirmed: false });
    await expect(ask.locator('[data-assumption="origin"]')).toContainText("From ORD");
  });

  test("demo data badge: shown with simulated agents, absent with real ones", async ({ page, isMobile }) => {
    await openFixture(page);
    const badge = page.getByTestId(isMobile ? "demo-badge-compact" : "demo-badge");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText(/demo data/i);
    if (isMobile) {
      await page.getByTestId("trip-details-open").click();
      await expect(page.getByTestId("details-demo-note")).toContainText("agents are simulated");
    } else {
      await badge.hover();
      await expect(page.getByRole("tooltip").filter({ hasText: "agents are simulated" })).toBeVisible();
    }
    await openFixture(page, "mock=0");
    await expect(page.getByTestId("trip-title")).toBeVisible();
    await expect(page.getByTestId("demo-badge")).toHaveCount(0);
    await expect(page.getByTestId("demo-badge-compact")).toHaveCount(0);
  });

  test("trip details: every part of the brief is editable and saves one partial patch", async ({ page, isMobile }) => {
    await openFixture(page);
    await page.getByTestId("trip-details-open").click();
    const form = page.getByRole("dialog", { name: "Trip details" }).getByTestId("trip-details-form");
    await expect(form.getByTestId("details-origin-airport")).toHaveValue("JFK");
    await expect(form.getByTestId("details-destination")).toHaveValue("Vietnam");
    await expect(form.getByTestId("details-save")).toBeDisabled(); // nothing changed yet

    // travelers and pace only: nothing else is sent
    await form.getByTestId("details-adults").getByRole("button", { name: /More/ }).click();
    await form.getByTestId("segment-pace").locator('[data-value="packed"]').click();
    await expect(form.getByTestId("details-summary")).toContainText("Two of us");
    const first = await actionFrom(page, () => form.getByTestId("details-save").click());
    expect(first).toEqual({ type: "edit_brief", patch: { travelers: { adults: 2, children: 0 }, pace: "packed" }, confirmed: false });
    await expect(page.getByRole("dialog", { name: "Trip details" })).toHaveCount(0);
    await expect(page.getByTestId("toasts")).toContainText("Trip details saved");
    await expect(page.getByTestId("trip-details-open")).toContainText("2 travelers"); // the bar reflects it at once

    // origin airport, dates (range picker), nights, budget level and cap, destination
    await page.getByTestId("trip-details-open").click();
    await form.getByTestId("details-origin-airport").fill("sfo");
    await expect(form.getByTestId("details-origin-city")).toHaveValue("San Francisco");
    await form.getByTestId("details-destination").fill("Japan");
    await form.getByTestId("details-dates").click();
    await form.getByTestId("date-range").locator("button[data-day]:not([disabled])").nth(5).click();
    await form.getByTestId("date-range").getByRole("button", { name: /Use these dates/ }).click();
    await form.getByTestId("details-nights").getByRole("button", { name: /More/ }).click();
    await form.getByTestId("segment-budget").locator('[data-value="high"]').click();
    await form.getByTestId("details-cap").fill("3500");
    const second = await actionFrom(page, () => form.getByTestId("details-save").click());
    expect(second.type).toBe("edit_brief");
    expect(second.confirmed).toBe(false);
    const patch = second.patch as { origin: unknown; destination: unknown; dates: { start: string; end: string; hint: null }; budget: unknown; nights?: number; travelers?: unknown; pace?: unknown };
    expect(patch.origin).toEqual({ airport: "SFO", city: "San Francisco" });
    expect(patch.destination).toEqual({ query: "Japan", country: null, packId: null });
    expect(patch.budget).toEqual({ level: "high", cap: 3500 });
    expect((Date.parse(patch.dates.end) - Date.parse(patch.dates.start)) / 86_400_000).toBe(5); // 4 nights picked, then one more
    expect(patch.nights).toBeUndefined(); // the end date already says it
    expect(patch.travelers).toBeUndefined(); // unchanged since the last save
    expect(patch.pace).toBeUndefined();
    await expect(page.getByRole("dialog", { name: "Trip details" })).toHaveCount(0); // saved, so the form has closed

    if (!isMobile) {
      // the origin chip in the bar is the short way to the airport field
      await expect(page.getByTestId("origin-chip")).toContainText("SFO");
      await page.getByTestId("origin-chip").click();
      await expect(form.getByTestId("details-origin-airport")).toBeFocused();
      const chip = await actionFrom(page, async () => {
        await form.getByTestId("airport-suggestions").locator('[data-airport="OAK"]').click();
        await form.getByTestId("details-save").click();
      });
      expect(chip).toEqual({ type: "edit_brief", patch: { origin: { airport: "OAK", city: "Oakland" } }, confirmed: false });
    }
  });

  test("trip details: a refused edit keeps the form open and says why", async ({ page }) => {
    await page.route("**/api/dev/actions", (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, error: "That change does not fit the trip brief." }) }));
    await openFixture(page);
    await page.getByTestId("trip-details-open").click();
    const form = page.getByRole("dialog", { name: "Trip details" }).getByTestId("trip-details-form");
    await form.getByTestId("details-nights").getByRole("button", { name: /More/ }).click();
    await form.getByTestId("details-save").click();
    await expect(page.getByRole("alert").filter({ hasText: "That change does not fit the trip brief." })).toBeVisible();
    await expect(form).toBeVisible();
    await expect(form.getByTestId("details-nights").getByRole("status")).toHaveText("5");
  });

  test("duel: one tap picks, then the card folds to a summary", async ({ page }) => {
    await openFixture(page);
    const duel = card(page, "c-duel");
    const action = await actionFrom(page, () => duel.locator('[data-duel="a"]').click());
    expect(action).toEqual({ type: "duel_pick", cardId: "c-duel", choice: "a" });
    await expect(duel.locator("[data-collapsed]")).toContainText("Lantern-lit old town");
    // the card answered last can be taken back in one tap
    expect(await actionFrom(page, () => duel.getByRole("button", { name: "Undo" }).click())).toEqual({ type: "undo" });
  });

  test("duel: skip link", async ({ page }) => {
    await openFixture(page);
    const action = await actionFrom(page, () => card(page, "c-duel").getByRole("button", { name: /skip/i }).click());
    expect(action).toEqual({ type: "duel_pick", cardId: "c-duel", choice: "skip" });
  });

  test("duel: swipe on touch picks the side swiped toward", async ({ page, isMobile }) => {
    test.skip(!isMobile, "touch only");
    await openFixture(page, "until=c-duel");
    const box = await card(page, "c-duel").locator("section").boundingBox();
    if (!box) throw new Error("duel not laid out");
    const y = box.y + box.height / 2;
    const action = await actionFrom(page, () => card(page, "c-duel").locator("section").evaluate((el, p) => {
      const touch = (x: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: p.y });
      el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch(p.x0)], changedTouches: [touch(p.x0)] }));
      el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [touch(p.x1)] }));
    }, { y, x0: box.x + box.width * 0.3, x1: box.x + box.width * 0.75 }));
    expect(action).toEqual({ type: "duel_pick", cardId: "c-duel", choice: "b" });
  });

  test("keyboard: A/B on a duel, 1-3 and Enter on options", async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard shortcuts are a desktop affordance");
    await openFixture(page, "until=c-duel");
    expect(await actionFrom(page, () => page.keyboard.press("b"))).toEqual({ type: "duel_pick", cardId: "c-duel", choice: "b" });

    await openFixture(page, "until=c-flights");
    expect(await actionFrom(page, () => page.keyboard.press("2"))).toEqual({ type: "choose", slotId: "flights", optionId: "fl-tpe" });

    await openFixture(page, "until=c-stay");
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toEqual({ type: "choose", slotId: "stay:hoi-an", optionId: "st-riverside" });

    await openFixture(page, "until=c-review");
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toEqual({ type: "lock" });
  });

  test("options: choose, delegate, refine, reject, compare", async ({ page, isMobile }) => {
    await openFixture(page);
    const stay = card(page, "c-stay");
    const chosen = await actionFrom(page, () => stay.locator('[data-choose="st-homestay"]').click());
    expect(chosen).toEqual({ type: "choose", slotId: "stay:hoi-an", optionId: "st-homestay" });
    await expect(stay.locator("[data-collapsed]")).toContainText("Tra Que Garden Homestay");
    if (!isMobile) await expect(page.locator('[data-slot-chip="stay:hoi-an"]')).toHaveAttribute("data-status", "decided");
    // the collapsed card offers a way back
    expect(await actionFrom(page, () => stay.getByRole("button", { name: "Change" }).click())).toEqual({ type: "reopen", slotId: "stay:hoi-an" });

    const flights = card(page, "c-flights");
    expect(await actionFrom(page, () => flights.getByTestId("you-pick").click())).toEqual({ type: "delegate", slotId: "flights" });
    await expect(flights.locator("[data-collapsed]")).toContainText("1 stop via ICN");
    await expect(flights.locator("[data-collapsed]")).toContainText("picked for you");

    const route = card(page, "c-route");
    expect(await actionFrom(page, () => route.getByRole("button", { name: "More beach" }).click())).toEqual({ type: "refine", slotId: "route", text: "More beach" });
    await expect(route.getByRole("status")).toContainText("Looking again");
    await expect(route.getByRole("status")).toBeHidden({ timeout: 6000 });
    await route.getByRole("textbox", { name: /Refine/ }).fill("somewhere cooler");
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toEqual({ type: "refine", slotId: "route", text: "somewhere cooler" });
    await expect(route.getByRole("status")).toBeHidden({ timeout: 6000 });

    await route.locator('[data-reject="route-north"]').click();
    await route.getByRole("textbox", { name: /Reason/ }).fill("too cold");
    const rejected = await actionFrom(page, () => route.getByRole("button", { name: "Remove it" }).click());
    expect(rejected).toEqual({ type: "reject", slotId: "route", optionId: "route-north", reason: "too cold" });
    await expect(route.locator('[data-option="route-north"]')).toContainText("Removed: too cold");

    await route.getByRole("button", { name: "Compare" }).click();
    await expect(route.getByTestId("compare")).toContainText("In and out of DAD");
    await expect(route.getByTestId("compare").getByRole("columnheader")).toHaveCount(3);
  });

  test("options: hovering a card highlights its pin", async ({ page, isMobile }) => {
    test.skip(isMobile, "hover is a pointer affordance");
    await openFixture(page);
    await card(page, "c-stay").locator('[data-option="st-villa"]').hover();
    await expect(page.locator('[data-pin="cand-villa"]')).toHaveAttribute("data-highlighted", "true");
    await expect(page.locator('[data-pin="cand-homestay"]')).not.toHaveAttribute("data-highlighted", "true");
  });

  test("notice, discovery, memory and gate send their choices", async ({ page }) => {
    await openFixture(page);
    expect(await actionFrom(page, () => card(page, "c-notice").locator('[data-choice="extend"]').click())).toEqual({ type: "notice_choice", cardId: "c-notice", choice: "extend" });
    expect(await actionFrom(page, () => card(page, "c-discovery").locator('[data-discovery="add"]').click())).toEqual({ type: "discovery", cardId: "c-discovery", accept: true });
    await expect(card(page, "c-discovery").locator("[data-collapsed]")).toContainText("added to your plan");
    expect(await actionFrom(page, () => card(page, "c-memory").locator('[data-memory="trip_only"]').click())).toEqual({ type: "memory_answer", cardId: "c-memory", choice: "trip_only" });
    await expect(card(page, "c-gate").getByTestId("impact")).toContainText("Stay · Hoi An");
    expect(await actionFrom(page, () => card(page, "c-gate").locator('[data-gate="confirm"]').click())).toEqual({ type: "gate", cardId: "c-gate", accept: true });
  });

  test("day plan: timeline, apply fix, per-day refine, accept", async ({ page }) => {
    await openFixture(page);
    const days = card(page, "c-days");
    await expect(days.locator("[data-day]")).toHaveCount(5);
    await expect(days.getByText("45 min to get here")).toBeVisible();
    const fix = await actionFrom(page, () => days.locator('[data-fix="fd-dragon"]').click());
    expect(fix).toEqual({ type: "refine", slotId: "days", text: "Keep the Han River night cruise on day 4 instead of the Dragon Bridge fire show.", dayIndex: 3 });

    await days.getByRole("textbox", { name: "Refine day 1" }).fill("start later");
    const refine = await actionFrom(page, () => days.getByRole("button", { name: "Rework" }).click());
    expect(refine).toEqual({ type: "refine", slotId: "days", text: "start later", dayIndex: 0 });
    await expect(days.getByRole("status")).toBeHidden({ timeout: 6000 });

    await days.locator('[data-day="2"] > button').click();
    await expect(days.getByText("Cam Thanh basket boats").last()).toBeVisible();
    expect(await actionFrom(page, () => days.locator("[data-accept]").click())).toEqual({ type: "accept", cardId: "c-days" });
    await expect(days.locator("[data-collapsed]")).toContainText("5 days planned");
  });

  test("dining and checklist", async ({ page }) => {
    await openFixture(page);
    const dining = card(page, "c-dining");
    await expect(dining.locator("[data-dining-day]")).toHaveCount(4);
    expect(await actionFrom(page, () => dining.locator("[data-accept]").click())).toEqual({ type: "accept", cardId: "c-dining" });

    const list = card(page, "c-checklist");
    const set = await actionFrom(page, () => list.locator('[data-item="esim"] [data-choice="add"]').click());
    expect(set).toEqual({ type: "checklist_set", cardId: "c-checklist", itemId: "esim", choice: "add" });
    await expect(list.locator('[data-item="esim"] [data-choice="add"]')).toHaveAttribute("aria-pressed", "true");
    expect(await actionFrom(page, () => list.locator('[data-item="evisa"] [data-choice="remind"]').click())).toMatchObject({ type: "checklist_set", itemId: "evisa", choice: "remind" });
    expect(await actionFrom(page, () => list.locator("[data-accept]").click())).toEqual({ type: "accept", cardId: "c-checklist" });
  });

  test("review locks; reveal links to the dossier and copies the share link", async ({ page, context, isMobile }) => {
    await openFixture(page);
    const review = card(page, "c-review");
    await expect(review.getByTestId("budget-table")).toContainText("$1,860");
    expect(await actionFrom(page, () => review.locator("[data-lock]").click())).toEqual({ type: "lock" });
    await expect(review.locator("[data-collapsed]")).toContainText("Locked");

    const reveal = page.getByTestId("reveal");
    await expect(reveal).toContainText("Central Vietnam");
    await expect(reveal).toContainText("Ready · v1");
    await expect(reveal.getByTestId("open-dossier")).toHaveAttribute("href", "/dev/dossier");
    if (!isMobile) {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await reveal.getByTestId("copy-share").click();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toBe(`${new URL(page.url()).origin}/dev/share`);
    }
  });

  test("composer: say, express, undo; board chip focuses a slot", async ({ page, isMobile }) => {
    await openFixture(page);
    await page.getByRole("textbox", { name: "Message the Concierge" }).fill("Make day 3 slower");
    const say = await actionFrom(page, () => page.keyboard.press("Enter"));
    expect(say).toEqual({ type: "say", text: "Make day 3 slower" });
    await expect(page.locator('[data-card-type="user_message"]').last()).toContainText("Make day 3 slower"); // shown at once
    expect(await actionFrom(page, () => page.getByTestId("express").click())).toEqual({ type: "express" });
    expect(await actionFrom(page, () => page.getByTestId("undo").click())).toEqual({ type: "undo" });
    if (isMobile) await page.getByTestId("open-board").click();
    const chip = isMobile ? page.getByRole("dialog").locator('[data-slot-chip="flights"]') : page.locator('[data-slot-chip="flights"]');
    expect(await actionFrom(page, () => chip.click())).toEqual({ type: "focus", slotId: "flights" });
  });

  test("focusing a slot scrolls the lane, never the page", async ({ page, isMobile }) => {
    // the review card is the last one here: centring it used to drag the whole Studio (trip bar included) upwards
    await openFixture(page, "until=c-review");
    await page.getByTestId("lane").evaluate((el) => { el.scrollTop = 0; });
    if (isMobile) await page.getByTestId("open-board").click();
    await (isMobile ? page.getByRole("dialog").locator('[data-slot-chip="review"]') : page.locator('[data-slot-chip="review"]')).click();
    await expect.poll(() => page.getByTestId("lane").evaluate((el) => el.scrollTop)).toBeGreaterThan(200);
    await page.waitForTimeout(600);
    const read = () => page.evaluate(() => ({
      page: window.scrollY, studio: document.querySelector('[data-testid="studio"]')?.scrollTop ?? -1,
      bar: Math.round(document.querySelector('[data-testid="trip-bar"]')?.getBoundingClientRect().top ?? -1),
    }));
    expect(await read()).toEqual({ page: 0, studio: 0, bar: 0 });
    // and nothing else can scroll the Studio frame either (a focus jump, a stray scrollIntoView)
    await page.locator("[data-card-id='c-review']").evaluate((el) => el.scrollIntoView({ block: "center" }));
    expect(await read()).toEqual({ page: 0, studio: 0, bar: 0 });
  });

  test("a failed action rolls back and says so", async ({ page }) => {
    await page.route("**/api/dev/actions", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: "The engine is busy." }) }));
    await openFixture(page);
    const duel = card(page, "c-duel");
    await duel.locator('[data-duel="a"]').click();
    await expect(page.getByRole("alert").filter({ hasText: "The engine is busy." })).toBeVisible();
    await expect(duel).toHaveAttribute("data-card-state", "open");
    await expect(duel.locator('[data-duel="a"]')).toBeEnabled();
  });

  test("early state: working crew is named, never a bare spinner", async ({ page }) => {
    await openFixture(page, "state=early&until=c-hello");
    await expect(page.getByTestId("typing-row")).toContainText(/Director|Route Strategist|Discovery Scout/);
    await expect(page.getByTestId("crew-live")).toContainText("Route Strategist: Ranking three route shapes");
  });

  test("done state: everything is a summary and the plan reads as ready", async ({ page }) => {
    await openFixture(page, "state=done");
    await expect(page.getByTestId("studio")).toHaveAttribute("data-trip-status", "ready");
    await expect(page.locator('[data-card-state="open"][data-card-type="options"]')).toHaveCount(0);
    await expect(card(page, "c-route")).toContainText("Central");
    await expect(page.getByTestId("express")).toBeDisabled();
    await expect(page.getByTestId("undo")).toBeDisabled(); // a locked plan changes through "Change" / an amendment, not undo
    await expect(page.getByTestId("typing-row")).toHaveCount(0);
  });

  test("layout: nothing overflows horizontally", async ({ page, isMobile }) => {
    for (const q of ["", "state=early", "state=done"]) {
      await openFixture(page, q);
      await expectNoHorizontalScroll(page);
    }
    if (isMobile) {
      await openFixture(page);
      const map = page.getByTestId("map");
      const before = (await map.boundingBox())?.height ?? 0;
      await page.getByTestId("map-toggle").click();
      expect((await map.boundingBox())?.height ?? 0).toBeGreaterThan(before * 2);
      await expectNoHorizontalScroll(page);
    }
  });
});
