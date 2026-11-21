import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { actionFrom, postFrom, watchConsole } from "./helpers";

/**
 * The whole Vietnam journey through the real stack in mock mode: sign in, one sentence, tap through every
 * decision, lock, reveal, dossier, share page; then life after the lock: booking confirmations, the Trip Monitor,
 * "I'm back" and the debrief.
 *
 * Run it with `pnpm e2e:mock`: that starts a second web server and a mock worker on their own queue, so a real
 * worker on the usual queue is never involved, and cleans up afterwards. Set E2E_SKIP_JOURNEY=1 to leave it out.
 */
const EMAIL = process.env.E2E_EMAIL ?? "test@trip.local";
const PASSWORD = process.env.E2E_PASSWORD ?? "trip-test-1234";
const PROMPT = "Plan a trip for me to Vietnam, 4 nights and 5 days";
/** A short hop where nobody flies: the mock scouts offer a train, a coach and the car, and the train leads. */
const GROUND_PROMPT = "New York to Boston for a weekend by train";
/** How a run answers the optional budget question: a range, a typed amount, an explicit skip, or the card's own "Continue without a budget". */
type BudgetAnswer = "range" | "typed" | "skip" | "continue";
const BUDGET_MS = 5 * 60_000; // the product bar: locked in five minutes

const INTERACTIVE = '[data-card-state="open"]:not([data-card-type="message"]):not([data-card-type="user_message"]):not([data-card-type="reveal"])';

interface Step { at: number; card: string; did: string }

/* ------------------------------------------------------------------ after the plan: confirmations built from what the page shows */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Feb 21" on a trip that starts 2027-02-22 is "Feb 21, 2027": the year that puts the day nearest the trip. */
function withYear(monthDay: string, tripStart: string): string {
  const [mon, day] = monthDay.trim().split(/\s+/);
  const month = MONTHS.indexOf(mon ?? "");
  const startYear = Number(tripStart.slice(0, 4));
  const startMonth = Number(tripStart.slice(5, 7)) - 1;
  if (month < 0 || !Number.isFinite(startYear)) throw new Error(`cannot read the date "${monthDay}"`);
  const year = month - startMonth > 6 ? startYear - 1 : startMonth - month > 6 ? startYear + 1 : startYear;
  return `${mon} ${day}, ${year}`;
}

/** A flight confirmation for the row "JFK ⇄ DAD · Feb 21 – Feb 26": the same airports and the same dates. */
function flightConfirmation(detail: string, tripStart: string): string {
  const m = /^([A-Z]{3}) ⇄ ([A-Z]{3}) · ([A-Z][a-z]{2} \d{1,2})(?: – ([A-Z][a-z]{2} \d{1,2}))?/.exec(detail.trim());
  if (!m) throw new Error(`cannot read the flights row: "${detail}"`);
  return [
    "Korean Air e-ticket itinerary receipt", "Booking reference: ZX8K2P", "Passenger: Alex Morgan", `${m[1]} → ${m[2]}`,
    `Departure: ${withYear(m[3] as string, tripStart)} 09:15   KE 82`, ...(m[4] ? [`Return: ${withYear(m[4], tripStart)}`] : []),
    "Total paid: USD 1,120.00", "Changes permitted for a fee; non-refundable after departure.",
  ].join("\n");
}

/** A hotel confirmation for the row "Riverside boutique · Feb 22–25" (or "… · Feb 27 – Mar 3"): the same name, check-in and check-out. */
function stayConfirmation(detail: string, tripStart: string): string {
  const at = detail.lastIndexOf(" · ");
  const name = at > 0 ? detail.slice(0, at).trim() : "";
  const range = at > 0 ? detail.slice(at + 3).trim() : "";
  const same = /^([A-Z][a-z]{2}) (\d{1,2})–(\d{1,2})$/.exec(range);
  const across = /^([A-Z][a-z]{2} \d{1,2}) – ([A-Z][a-z]{2} \d{1,2})$/.exec(range);
  const checkIn = same ? `${same[1]} ${same[2]}` : across?.[1];
  const checkOut = same ? `${same[1]} ${same[3]}` : across?.[2];
  if (!name || !checkIn || !checkOut) throw new Error(`cannot read the stay row: "${detail}"`);
  return [
    "Your reservation is confirmed", `Hotel: ${name}`, "Confirmation number: HX-20417", "Guest: Alex Morgan",
    `Check-in: ${withYear(checkIn, tripStart)}`, `Check-out: ${withYear(checkOut, tripStart)}`, "Total price: $234.00", "Free cancellation until 3 days before arrival.",
  ].join("\n");
}

/** What each "did not work" chip would have the Concierge remember, and the question it asks. Only ones that replace nothing. */
const DEBRIEF_MEMORY = {
  crowds: { key: "avoid.crowds", label: /avoid the crowds/ },
  far: { key: "stay.walkable", label: /staying walkable to the center/ },
} as const;
const PACE_MEMORY = { key: "pace.relaxed", label: /prefer a slower pace/ } as const;

