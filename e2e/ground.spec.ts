import { expect, test, type Page } from "@playwright/test";
import { actionFrom, card, expectNoHorizontalScroll, expectPageFits, openFixture, watchConsole } from "./helpers";

/**
 * What the engine added after flights-only trips, on the fixture pages (no auth, no engine):
 * the optional budget question, getting there by train, coach or car, a day plan that says what you do at each
 * stop, "Dishes to try", "Getting around", the refine answer, and the map strip on a locked trip on a phone.
 *   /dev/studio?trip=boston&stage=ask|budget|plan|refined|done   /dev/studio?trip=goa   /dev/dossier?trip=boston
 */
const boston = (page: Page, stage: string, more = ""): Promise<void> => openFixture(page, `trip=boston&stage=${stage}${more ? `&${more}` : ""}`);

test.describe("budget: an optional question", () => {
  test("says what the amount covers: the whole trip, everyone travelling, optional", async ({ page }) => {
    await boston(page, "ask");
    const q = card(page, "b-ask").locator('fieldset[data-question="budget"]');
    await expect(q.locator("legend")).toHaveText("Roughly what should the whole trip cost, all 4 travelers?");
    await expect(q.getByTestId("budget-scope")).toContainText("The whole trip, everything in");
    await expect(q.getByTestId("budget-scope")).toContainText("All 4 travelers together");
    await expect(q.getByTestId("budget-scope")).toContainText("Optional");
    await expect(q.getByTestId("budget-scope")).toContainText("in USD");
    await expect(q.locator("[data-budget]")).toHaveText(["Under $1,100", "$1,100–1,900", "$1,900–3,200", "Skip"]);
    await expectNoHorizontalScroll(page);
  });

  test("the card goes with only the blocker answered: Continue sends the dates and skips the budget", async ({ page }) => {
    await boston(page, "ask");
    const ask = card(page, "b-ask");
    await expect(ask.getByTestId("ask-continue")).toHaveCount(0);
    const sent: unknown[] = [];
    page.on("request", (r) => { if (r.method() === "POST" && /\/api\/dev\/actions$/.test(new URL(r.url()).pathname)) sent.push(r.postDataJSON()); });
    await ask.getByRole("button", { name: "Mar 13–15" }).click();
    // nothing has gone yet: the budget is still on offer, and the way on is in view
    await expect(ask.getByTestId("ask-continue")).toBeInViewport();
    expect(sent).toEqual([]);
    const action = await actionFrom(page, () => ask.getByTestId("ask-continue").click());
    expect(action).toEqual({ type: "answer", cardId: "b-ask", answers: { dates: "2027-03-13..2027-03-15", budget: "skip" } });
    await expect(ask).toHaveAttribute("data-card-state", "answered");
    await expect(ask.locator("[data-collapsed]")).toContainText("Mar 13–15");
    await expect(ask.locator("[data-collapsed]")).toContainText("No limit / not sure");
  });

  test("a range and a date go out together, in either order", async ({ page }) => {
    await boston(page, "ask");
    const ask = card(page, "b-ask");
    await ask.locator('[data-budget="range:1100-1900"]').click();
    await expect(ask.locator('[data-budget="range:1100-1900"]')).toHaveAttribute("aria-pressed", "true");
    const action = await actionFrom(page, () => ask.getByRole("button", { name: "Mar 20–22" }).click());
    expect(action).toEqual({ type: "answer", cardId: "b-ask", answers: { budget: "range:1100-1900", dates: "2027-03-20..2027-03-22" } });
    await expect(ask.locator("[data-collapsed]")).toContainText("$1,100–1,900");
  });

  test("a typed amount is sent as typed, with a Send button; Skip is always in reach", async ({ page }) => {
    await boston(page, "ask");
    const ask = card(page, "b-ask");
    const amount = ask.getByTestId("budget-amount");
    const send = ask.getByTestId("budget-form").locator("[data-send]");
    await expect(send).toBeDisabled();
    await amount.fill("cheap");
    await expect(send).toBeDisabled(); // no number in it: nothing to send
    await amount.fill("€1,800");
    await expect(send).toBeEnabled();
    await send.click();
    await expect(ask.getByTestId("budget-typed")).toHaveText("€1,800"); // held until the dates are in
    const action = await actionFrom(page, () => ask.getByRole("button", { name: "Mar 6–8" }).click());
    expect(action).toEqual({ type: "answer", cardId: "b-ask", answers: { budget: "€1,800", dates: "2027-03-06..2027-03-08" } });

    // skipped first, then the date: the same single action
    await boston(page, "ask");
    await card(page, "b-ask").getByTestId("budget-skip").click();
    await expect(card(page, "b-ask").getByTestId("budget-skip")).toHaveAttribute("aria-pressed", "true");
    const skipped = await actionFrom(page, () => card(page, "b-ask").getByRole("button", { name: "Mar 13–15" }).click());
    expect(skipped).toEqual({ type: "answer", cardId: "b-ask", answers: { budget: "skip", dates: "2027-03-13..2027-03-15" } });
  });

  test("on a card of its own: one tap answers, Enter sends an amount, Skip sends skip", async ({ page }) => {
    await boston(page, "budget");
    const ask = card(page, "b-ask-budget");
    await expect(card(page, "b-budget-msg")).toContainText("One optional question");
    await expect(ask.getByTestId("ask-continue")).toHaveCount(0); // nothing else to wait for
    const chip = await actionFrom(page, () => ask.locator('[data-budget="under:1100"]').click());
    expect(chip).toEqual({ type: "answer", cardId: "b-ask-budget", answers: { budget: "under:1100" } });
    await expect(ask.locator("[data-collapsed]")).toContainText("Budget for the whole trip");
    await expect(ask.locator("[data-collapsed]")).toContainText("Under $1,100");

    await boston(page, "budget");
    await card(page, "b-ask-budget").getByTestId("budget-amount").fill("2.5k");
    const typed = await actionFrom(page, () => page.keyboard.press("Enter"));
    expect(typed).toEqual({ type: "answer", cardId: "b-ask-budget", answers: { budget: "2.5k" } });

    await boston(page, "budget");
    const skip = await actionFrom(page, () => card(page, "b-ask-budget").getByTestId("budget-skip").click());
    expect(skip).toEqual({ type: "answer", cardId: "b-ask-budget", answers: { budget: "skip" } });
  });

  test("the budget chip among the assumptions reopens the same choices", async ({ page }) => {
    await boston(page, "budget");
    const ask = card(page, "b-ask-budget");
    await expect(ask.locator('[data-assumption="budget"]')).toContainText("Mid budget (assumed)");
    await ask.locator('[data-assumption="budget"]').click();
    const editor = ask.getByTestId("assumption-editor");
    await expect(editor.locator("[data-budget]")).toHaveText(["Under $1,100", "$1,100–1,900", "$1,900–3,200", "Skip"]);
    await expect(editor.getByTestId("budget-amount")).toBeVisible();
    // the question is still open on this card, so the pick is its answer
    const action = await actionFrom(page, () => editor.locator('[data-budget="range:1900-3200"]').click());
    expect(action).toEqual({ type: "answer", cardId: "b-ask-budget", answers: { budget: "range:1900-3200" } });
  });

  test("with no budget question on the table, the chip changes the brief: an amount, and its new chip", async ({ page }) => {
    await openFixture(page); // the Vietnam fixture: "Mid budget" assumed, the engine never asked
    const ask = card(page, "c-ask");
    await ask.locator('[data-assumption="budget"]').click();
    const editor = ask.getByTestId("assumption-editor");
    await expect(editor.getByTestId("budget-scope")).toContainText("Just you");
    await editor.getByTestId("budget-amount").fill("$2,400");
    const action = await actionFrom(page, () => editor.getByTestId("budget-form").locator("[data-send]").click());
    expect(action.type).toBe("edit_brief");
    const patch = action.patch as { budget: unknown; assumptions: { field: string; label: string; source: string }[] };
    expect(patch.budget).toEqual({ cap: 2400 });
    expect(patch.assumptions.filter((a) => a.field === "budget")).toEqual([{ field: "budget", label: "Under $2,400", confidence: 1, source: "stated" }]);
    await expect(ask.locator('[data-assumption="budget"]')).toContainText("Under $2,400");
    // the level words are still there as a second way to say it
    await ask.locator('[data-assumption="budget"]').click();
    const level = await actionFrom(page, () => ask.getByTestId("assumption-editor").getByRole("button", { name: "Lean budget" }).click());
    expect(level).toEqual({ type: "edit_brief", patch: { budget: { level: "low" } }, confirmed: false });
  });

  test("trip details: the ranges set the cap, at any time", async ({ page }) => {
    await boston(page, "plan");
    await page.getByTestId("trip-details-open").click();
    const form = page.getByTestId("trip-details-form");
    await expect(form.getByTestId("details-budget-ranges").locator("[data-budget]")).toHaveText(["Under $1,100", "$1,100–1,900", "$1,900–3,200", "No limit"]);
    await expect(form.locator('[data-budget="range:1100-1900"]')).toHaveAttribute("aria-pressed", "true"); // the cap in force
    await expect(form.getByTestId("details-budget-note")).toContainText("all 4 of you");
    await form.locator('[data-budget="range:1900-3200"]').click();
    await expect(form.getByTestId("details-cap")).toHaveValue("3200");
    await expect(form.getByTestId("details-summary")).toHaveText("Cap $3,200");
    const save = await actionFrom(page, () => form.getByTestId("details-save").click());
    expect(save).toEqual({ type: "edit_brief", patch: { budget: { cap: 3200 } }, confirmed: false });
    await expect(form).toBeHidden(); // saved: the form closes by itself
    // and "No limit" clears it
    await page.getByTestId("trip-details-open").click();
    await page.getByTestId("trip-details-form").locator('[data-budget="skip"]').click();
    await expect(page.getByTestId("trip-details-form").getByTestId("details-cap")).toHaveValue("");
    await expect(page.getByTestId("trip-details-form").getByText("Leaving from")).toBeVisible(); // not "Flying from": this trip is by train
  });
});

