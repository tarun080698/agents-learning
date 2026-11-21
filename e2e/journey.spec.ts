import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { actionFrom, watchConsole } from "./helpers";

/**
 * The whole Vietnam journey through the real stack in mock mode: sign in, one sentence, tap through every
 * decision, lock, reveal, dossier, share page.
 *
 * Run it with `pnpm e2e:mock`: that starts a second web server and a mock worker on their own queue, so a real
 * worker on the usual queue is never involved, and cleans up afterwards. Set E2E_SKIP_JOURNEY=1 to leave it out.
 */
const EMAIL = process.env.E2E_EMAIL ?? "test@trip.local";
const PASSWORD = process.env.E2E_PASSWORD ?? "trip-test-1234";
const PROMPT = "Plan a trip for me to Vietnam, 4 nights and 5 days";
const BUDGET_MS = 5 * 60_000; // the product bar: locked in five minutes

const INTERACTIVE = '[data-card-state="open"]:not([data-card-type="message"]):not([data-card-type="user_message"]):not([data-card-type="reveal"])';

interface Step { at: number; card: string; did: string }

async function journey({ page, browser, baseURL, label, shots = label }: { page: Page; browser: Browser; baseURL: string; label: string; /** file name stem for screenshots and the timing record */ shots?: string }): Promise<void> {
    const errors = watchConsole(page, [/Google Maps JavaScript API/i, /maps\.googleapis\.com/i, /Failed to load resource/i]);

    // --- sign in as the seeded test user
    await page.goto("/login");
    await expect(page.getByTestId("login-submit")).toBeEnabled();
    await page.locator("#email").fill(EMAIL);
    await page.locator("#password").fill(PASSWORD);
    await page.getByTestId("login-submit").click();
    await expect(page.locator('[data-testid="prompt-form"][data-hydrated="true"]')).toBeVisible({ timeout: 15_000 });

    // --- one sentence in
    await page.getByTestId("prompt-input").fill(PROMPT);
    const t0 = Date.now();
    await page.keyboard.press("Enter");
    // the message and a thinking state are on screen at once, before the trip page has loaded any data
    await expect(page.getByText(PROMPT).first()).toBeVisible({ timeout: 2_000 });
    await page.waitForURL(/\/trips\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    const tripId = new URL(page.url()).pathname.split("/").pop() as string;
    const studio = page.getByTestId("studio");
    await expect(studio).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-card-type="message"]').first(), "no reply from the engine: is the worker running? (MOCK_AGENTS=true pnpm --filter @trip/worker dev)").toBeVisible({ timeout: 30_000 });

    const lane = page.getByTestId("lane");
    const reveal = page.getByTestId("reveal");
    const steps: Step[] = [];
    const seen = { ask: 0, duel: 0, route: 0, flights: 0, stay: 0, delegated: 0, days: 0, dining: 0, checklist: 0, lock: 0, discovery: 0, notice: 0, memory: 0, gate: 0 };
    const skip = new Set<string>();
    const log = (cardLabel: string, did: string) => steps.push({ at: Date.now() - t0, card: cardLabel, did });

    const answerAsk = async (card: Locator) => {
      const questions = card.locator("fieldset[data-question]");
      const n = await questions.count();
      for (let i = 0; i < n; i++) {
        const q = questions.nth(i);
        const id = (await q.getAttribute("data-question")) ?? "";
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
        case "ask": seen.ask++; await answerAsk(card); return "answered (dates: Feb)";
        case "duel": seen.duel++; await card.locator('[data-duel="a"]').click(); return "picked A";
        case "notice": {
          const choice = card.locator("[data-choice]").first();
          if ((await choice.count()) === 0) { skip.add(id); return null; }
          seen.notice++; await choice.click(); return "chose the first option";
        }
        case "discovery": seen.discovery++; await card.locator('[data-discovery="add"]').click(); return "added";
        case "memory_prompt": seen.memory++; await card.locator('[data-memory="remember"]').click(); return "remembered";
        case "gate": seen.gate++; await card.locator('[data-gate="confirm"]').click(); return "confirmed";
        case "options": {
          if (slot === "route") {
            seen.route++;
            const central = card.locator("[data-option]").filter({ hasText: /central/i }).locator("[data-choose]");
            const action = await actionFrom(page, () => ((central.count().then((c) => (c > 0 ? central.first() : card.locator("[data-pick] [data-choose]").first()))).then((l) => l.click())));
            expect(action.type).toBe("choose");
            return "chose the central route";
          }
          if (slot === "flights") { seen.flights++; await card.locator("[data-pick] [data-choose]").first().click(); return "chose the pick"; }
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
    for (const tab of ["Stays & flights", "Dining", "Checklist", "Budget", "Booking links", "Packing", "Taxi sheet", "Itinerary"]) {
      await page.getByRole("tab", { name: tab }).click();
      await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
    }
    await expect(page.locator("[data-testid='dossier'] [data-day]").first()).toBeVisible();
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

    // --- record how long it took
    const summary = { label, prompt: PROMPT, tripId, realtime: await studioRealtime, elapsedSeconds: Math.round(elapsedMs / 100) / 10, taps: steps.length, seen, steps: steps.map((s) => ({ t: `${(s.at / 1000).toFixed(1)}s`, card: s.card, did: s.did })) };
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
    test.setTimeout(BUDGET_MS + 90_000);
    await journey({ page, browser, baseURL: baseURL as string, label: "local", shots: isMobile ? "local-mobile" : "local" });
  });

  /** Realtime is a nicety: with the socket refused, polling alone must carry the whole journey. */
  test("the journey with realtime unavailable (polling only)", async ({ page, browser, baseURL, isMobile }) => {
    test.setTimeout(BUDGET_MS + 90_000);
    await page.routeWebSocket(/\/realtime\//, (ws) => { void ws.close({ code: 1011, reason: "blocked by test" }); });
    await journey({ page, browser, baseURL: baseURL as string, label: "polling", shots: isMobile ? "polling-mobile" : "polling" });
    expect(await page.getByTestId("dossier").count()).toBe(1);
  });

  /**
   * The same journey as another device would see it through a tunnel: a hostname that is not localhost, so the
   * browser must reach Supabase through the app's own /sb path and may have no realtime socket at all.
   */
  test("the same journey through a tunnel hostname", async ({ baseURL, isMobile }) => {
    test.skip(isMobile, "this run launches its own desktop browser: once is enough");
    test.setTimeout(BUDGET_MS + 90_000);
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