interface Memory { id: string; key: string }
const listMemories = (page: Page): Promise<Memory[]> => page.evaluate(async () => ((await (await fetch("/api/memories", { cache: "no-store" })).json()) as { memories: Memory[] }).memories);

/**
 * Life after the lock, from the dossier: attach confirmations until the trip reads as booked, ask the monitor for
 * a check, come back, answer the debrief and keep one thing for next time. The journey is played by a shared
 * account, so the memory it keeps is taken out again at the end, whatever happened in between.
 */
async function afterThePlan({ page, browser, baseURL, tripId, issue, shots }: { page: Page; browser: Browser; baseURL: string; tripId: string; issue: keyof typeof DEBRIEF_MEMORY; shots: string }): Promise<void> {
  const trip = await page.evaluate(async (url) => (await fetch(url)).json() as Promise<{ trip: { shareToken: string | null; brief: { dates: { start: string | null } } } }>, `/api/trips/${tripId}/view`);
  const tripStart = trip.trip.brief.dates.start as string;
  expect(tripStart, "a locked trip has dates").toMatch(/^\d{4}-\d{2}-\d{2}$/);

  // --- bookings
  await page.getByRole("tab", { name: "Booking", exact: true }).click();
  const panel = page.getByTestId("booking-panel");
  const flights = panel.locator('[data-testid="bookable"][data-slot="flights"]');
  const stays = panel.locator('[data-testid="bookable"][data-kind="stay"]');
  await expect(flights).toHaveAttribute("data-booked", "false");
  const stayCount = await stays.count();
  expect(stayCount, "the plan has a stay to book").toBeGreaterThan(0);
  const total = 1 + stayCount;
  await expect(panel.getByTestId("booking-progress")).toHaveText(`0 of ${total} booked`);
  await expect(page.getByTestId("dossier-status")).toHaveText("Ready · v1");

  // a flight confirmation pasted with no hint: the assistant finds where it belongs, and it matches
  await panel.getByTestId("booking-any").click();
  await expect(panel.getByTestId("booking-demo-note")).toBeVisible(); // demo agents do not read files, and the form says so
  await panel.getByTestId("booking-paste").fill(flightConfirmation(await flights.getByTestId("bookable-detail").innerText(), tripStart));
  const flightAction = await actionFrom(page, () => panel.getByTestId("booking-submit").click());
  expect(flightAction.type).toBe("booking_submit");
  expect(flightAction.slotId, "the general entry carries no hint").toBeUndefined();
  await expect(flights, "the flight confirmation was not attached").toHaveAttribute("data-booked", "true", { timeout: 30_000 });
  await expect(flights).toContainText("ZX8K2P");
  await expect(flights).toContainText("Alex Morgan");
  await expect(panel.getByTestId("booking-review"), "a matching confirmation needs no review").toHaveCount(0);
  await expect(panel.getByTestId("booking-pending")).toHaveCount(0, { timeout: 15_000 });
  await expect(panel.getByTestId("booking-progress")).toHaveText(`1 of ${total} booked`);

  // the first stay, as an uploaded file dropped on its own row: stored first, then read; the property and both dates match the plan
  const firstStay = stays.first();
  const firstSlot = await firstStay.getAttribute("data-slot");
  await firstStay.getByTestId("booking-attach").click();
  await panel.getByTestId("booking-file").setInputFiles({ name: "hotel-confirmation.txt", mimeType: "text/plain", buffer: Buffer.from(stayConfirmation(await firstStay.getByTestId("bookable-detail").innerText(), tripStart)) });
  const upload = postFrom(page, new RegExp(`^/api/trips/${tripId}/bookings$`), async () => undefined);
  const stayAction = await actionFrom(page, () => panel.getByTestId("booking-submit").click());
  const stored = (await (await (await upload).response())?.json()) as { ok?: boolean; fileId?: string; name?: string };
  expect(stored).toMatchObject({ ok: true, name: "hotel-confirmation.txt" });
  expect(stayAction).toEqual({ type: "booking_submit", fileId: stored.fileId, fileName: "hotel-confirmation.txt", slotId: firstSlot });
  await expect(firstStay, "the stay confirmation was not attached").toHaveAttribute("data-booked", "true", { timeout: 30_000 });
  await expect(firstStay).toContainText("HX-20417");
  await expect(firstStay).toContainText("hotel-confirmation.txt");
  await expect(panel.getByTestId("booking-review")).toHaveCount(0);
  await expect(panel.getByTestId("booking-pending")).toHaveCount(0, { timeout: 15_000 });

  // every other stay: "Mark as booked" with a code, no confirmation needed
  for (let i = 1; i < stayCount; i++) {
    const row = stays.nth(i);
    await row.getByTestId("booking-mark").click();
    await panel.getByTestId("booking-code").fill(`MK-7710${i}`);
    const marked = await actionFrom(page, () => panel.getByTestId("booking-mark-submit").click());
    expect(marked).toEqual({ type: "booking_mark", slotId: await row.getAttribute("data-slot"), code: `MK-7710${i}` });
    await expect(row).toHaveAttribute("data-booked", "true", { timeout: 15_000 });
    await expect(row).toContainText(`MK-7710${i}`);
  }
  await expect(panel.getByTestId("booking-progress")).toHaveText(`${total} of ${total} booked`);
  await expect(page.getByTestId("dossier-booking")).toHaveText(`${total} of ${total} booked`);
  await expect(page.getByTestId("dossier-status")).toHaveText("Booked · v1");
  await page.screenshot({ path: path.join("e2e", "screenshots", `journey-${shots}-booked.jpg`), type: "jpeg", quality: 84 });

  // the public page says "Booked" and nothing that identifies a booking
  if (trip.trip.shareToken) {
    const anon = await browser.newContext({ baseURL });
    const shared = await anon.newPage();
    await shared.goto(`/share/${trip.trip.shareToken}`);
    await expect(shared.locator('[data-booked-mark="flights"]')).toHaveText("Booked", { timeout: 15_000 });
    await expect(shared.getByTestId("share-status")).toContainText("Booked");
    const html = await shared.content();
    for (const secret of ["ZX8K2P", "HX-20417", "MK-7710", "Alex Morgan"]) expect(html, `the share page must not carry ${secret}`).not.toContain(secret);
    await anon.close();
  }

  // --- the monitor: "Check now" always leaves a line
  await page.getByRole("tab", { name: "Updates" }).click();
  await expect(page.getByTestId("check-now")).toBeEnabled();
  await page.getByTestId("check-now").click();
  await expect(page.getByTestId("update-row").first(), "Check now left no line in the Updates list").toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("last-checked")).toContainText("Last checked");
  await expect(page.getByTestId("toasts").getByRole("alert")).toHaveCount(0);

  // --- back from the trip: three questions, then one thing to keep
  const before = await listMemories(page);
  const known = new Set(before.map((m) => m.key));
  const mine = new Set(before.map((m) => m.id));
  // Prefer the memory this run's "did not work" answer suggests; fall back to the pace one unless keeping it would replace something.
  const target = !known.has(DEBRIEF_MEMORY[issue].key) ? DEBRIEF_MEMORY[issue] : !known.has(PACE_MEMORY.key) && !known.has("pace.packed") ? PACE_MEMORY : null;
  try {
    await page.getByTestId("im-back").click();
    await page.waitForURL(new RegExp(`/trips/${tripId}$`), { timeout: 15_000 });
    const studio = page.getByTestId("studio");
    await expect(studio).toHaveAttribute("data-trip-status", "completed", { timeout: 15_000 });
    // the Studio tells the same story: the status on the pass, and the same booking list in its sheet
    await expect(page.getByTestId("reveal-status")).toHaveText("Completed · v1");
    await expect(page.getByTestId("reveal-booking")).toHaveText(`${total} of ${total} booked`);
    await page.getByTestId("attach-confirmation").click();
    const sheet = page.getByRole("dialog", { name: "Your bookings" });
    await expect(sheet.getByTestId("booking-progress")).toHaveText(`${total} of ${total} booked`);
    await expect(sheet.locator('[data-testid="bookable"][data-slot="flights"]')).toContainText("ZX8K2P");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    const debrief = page.locator('[data-card-type="debrief"]');
    await expect(debrief.getByTestId("debrief-send")).toBeDisabled({ timeout: 15_000 });
    await debrief.getByTestId("debrief-best").first().click();
    await debrief.locator(`[data-testid="debrief-issue"][data-value="${issue}"]`).click();
    await debrief.locator('[data-testid="debrief-pace"][data-value="too_packed"]').click();
    const answer = await actionFrom(page, () => debrief.getByTestId("debrief-send").click());
    expect(answer).toMatchObject({ type: "debrief_answer", issues: [issue], pace: "too_packed" });
    expect(answer.bestId, "a best part was picked").toBeTruthy();
    await expect(debrief).toHaveAttribute("data-card-state", "answered", { timeout: 15_000 });
    await expect(debrief.locator("[data-collapsed]")).toContainText("Pace: too packed");

    const prompts = page.locator('[data-card-type="memory_prompt"][data-card-state="open"]');
    if (target) {
      const asked = page.locator('[data-card-type="memory_prompt"]').filter({ hasText: target.label }).last();
      await expect(asked, "the debrief suggested nothing to remember").toBeVisible({ timeout: 15_000 });
      // by its id from here on: once answered, the card no longer shows the question it was found by
      const prompt = page.locator(`[data-card-id="${await asked.getAttribute("data-card-id")}"]`);
      const kept = await actionFrom(page, () => prompt.locator('[data-memory="remember"]').click());
      expect(kept).toMatchObject({ type: "memory_answer", choice: "remember" });
      await expect(prompt.locator("[data-collapsed]")).toContainText("Remembered for next time", { timeout: 15_000 });
      await expect.poll(async () => (await listMemories(page)).some((m) => m.key === target.key), { timeout: 15_000, message: "the memory was not saved" }).toBe(true);
    } else {
      test.info().annotations.push({ type: "note", description: "this account already remembers everything the debrief would suggest: nothing was kept" });
    }
    // anything else the debrief suggested stays with this trip
    for (let guard = 0; guard < 4 && (await prompts.count()) > 0; guard++) {
      const open = prompts.first();
      const id = await open.getAttribute("data-card-id");
      await open.locator('[data-memory="trip_only"]').click();
      await expect(page.locator(`[data-card-id="${id}"]`)).toHaveAttribute("data-card-state", "answered", { timeout: 15_000 });
    }
    await page.locator('[data-card-type="debrief"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join("e2e", "screenshots", `journey-${shots}-debrief.jpg`), type: "jpeg", quality: 84 });
  } finally {
    // The account is shared: what this run kept must not be there for the next run, or for whoever uses the account.
    if (target) {
      const left = (await listMemories(page)).filter((m) => m.key === target.key && !mine.has(m.id));
      for (const m of left) await page.evaluate(async (id) => { await fetch(`/api/memories?id=${encodeURIComponent(id)}`, { method: "DELETE" }); }, m.id);
      expect((await listMemories(page)).filter((m) => m.key === target.key && !mine.has(m.id)), "the memory this run saved was not removed").toEqual([]);
    }
  }
}