test.describe("getting there: train, coach, car", () => {
  test("New York ⇄ Boston: each way of travelling has its own tile", async ({ page, isMobile }) => {
    const errors = watchConsole(page);
    await boston(page, "plan");
    const getting = card(page, "b-getting");
    await expect(getting).toContainText("Getting there · New York ⇄ Boston");
    await expect(getting.locator("[data-option]")).toHaveCount(3);
    expect(await getting.locator("[data-option]").evaluateAll((els) => els.map((e) => e.getAttribute("data-mode")))).toEqual(["train", "drive", "coach"]);

    const train = getting.locator('[data-option="go-train"]');
    await expect(train.getByTestId("operator")).toHaveText("Amtrak Northeast Regional");
    await expect(train.locator('[data-leg="out"]')).toContainText("08:00");
    await expect(train.locator('[data-leg="out"]')).toContainText("12:10");
    await expect(train.locator('[data-leg="out"]')).toContainText("4h 12m");
    await expect(train.locator('[data-leg="out"]').getByTestId("stations")).toContainText("New York Penn Station");
    await expect(train.locator('[data-leg="out"]').getByTestId("stations")).toContainText("Boston South Station");
    await expect(train.getByTestId("frequency")).toContainText("About hourly from 06:00 to 19:00");
    await expect(train.getByTestId("door-to-door")).toContainText("5h 30m door to door");
    await expect(train.getByTestId("party-note")).toContainText("4 seats come to $496");
    await expect(train.getByTestId("price")).toContainText("$496");
    await expect(train.getByTestId("price")).toContainText("total for 4");
    await expect(train.getByTestId("overnight")).toHaveCount(0);

    // the car: how long and how far, one price for everyone, no timetable and nobody running it
    const drive = getting.locator('[data-option="go-drive"]');
    await expect(drive.getByTestId("drive-body")).toBeVisible();
    await expect(drive.getByTestId("drive-time")).toHaveText("4h 15m");
    await expect(drive.getByTestId("drive-body")).toContainText(/about \d{3} km by road/);
    await expect(drive.getByTestId("price")).toContainText("$150");
    await expect(drive.getByTestId("price")).toContainText("one car for 4");
    await expect(drive.getByTestId("party-note")).toContainText("One car for all 4");
    await expect(drive.getByTestId("door-to-door")).toContainText("4h 30m door to door");
    await expect(drive.getByTestId("operator")).toHaveCount(0);
    await expect(drive.getByTestId("frequency")).toHaveCount(0);
    await expect(drive.locator("[data-leg]")).toHaveCount(0);

    const coach = getting.locator('[data-option="go-coach"]');
    await expect(coach.getByTestId("operator")).toHaveText("FlixBus");
    await expect(coach.locator('[data-leg="back"]').getByTestId("stations")).toContainText("South Station Bus Terminal");

    // nothing about stops on a trip with no flight in it
    const words = await getting.innerText();
    expect(words, "a ground journey must not count stops").not.toMatch(/\bnonstop\b|\b\d+ stops?\b|\bvia [A-Z]{3}\b/i);
    // the refine chips are the card's own
    for (const chip of ["Cheaper", "Faster door to door", "Earlier arrival"]) await expect(getting.getByRole("button", { name: chip, exact: true })).toBeVisible();
    const refine = await actionFrom(page, () => getting.getByRole("button", { name: "Faster door to door" }).click());
    expect(refine).toEqual({ type: "refine", slotId: "flights", text: "Faster door to door" });

    if (!isMobile) {
      // the map draws the way in along the ground, to the station; the board and the bar follow
      await expect(page.getByTestId("map")).toHaveAttribute("data-journey", "train");
      await expect(page.locator('[data-path][data-ground="train"]')).toBeAttached();
      await expect(page.locator('[data-role="airport"][data-ground="train"]')).toHaveAttribute("title", "Boston South Station");
      await expect(page.locator('[data-slot-chip="flights"]')).toContainText("Getting there");
      await expect(page.getByTestId("origin-chip")).toContainText("New York");
      await expect(page.getByTestId("origin-chip")).toHaveAttribute("aria-label", /^Leaving from New York/);
    }
    await expectNoHorizontalScroll(page);
    expect(errors()).toEqual([]);
  });

  test("the compare view reads a train against a car line by line", async ({ page }) => {
    await boston(page, "plan");
    const getting = card(page, "b-getting");
    await getting.getByRole("button", { name: "Compare" }).click();
    const table = getting.getByTestId("compare");
    const labels = await table.locator("tbody th[scope=row]").allInnerTexts();
    expect(labels.map((l) => l.toLowerCase())).toEqual(["price", "how", "outbound", "return", "door to door", "from and to", "run by", "runs", "your party", "bags", "sources", "fit for you", "value"]);
    const row = (label: string) => table.locator("tbody tr").filter({ has: page.locator("th", { hasText: new RegExp(`^${label}$`, "i") }) }).locator("td");
    await expect(row("How")).toHaveText(["Train", "Drive", "Coach"]);
    await expect(row("Door to door")).toHaveText(["5h 30m each way", "4h 30m each way", "5h 30m each way"]);
    await expect(row("Outbound").nth(1)).toHaveText("4h 15m at the wheel");
    await expect(row("Run by")).toHaveText(["Amtrak Northeast Regional", "You drive", "FlixBus"]);
    await expect(row("Price").nth(1)).toContainText("one car for 4");
    await expect(row("From and to").first()).toContainText("New York Penn Station (Moynihan Train Hall) → Boston South Station");
    const chosen = await actionFrom(page, () => table.getByRole("button", { name: "Choose" }).nth(1).click());
    expect(chosen).toEqual({ type: "choose", slotId: "flights", optionId: "go-drive" });
    // once the car is chosen, the map has no terminal to mark
    await expect(card(page, "b-getting").locator("[data-collapsed]")).toContainText("Drive");
  });

  test("Mumbai ⇄ Goa: an overnight train, a sleeper coach and a flight on one card", async ({ page }) => {
    await openFixture(page, "trip=goa");
    const getting = card(page, "g-getting");
    expect(await getting.locator("[data-option]").evaluateAll((els) => els.map((e) => e.getAttribute("data-mode")))).toEqual(["train", "coach", "flight"]);
    await expect(getting.getByTestId("overnight")).toHaveCount(2);
    const train = getting.locator('[data-option="goa-train"]');
    await expect(train.getByTestId("overnight")).toHaveText("Overnight");
    await expect(train.locator('[data-leg="out"]')).toContainText("+1");
    await expect(train.locator('[data-leg="out"]').getByTestId("stations")).toContainText("Mumbai CSMT");
    await expect(train.getByTestId("leaves-before")).toHaveText("Leaves the day before");
    await expect(train.getByTestId("door-to-door")).toContainText("13h door to door");
    // the flight keeps its airports and its stops; the ground tiles say nothing about stops
    const flight = getting.locator('[data-option="goa-flight"]');
    await expect(flight).toContainText("BOM");
    await expect(flight).toContainText("nonstop");
    await expect(flight.getByTestId("door-to-door")).toContainText("5h 30m door to door");
    expect((await train.innerText()).toLowerCase()).not.toContain("nonstop");
    // prices in the traveler's own currency, the trip's beside them
    await expect(train.getByTestId("price")).toContainText("₹");
    await expect(train.getByTestId("price")).toContainText("≈ $64");

    await getting.getByRole("button", { name: "Compare" }).click();
    const table = getting.getByTestId("compare");
    const row = (label: string) => table.locator("tbody tr").filter({ has: page.locator("th", { hasText: new RegExp(`^${label}$`, "i") }) }).locator("td");
    await expect(row("How")).toHaveText(["Train", "Coach", "Flight"]);
    await expect(row("Stops")).toHaveText(["—", "—", "Nonstop"]);
    await expect(row("Outbound").first()).toContainText("overnight");
    await expect(row("Door to door")).toHaveText(["13h each way", "13h 30m each way", "5h 30m each way"]);
    await expectNoHorizontalScroll(page);
  });

  test("a locked trip by train: the pass, the board and the booking list follow the mode", async ({ page }) => {
    await boston(page, "done");
    const journey = page.getByTestId("reveal-journey");
    await expect(journey).toHaveAttribute("data-mode", "train");
    await expect(journey).toContainText("New York");
    await expect(journey).toContainText("Boston");
    await expect(page.getByTestId("reveal")).toContainText("Train ticket");
    await expect(page.getByTestId("reveal")).not.toContainText("Boarding pass");
    await expect(card(page, "b-getting").locator("[data-collapsed]")).toContainText("Train · Northeast Regional");
    await page.getByTestId("attach-confirmation").click();
    const sheet = page.getByRole("dialog", { name: "Your bookings" });
    await expect(sheet.locator('[data-testid="bookable"][data-slot="flights"]')).toContainText("Train tickets");
    await expect(page.getByTestId("open-dossier")).toHaveAttribute("href", "/dev/dossier?trip=boston");
  });
});

test.describe("day plan: what you do at each stop", () => {
  test("a stop says what you do there, the places inside it, what it costs and how you get to it", async ({ page }) => {
    await boston(page, "plan");
    const days = card(page, "b-days");
    const day1 = days.locator('[data-day="0"]');
    await expect(day1.getByTestId("day-timeline")).toBeVisible();
    // arriving by train: a station, a train on the marker, and no airport transfer
    const arrival = day1.locator('[data-item="b1-1"]');
    await expect(arrival).toContainText("Arrive at Boston South Station");
    expect((await day1.innerText()).toLowerCase()).not.toContain("airport");

    const walk = day1.locator('[data-item="b1-4"]');
    await expect(walk).toContainText("Freedom Trail: Boston Common to the North End");
    await expect(walk.getByTestId("what")).toContainText("Follow the red-brick line");
    await expect(walk.getByTestId("travel")).toHaveText("12 min walk");
    await expect(walk.getByTestId("travel")).toHaveAttribute("data-travel-mode", "walk");
    await expect(walk).toContainText("3 h 30"); // a long stop says how long
    // the places inside the walk: the first four, the rest one tap away
    const points = walk.getByTestId("waypoints");
    await expect(points.locator("ul").first().locator("li")).toHaveCount(4);
    await expect(points).toContainText("Granary Burying Ground");
    await expect(points).toContainText("Paul Revere and Sam Adams");
    await expect(points.getByText("Old North Church")).toBeHidden();
    await points.locator("summary").click();
    await expect(points.getByText("Old North Church")).toBeVisible();

    // a meal: its cost, and what to order
    const lunch = day1.locator('[data-item="b1-3"]');
    await expect(lunch).toContainText("$62");
    await expect(lunch.getByTestId("what")).toContainText("Shakshuka");
    // the ride back is by transit, and says so
    await expect(day1.locator('[data-item="b1-7"]').getByTestId("travel")).toHaveAttribute("data-travel-mode", "transit");

    // day 2: a ticket with no confirmed price says so beside the stop, not as a loose sentence
    await days.locator('[data-day="1"] > button').click();
    const fenway = days.locator('[data-item="b2-3"]');
    await expect(fenway.getByTestId("unpriced")).toHaveText("Price not confirmed");
    await expect(fenway).toContainText("Book ahead.");
    await expect(fenway).not.toContainText("Ticket not included");
    await expect(days.locator('[data-item="b2-1"]').getByTestId("travel")).toHaveText("18 min by transit");
    await expectNoHorizontalScroll(page);
  });

  test("the refine box offers the kinds of change the engine can do", async ({ page }) => {
    await boston(page, "plan");
    const day = card(page, "b-days").locator('[data-day="0"]');
    await expect(day.locator("[data-refine-kind]")).toHaveText(["Remove a stop", "Start later", "Less walking", "More food", "More time at…"]);
    // a whole request goes out on the tap
    const later = await actionFrom(page, () => day.locator('[data-refine-kind="Start later"]').click());
    expect(later).toEqual({ type: "refine", slotId: "days", text: "Start later", dayIndex: 0 });
    // one that needs a name starts the sentence and waits for the rest
    await boston(page, "plan");
    const again = card(page, "b-days").locator('[data-day="0"]');
    await again.locator('[data-refine-kind="More time at…"]').click();
    const box = again.getByRole("textbox", { name: "Refine day 1" });
    await expect(box).toHaveValue("More time at ");
    await expect(box).toBeFocused();
    await box.pressSequentially("the Old State House");
    const more = await actionFrom(page, () => again.getByTestId("day-refine-form").locator("[data-send]").click());
    expect(more).toEqual({ type: "refine", slotId: "days", text: "More time at the Old State House", dayIndex: 0 });
  });

  test("what a refine could not do is said right above the reworked plan, set apart", async ({ page }) => {
    await boston(page, "refined");
    const miss = page.getByTestId("refine-miss-message");
    await expect(miss).toBeVisible();
    await expect(miss).toContainText("I could not do all of that.");
    await expect(miss).toContainText("The Boston Tea Party Ships are closed on the Sunday you are there");
    // it sits between the request and the plan, with nothing in between
    const order = await page.locator('[data-testid="lane"] [data-card-id]').evaluateAll((els) => els.map((e) => e.getAttribute("data-card-id")));
    expect(order.slice(order.indexOf("b-user-refine"), order.indexOf("b-days") + 1)).toEqual(["b-user-refine", "b-miss", "b-days"]);
    await expect(card(page, "b-days").getByTestId("refine-missed")).toHaveCount(0); // said once, not twice
  });
});