/** The short after-the-lock check for a trip that is not by air: what is to be booked is named for the mode, and marking it all booked makes the trip "Booked". */
async function markEverythingBooked(page: Page, journeyLabel: RegExp): Promise<void> {
  await page.getByRole("tab", { name: "Booking", exact: true }).click();
  const panel = page.getByTestId("booking-panel");
  const way = panel.locator('[data-testid="bookable"][data-slot="flights"]');
  await expect(way, "the journey is on the booking list under its own name").toContainText(journeyLabel);
  const rows = panel.locator('[data-testid="bookable"][data-booked="false"]').filter({ has: page.getByTestId("booking-mark") });
  expect(await panel.locator('[data-testid="bookable"]').count(), "the journey and at least one stay are to be booked").toBeGreaterThan(1);
  for (let guard = 0; guard < 8 && (await rows.count()) > 0; guard++) {
    const row = rows.first();
    const slot = await row.getAttribute("data-slot");
    const item = await row.getAttribute("data-item");
    await row.getByTestId("booking-mark").click();
    await panel.getByTestId("booking-code").fill(`GR-5510${guard}`);
    const marked = await actionFrom(page, () => panel.getByTestId("booking-mark-submit").click());
    expect(marked).toMatchObject({ type: "booking_mark", slotId: slot, code: `GR-5510${guard}` });
    await expect(panel.locator(`[data-testid="bookable"][data-slot="${slot}"][data-item="${item ?? ""}"]`)).toHaveAttribute("data-booked", "true", { timeout: 15_000 });
  }
  await expect(page.getByTestId("dossier-status")).toHaveText("Booked · v1", { timeout: 15_000 });
}

async function journey({ page, browser, baseURL, label, shots = label, issue = "crowds", prompt = PROMPT, budget = "range", ground = false }: {
  page: Page; browser: Browser; baseURL: string; label: string; /** file name stem for screenshots and the timing record */ shots?: string; /** the "did not work" chip this run taps in the debrief (runs that overlap keep different memories) */ issue?: keyof typeof DEBRIEF_MEMORY;
  /** what the traveler types on the home page */ prompt?: string; /** how this run answers the optional budget question */ budget?: BudgetAnswer;
  /** a trip made by train, coach or car: "Getting there" instead of flights, a station instead of an airport, and the short booking check */ ground?: boolean;
}): Promise<void> {
    const errors = watchConsole(page, [/Google Maps JavaScript API/i, /maps\.googleapis\.com/i, /Failed to load resource/i]);

    // --- sign in as the seeded test user
    await page.goto("/login");
    await expect(page.getByTestId("login-submit")).toBeEnabled();
    await page.locator("#email").fill(EMAIL);
    await page.locator("#password").fill(PASSWORD);
    await page.getByTestId("login-submit").click();
    await expect(page.locator('[data-testid="prompt-form"][data-hydrated="true"]')).toBeVisible({ timeout: 15_000 });

    // --- one sentence in
    await page.getByTestId("prompt-input").fill(prompt);
    const t0 = Date.now();
    await page.keyboard.press("Enter");
    // the message and a thinking state are on screen at once, before the trip page has loaded any data
    await expect(page.getByText(prompt).first()).toBeVisible({ timeout: 2_000 });
    await page.waitForURL(/\/trips\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    const tripId = new URL(page.url()).pathname.split("/").pop() as string;
    const studio = page.getByTestId("studio");
    await expect(studio).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-card-type="message"]').first(), "no reply from the engine: is the worker running? (MOCK_AGENTS=true pnpm --filter @trip/worker dev)").toBeVisible({ timeout: 30_000 });

    const lane = page.getByTestId("lane");
    const reveal = page.getByTestId("reveal");
    const steps: Step[] = [];
    const seen = { ask: 0, budget: 0, duel: 0, route: 0, flights: 0, stay: 0, delegated: 0, days: 0, dining: 0, checklist: 0, lock: 0, discovery: 0, notice: 0, memory: 0, gate: 0 };
    /** What the card for getting there said: its title and the way each option travels. */
    const getting = { title: "", modes: [] as string[], pick: "", doorToDoor: 0 };
    let budgetHow = "";
    const skip = new Set<string>();
    const log = (cardLabel: string, did: string) => steps.push({ at: Date.now() - t0, card: cardLabel, did });

    const answerAsk = async (card: Locator) => {
      const questions = card.locator("fieldset[data-question]");
      const n = await questions.count();
      for (let i = 0; i < n; i++) {
        const q = questions.nth(i);
        const id = (await q.getAttribute("data-question")) ?? "";
        if (id === "budget") {
          // Optional, and it arrives either beside the dates or on a card of its own: every way of answering works on both.
          seen.budget++;
          await expect(q.getByTestId("budget-scope"), "the budget question says what the amount covers").toContainText("whole trip");
          const proceed = card.getByTestId("ask-continue");
          if (budget === "range") { await q.locator('[data-budget^="range:"]').first().click(); budgetHow = "picked a range"; }
          else if (budget === "typed") { await q.getByTestId("budget-amount").fill("$2,400"); await q.getByTestId("budget-form").locator("[data-send]").click(); budgetHow = "typed $2,400"; }
          else if (budget === "continue" && (await proceed.count()) > 0) { await proceed.click(); budgetHow = "continued without a budget"; }
          else { await q.getByTestId("budget-skip").click(); budgetHow = "skipped"; }
          continue;
        }
        const feb = q.getByRole("button", { name: "Feb", exact: true });
        if (id === "dates" && (await feb.count()) > 0) { await feb.click(); continue; }
        const chips = q.locator("button[aria-pressed]");
        if ((await chips.count()) > 0) { await chips.first().click(); continue; }
        const picker = q.getByTestId("date-range");
        if ((await picker.count()) > 0) {
          await picker.locator("button[data-day]:not([disabled])").nth(10).click();
          await picker.getByRole("button", { name: /Confirm dates/ }).click();
          continue;
        }
        await q.getByRole("textbox").fill(id === "origin" ? "JFK" : "Vietnam");
        await q.getByRole("textbox").press("Enter");
      }
    };

    const handle = async (card: Locator, type: string, id: string, slot: string | null): Promise<string | null> => {
      switch (type) {
        case "ask": { seen.ask++; const before = seen.budget; await answerAsk(card); return seen.budget > before ? `answered (budget: ${budgetHow})` : "answered"; }
        case "duel": seen.duel++; await card.locator('[data-duel="a"]').click(); return "picked A";
        case "vibe_board": seen.duel++; await card.getByTestId("vibe-tile").first().click(); await card.getByTestId("vibe-send").click(); return "picked a photo";
        case "notice": {
          const choice = card.locator("[data-choice]").first();
          if ((await choice.count()) === 0) { skip.add(id); return null; }
          seen.notice++; await choice.click(); return "chose the first option";
        }
        case "discovery": seen.discovery++; await card.locator('[data-discovery="add"]').click(); return "added";
        // the account is shared: nothing is kept for next time while planning (the debrief keeps one thing and removes it again)
        case "memory_prompt": seen.memory++; await card.locator('[data-memory="trip_only"]').click(); return "kept to this trip";
        case "gate": seen.gate++; await card.locator('[data-gate="confirm"]').click(); return "confirmed";
        case "options": {
          if (slot === "route") {
            seen.route++;
            const central = card.locator("[data-option]").filter({ hasText: /central/i }).locator("[data-choose]");
            const action = await actionFrom(page, () => ((central.count().then((c) => (c > 0 ? central.first() : card.locator("[data-pick] [data-choose]").first()))).then((l) => l.click())));
            expect(action.type).toBe("choose");
            return "chose the central route";
          }
          if (slot === "flights") {
            seen.flights++;
            getting.title = (await card.locator("header").first().innerText()).replace(/\s+/g, " ").trim();
            getting.modes = await card.locator("[data-option]").evaluateAll((els) => els.map((e) => e.getAttribute("data-mode") ?? ""));
            getting.pick = (await card.locator("[data-option][data-pick]").first().getAttribute("data-mode")) ?? "";
            getting.doorToDoor = await card.getByTestId("door-to-door").count();
            await card.locator("[data-pick] [data-choose]").first().click();
            return `chose the pick (${getting.pick})`;
          }
          seen.stay++;
          if (seen.delegated === 0) {
            seen.delegated++;
            const action = await actionFrom(page, () => card.getByTestId("you-pick").click());
            expect(action).toEqual({ type: "delegate", slotId: slot });
            return "said “You pick”";
          }
          await card.locator("[data-pick] [data-choose]").first().click();
          return "chose the pick";
        }
        case "day_plan": seen.days++; await card.locator("[data-accept]").click(); return "accepted";
        case "dining": seen.dining++; await card.locator("[data-accept]").click(); return "accepted";
        case "checklist": {
          seen.checklist++;
          const first = card.locator("[data-item] [data-choice]").first();
          if ((await first.count()) > 0) await first.click();
          await card.locator("[data-accept]").click();
          return "accepted";
        }
        case "review": seen.lock++; await expect(card.locator("[data-lock]")).toBeEnabled({ timeout: 20_000 }); await card.locator("[data-lock]").click(); return "locked";
        default: skip.add(id); return null;
      }
    };

    // --- tap through whatever the Director serves, in the order it serves it
    while (Date.now() - t0 < BUDGET_MS) {
      if (await reveal.isVisible()) break;
      const open = lane.locator(INTERACTIVE);
      let target: { card: Locator; type: string; id: string; slot: string | null } | null = null;
      for (let i = (await open.count()) - 1; i >= 0; i--) {
        const el = open.nth(i);
        const id = await el.getAttribute("data-card-id").catch(() => null);
        if (!id || skip.has(id)) continue;
        target = { card: page.locator(`[data-card-id="${id}"]`), type: (await el.getAttribute("data-card-type")) ?? "", id, slot: await el.getAttribute("data-slot") };
        break;
      }
      if (!target) { await page.waitForTimeout(200); continue; }
      let did: string | null;
      try {
        did = await handle(target.card, target.type, target.id, target.slot);
      } catch (err) {
        // the card moved on between looking and tapping (a refetch landed): look again
        if (Date.now() - t0 > BUDGET_MS) throw err;
        await page.waitForTimeout(150);
        continue;
      }
      if (did == null) continue;
      log(`${target.type}${target.slot ? ` (${target.slot})` : ""}`, did);
      // an action the engine refuses is a failure, not something to keep tapping at
      const refused = page.getByTestId("toasts").getByRole("alert");
      if (await refused.count()) throw new Error(`the engine refused "${did}" on ${target.type}: ${(await refused.first().textContent()) ?? ""}`);
      // the tap lands at once (optimistic) and the card stays answered once the engine confirms
      await expect(target.card.or(reveal).first()).toBeVisible();
      await expect.poll(async () => {
        if (await refused.count()) throw new Error(`the engine refused "${did}" on ${target.type}: ${(await refused.first().textContent()) ?? ""}`);
        return (await reveal.isVisible()) || (await target.card.count()) === 0 || (await target.card.getAttribute("data-card-state")) === "answered";
      }, { timeout: 20_000, message: `${target.type} never settled` }).toBe(true);
    }

    // --- locked
    await expect(reveal, "the plan was not locked inside five minutes").toBeVisible({ timeout: 20_000 });
    const studioRealtime = studio.getAttribute("data-realtime");
    if (label === "polling") expect(await studioRealtime, "realtime should be down in this run").not.toBe("live");
    const elapsedMs = Date.now() - t0;
    await expect(studio).toHaveAttribute("data-trip-status", "ready", { timeout: 15_000 });
    await expect(reveal).toContainText(/Ready · v1/);
    expect(seen.ask, "dates were asked").toBeGreaterThan(0);
    // The budget question is part of the journey unless the flag is off (the test user may read the flags).
    const flags = await page.evaluate(async () => { const r = await fetch("/api/admin/flags", { cache: "no-store" }); return r.ok ? ((await r.json()) as { values: Record<string, unknown> }).values : null; });
    if (flags?.["ask.budget"] === true) expect(seen.budget, "the optional budget question was asked").toBeGreaterThan(0);
    if (ground) {
      expect(getting.title.toLowerCase(), "a trip nobody flies is offered as \"Getting there\"").toContain("getting there");
      expect(getting.pick, "the pick is not a flight").not.toBe("flight");
      expect(getting.modes.filter((m) => m !== "flight").length, "more than one way that is not a flight").toBeGreaterThan(1);
      // every option says how long it takes door to door, so a train can be weighed against a car or a flight
      expect(getting.doorToDoor, "each way of getting there says its door-to-door time").toBe(getting.modes.length);
      await expect(page.getByTestId("reveal-journey")).toHaveAttribute("data-mode", getting.pick);
    } else {
      expect(getting.modes.every((m) => m === "flight"), "a long-haul trip is offered as flights only").toBe(true);
    }
    expect(seen.route, "a route was chosen").toBeGreaterThan(0);
    expect(seen.flights, "flights were chosen").toBeGreaterThan(0);
    expect(seen.stay, "stays were chosen").toBeGreaterThan(0);
    expect(seen.delegated, "“You pick” was used once").toBe(1);
    expect(seen.days, "days were accepted").toBeGreaterThan(0);
    expect(seen.lock, "the plan was locked").toBe(1);
    expect(elapsedMs, "sign-in to lock must fit in five minutes").toBeLessThan(BUDGET_MS);
    await reveal.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1600); // let the stamp land
    await page.screenshot({ path: path.join("e2e", "screenshots", `journey-${shots}-reveal.jpg`), type: "jpeg", quality: 84 });

    // --- dossier
    await reveal.getByTestId("open-dossier").click();
    await page.waitForURL(new RegExp(`/trips/${tripId}/dossier`));
    await expect(page.getByTestId("dossier-title")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid="dossier"][data-hydrated="true"]')).toBeVisible();
    for (const tab of [ground ? "Stays & getting there" : "Stays & flights", "Dining", "Checklist", "Budget", "Booking", "Updates", "Packing", "Taxi sheet", "Itinerary"]) {
      await page.getByRole("tab", { name: tab, exact: true }).click();
      await expect(page.getByRole("tab", { name: tab, exact: true })).toHaveAttribute("aria-selected", "true");
      if (ground && tab === "Stays & getting there") {
        const way = page.getByTestId("journey-summary");
        await expect(way).toHaveAttribute("data-mode", getting.pick);
        expect(await way.innerText(), "a ground journey does not count stops").not.toMatch(/\bnonstop\b|\b\d+ stops?\b/i);
        await page.screenshot({ path: path.join("e2e", "screenshots", `journey-${shots}-getting-there.jpg`), type: "jpeg", quality: 84 });
      }
      if (ground && tab === "Checklist") {
        // The engine adds a "getting around" line for each base the checklist does not already cover: when it is there, it is set apart.
        const around = await page.evaluate(async (url) => ((await (await fetch(url)).json()) as { logistics?: { id?: string }[] }).logistics?.filter((i) => typeof i.id === "string" && i.id.startsWith("getting-around-")).length ?? 0, `/api/trips/${tripId}/dossier`);
        if (around > 0) await expect(page.getByTestId("getting-around").locator("[data-item]"), "getting-around advice is shown apart from the to-dos").toHaveCount(around);
        else test.info().annotations.push({ type: "note", description: "the checklist already covered getting around: no separate block" });
      }
    }
    await expect(page.locator("[data-testid='dossier'] [data-day]").first()).toBeVisible();
    // every day reads as a list of stops; stops the plan describes say what you do there
    await expect(page.locator("[data-testid='dossier'] [data-testid='day-timeline']").first()).toBeVisible();
    expect(await page.locator("[data-testid='dossier'] [data-testid='what']").count(), "no stop says what you do there").toBeGreaterThan(0);
    if (ground) {
      const first = page.locator("[data-testid='dossier'] li[data-day='0']");
      if (getting.pick !== "drive") await expect(first.locator('[data-item-type="arrival"]'), "day one starts at a station").toContainText(/Arrive at .*(station|terminal)/i);
      expect((await first.innerText()).toLowerCase(), "a trip by train has no airport on day one").not.toContain("airport");
    }
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join("e2e", "screenshots", `journey-${shots}-dossier.jpg`), type: "jpeg", quality: 84 });

    // fetched from inside the page so it travels exactly as the browser's own requests do
    const ics = await page.evaluate(async (url) => {
      const r = await fetch(url);
      return { status: r.status, type: r.headers.get("content-type") ?? "", disposition: r.headers.get("content-disposition") ?? "", text: await r.text() };
    }, `/api/trips/${tripId}/ics`);
    expect(ics.status).toBe(200);
    expect(ics.type).toContain("text/calendar");
    expect(ics.disposition).toContain("attachment");
    expect(ics.text).toContain("BEGIN:VCALENDAR");

    // --- the share page is public: open it with no session at all
    const view = await page.evaluate(async (url) => (await fetch(url)).json() as Promise<{ trip: { shareToken: string | null; status: string } }>, `/api/trips/${tripId}/view`);
    expect(view.trip.status).toBe("ready");
    expect(view.trip.shareToken, "locking creates a share token").toBeTruthy();
    const anon = await browser.newContext({ baseURL });
    const shared = await anon.newPage();
    await shared.goto(`/share/${view.trip.shareToken}`);
    await expect(shared.getByTestId("share-title")).toBeVisible({ timeout: 15_000 });
    await shared.screenshot({ path: path.join("e2e", "screenshots", `journey-${shots}-share.jpg`), type: "jpeg", quality: 84 });
    await anon.close();

    // --- after the plan: bookings, the monitor, the debrief (a trip by train checks the booking list only: the rest is the same code)
    if (ground) await markEverythingBooked(page, getting.pick === "train" ? /Train tickets/ : getting.pick === "coach" ? /Coach tickets/ : getting.pick === "ferry" ? /Ferry tickets/ : /The drive/);
    else await afterThePlan({ page, browser, baseURL, tripId, issue, shots });

    // --- record how long it took
    const summary = { label, prompt, getting, tripId, realtime: await studioRealtime, elapsedSeconds: Math.round(elapsedMs / 100) / 10, taps: steps.length, seen, steps: steps.map((s) => ({ t: `${(s.at / 1000).toFixed(1)}s`, card: s.card, did: s.did })) };
    mkdirSync(path.join("e2e", ".results"), { recursive: true });
    writeFileSync(path.join("e2e", ".results", `journey-${shots}.json`), JSON.stringify(summary, null, 2));
    test.info().annotations.push({ type: "elapsed", description: `${summary.elapsedSeconds}s from prompt to locked plan, ${summary.taps} taps` });
    console.log(`journey [${label}]: locked in ${summary.elapsedSeconds}s with ${summary.taps} taps (realtime: ${summary.realtime})`);
    for (const s of summary.steps) console.log(`  ${s.t.padStart(6)}  ${s.card}: ${s.did}`);
    expect(errors(), "console errors during the journey").toEqual([]);
}