test.describe("dining and the checklist", () => {
  test("dishes to try: what the place is known for, and where on this trip each is eaten", async ({ page }) => {
    await boston(page, "plan");
    const dining = card(page, "b-dining");
    const dishes = dining.getByTestId("dishes-to-try");
    await expect(dishes.locator("[data-dish]")).toHaveCount(4);
    const roll = dishes.locator('[data-dish="Lobster roll"]');
    await expect(roll).toHaveAttribute("data-covered", "true");
    await expect(roll).toContainText("dinner at Neptune Oyster");
    const chowder = dishes.locator('[data-dish="New England clam chowder"]');
    await expect(chowder).toHaveAttribute("data-covered", "false");
    await expect(chowder).toContainText("Not on a table yet");
    // a table matched in code has no dish: its facts are set out, not run together
    const facts = dining.locator('[data-dining-day="1"]').getByTestId("pick-facts").first();
    await expect(facts).toContainText("Greek");
    await expect(facts).toContainText("Rated 4.5 by 1,200");
    await expect(facts).toContainText("≈ $15 each");
    await expect(dining.locator('[data-dining-day="0"]').getByTestId("pick-facts")).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test("getting around is advice, set apart from the to-dos, with nothing to tick", async ({ page }) => {
    await boston(page, "plan");
    const list = card(page, "b-checklist");
    const around = list.getByTestId("getting-around");
    await expect(around).toContainText("Getting around");
    await expect(around.locator("[data-item]")).toHaveCount(1);
    await expect(around.locator('[data-item="getting-around-boston"]')).toContainText("With 4 of you, children included");
    await expect(around.getByRole("button")).toHaveCount(0);
    // the to-dos stay a list of their own
    await expect(list.locator("ul.divide-y > [data-item]")).toHaveCount(2);
    await expect(list.locator('[data-item="tickets"] [data-choice]')).toHaveCount(2);
  });
});

test.describe("the dossier and the share page of a trip by train", () => {
  test("itinerary, getting there, dining, checklist and booking all follow", async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto("/dev/dossier?map=static&trip=boston");
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    const day1 = page.locator('[data-testid="dossier"] li[data-day="0"]');
    await expect(day1.locator('[data-item="b1-4"]').getByTestId("what")).toContainText("Follow the red-brick line");
    await expect(day1.locator('[data-item="b1-4"]').getByTestId("waypoints")).toContainText("Massachusetts State House");
    await expect(day1.locator('[data-item="b1-5"]').getByTestId("travel")).toHaveText("4 min walk");
    await expectPageFits(page);

    await expect(page.getByRole("tab", { name: "Stays & flights" })).toHaveCount(0);
    await page.getByRole("tab", { name: "Stays & getting there", exact: true }).click();
    const way = page.getByTestId("journey-summary");
    await expect(way).toHaveAttribute("data-mode", "train");
    await expect(way).toContainText("New York Penn Station (Moynihan Train Hall)");
    await expect(way).toContainText("Amtrak Northeast Regional");
    await expect(way).toContainText("total for 4");
    await expect(way.getByTestId("door-to-door")).toContainText("5h 30m door to door");
    expect((await way.innerText()).toLowerCase()).not.toContain("nonstop");

    await page.getByRole("tab", { name: "Dining", exact: true }).click();
    await expect(page.getByTestId("dishes-to-try").locator("[data-dish]")).toHaveCount(4);
    await page.getByRole("tab", { name: "Checklist", exact: true }).click();
    await expect(page.getByTestId("getting-around")).toContainText("Boston");
    await page.getByRole("tab", { name: "Booking", exact: true }).click();
    await expect(page.locator('[data-testid="bookable"][data-slot="flights"]')).toContainText("Train tickets");
    await expect(page.getByTestId("booking-links")).toContainText("Amtrak Northeast Regional: New York Penn Station");
    await expectPageFits(page);
    expect(errors()).toEqual([]);
  });

  test("the share page tells the same days, and how they get there", async ({ page }) => {
    await page.goto("/dev/share?map=static&trip=boston");
    const board = page.getByTestId("storyboard");
    await expect(board.locator('li[data-day="0"] [data-item="b1-4"]').getByTestId("what")).toContainText("Follow the red-brick line");
    await expect(board.locator('li[data-day="1"] [data-item="b2-1"]').getByTestId("waypoints")).toContainText("Egyptian galleries");
    await expect(board.getByTestId("journey-summary")).toHaveAttribute("data-mode", "train");
    await expect(board.getByRole("region", { name: "Getting there and stays" })).toBeVisible();
    await expectPageFits(page);
  });
});

test.describe("phone, after the lock", () => {
  test.beforeEach(({ isMobile }) => { test.skip(!isMobile, "phone layout"); });

  test("the map comes back as a strip under the trip bar, and folds away", async ({ page }) => {
    await boston(page, "done");
    const strip = page.getByTestId("map-strip");
    await expect(strip).toBeVisible();
    await expect(strip.getByTestId("map")).toBeVisible();
    await expect(strip.getByTestId("map")).toHaveAttribute("data-journey", "train");
    // it sits between the bar and the conversation, and the conversation keeps most of the screen
    const boxes = await page.evaluate(() => ["trip-bar", "map-strip", "lane", "composer"].map((id) => { const r = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) }; }));
    expect(Math.abs(boxes[1]!.top - boxes[0]!.bottom)).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes[2]!.top - boxes[1]!.bottom)).toBeLessThanOrEqual(1);
    expect(boxes[1]!.h).toBeLessThanOrEqual(210);
    expect(boxes[2]!.h).toBeGreaterThan(330);
    await page.getByTestId("map-toggle").click();
    await expect(strip.getByTestId("map")).toHaveCount(0);
    await expect(page.getByTestId("map-toggle")).toHaveAttribute("aria-expanded", "false");
    // the choice is remembered on this device
    await page.reload();
    await expect(page.locator('[data-testid="studio"][data-hydrated="true"]')).toBeVisible();
    await expect(page.getByTestId("map-toggle")).toHaveAttribute("aria-expanded", "false");
    await page.getByTestId("map-toggle").click();
    await expect(page.getByTestId("map-strip").getByTestId("map")).toBeVisible();
    // the dossier link is still there too
    await expect(page.getByTestId("open-map")).toHaveAttribute("href", "/dev/dossier?trip=boston&tab=itinerary");
    await expectNoHorizontalScroll(page);
  });

  test("before the lock there is still no map on a phone", async ({ page }) => {
    await boston(page, "plan");
    await expect(page.getByTestId("map-strip")).toHaveCount(0);
    await expect(page.getByTestId("map")).toHaveCount(0);
  });
});