test.describe("journey (real stack, mock agents)", () => {
  test.skip(Boolean(process.env.E2E_SKIP_JOURNEY), "E2E_SKIP_JOURNEY is set");
  test.describe.configure({ mode: "serial" });

  test("Vietnam: prompt to locked plan to dossier", async ({ page, browser, baseURL, isMobile }) => {
    test.setTimeout(BUDGET_MS + 240_000); // the plan inside five minutes, then bookings, the monitor and the debrief
    await journey({ page, browser, baseURL: baseURL as string, label: "local", shots: isMobile ? "local-mobile" : "local", issue: isMobile ? "far" : "crowds", budget: isMobile ? "typed" : "range" });
  });

  /** Not every trip is by air: a weekend in Boston from New York goes by train, and the whole journey follows. */
  test("New York to Boston by train: getting there, a station on day one, locked", async ({ page, browser, baseURL, isMobile }) => {
    test.setTimeout(BUDGET_MS + 120_000);
    await journey({ page, browser, baseURL: baseURL as string, label: "boston", shots: isMobile ? "boston-mobile" : "boston", prompt: GROUND_PROMPT, budget: "continue", ground: true });
  });

  /** Realtime is a nicety: with the socket refused, polling alone must carry the whole journey. */
  test("the journey with realtime unavailable (polling only)", async ({ page, browser, baseURL, isMobile }) => {
    test.setTimeout(BUDGET_MS + 240_000); // the plan inside five minutes, then bookings, the monitor and the debrief
    await page.routeWebSocket(/\/realtime\//, (ws) => { void ws.close({ code: 1011, reason: "blocked by test" }); });
    await journey({ page, browser, baseURL: baseURL as string, label: "polling", shots: isMobile ? "polling-mobile" : "polling", issue: isMobile ? "far" : "crowds", budget: "skip" });
    expect(await page.getByTestId("studio").count(), "the journey ends in the Studio, with the debrief answered").toBe(1);
  });

  /**
   * The same journey as another device would see it through a tunnel: a hostname that is not localhost, so the
   * browser must reach Supabase through the app's own /sb path and may have no realtime socket at all.
   */
  test("the same journey through a tunnel hostname", async ({ baseURL, isMobile }) => {
    test.skip(isMobile, "this run launches its own desktop browser: once is enough");
    test.setTimeout(BUDGET_MS + 240_000); // the plan inside five minutes, then bookings, the monitor and the debrief
    const port = new URL(baseURL as string).port || "80";
    const tunnelBase = `http://studio-e2e.trycloudflare.com:${port}`;
    const tunnel = await chromium.launch({ args: ["--host-resolver-rules=MAP studio-e2e.trycloudflare.com 127.0.0.1"] });
    try {
      const context = await tunnel.newContext({ baseURL: tunnelBase, viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const direct: string[] = [];
      page.on("request", (r) => { if (/\/\/(127\.0\.0\.1|localhost):54321\//.test(r.url())) direct.push(r.url()); });
      await journey({ page, browser: tunnel, baseURL: tunnelBase, label: "tunnel" });
      expect(direct, "the browser must not call the local Supabase address directly").toEqual([]);
    } finally {
      await tunnel.close();
    }
  });
});
