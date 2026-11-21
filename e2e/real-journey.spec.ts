import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { watchConsole } from "./helpers";

/**
 * The journey with REAL agents (Claude + Google), driven the way a patient person would: wait for each card, read
 * it, answer it, wait for the next. Real agents take 5 to 60 seconds per card, so nothing here races a clock;
 * the run records how long each step took instead of asserting a budget.
 *
 * Costs real money (roughly $1 to $2 per run), so it is skipped unless E2E_REAL=1.
 * Needs the web app, local Supabase and the worker in real mode: `pnpm --filter @trip/worker dev`.
 *
 *   E2E_REAL=1 pnpm exec playwright test e2e/real-journey.spec.ts --project=desktop
 *   E2E_REAL=1 E2E_REAL_PROMPT="JFK to Chicago for a weekend in March" E2E_REAL_LABEL=chicago pnpm exec playwright test e2e/real-journey.spec.ts --project=desktop
 *   E2E_REAL=1 E2E_REAL_TRIP=<trip id> E2E_REAL_LABEL=vietnam ...   resume a run that stopped part-way (no new trip, no new spend on what is done)
 *
 * Output: e2e/screenshots/real-<label>-NN-<step>-<desktop|mobile>.jpg, e2e/real-runs/real-<label>.json (timings,
 * per-card audit, waiting-row samples, refusals) and e2e/real-runs/real-<label>-view.json (the final TripView).
 */
const EMAIL = process.env.E2E_EMAIL ?? "test@trip.local";
const PASSWORD = process.env.E2E_PASSWORD ?? "trip-test-1234";
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "run";

const DEFAULT_RUNS = [{ label: "vietnam", prompt: "Plan a trip for me to Vietnam, 4 nights and 5 days" }];
const RUNS = process.env.E2E_REAL_PROMPT
  ? [{ label: slug(process.env.E2E_REAL_LABEL ?? process.env.E2E_REAL_PROMPT), prompt: process.env.E2E_REAL_PROMPT }]
  : process.env.E2E_REAL_LABEL ? DEFAULT_RUNS.map((r) => ({ ...r, label: slug(process.env.E2E_REAL_LABEL as string) })) : DEFAULT_RUNS;

const TOTAL_MS = Number(process.env.E2E_REAL_TOTAL_MS ?? 22 * 60_000); // the whole run
const STALL_MS = 4 * 60_000; // nothing new and nobody working for this long: stop and report
const SETTLE_MS = 60_000; // an answered card must show as answered within this
const SHOTS = path.join("e2e", "screenshots");
const RESULTS = path.join("e2e", "real-runs"); // not Playwright's outputDir: that one is emptied at the start of every run

const INTERACTIVE = '[data-card-state="open"]:not([data-card-type="message"]):not([data-card-type="user_message"]):not([data-card-type="reveal"])';
const CREW_NAMES = /Concierge|Director|Intake Analyst|Route Strategist|Flight Scout|Stay Scout|Experience Curator|Food Scout|Logistics Officer|Discovery Scout|Itinerary Composer|Budget Controller|Critic|Memory Keeper/;

type Milestone = "firstReply" | "ask" | "routeOptions" | "flights" | "stays" | "dayPlan" | "review" | "lock";
interface Step { t: number; card: string; did: string }
interface Wait { t: number; text: string }
interface Problem { t: number; where: string; what: string }

async function noHorizontalOverflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > vw) out.push(`document ${document.documentElement.scrollWidth} > ${vw}`);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-card-id], [data-testid='trip-bar'], [data-testid='composer']"))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5)) out.push(`${el.dataset.cardId ?? el.dataset.testid}: ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    return out;
  });
}

/** What a card actually shows, read from the page: photos, ratings, price badges, sources, anything spilling out. */
async function auditCard(card: Locator): Promise<Record<string, unknown>> {
  return card.evaluate((el) => {
    const text = (n: Element | null) => (n as HTMLElement | null)?.innerText?.replace(/\s+/g, " ").trim() ?? "";
    const imgs = Array.from(el.querySelectorAll("img")).map((img) => ({ src: (img.getAttribute("src") ?? "").slice(0, 90), loaded: img.complete && img.naturalWidth > 0, lazy: img.loading === "lazy", viaProxy: (img.getAttribute("src") ?? "").startsWith("/api/photo") }));
    const spills = Array.from(el.querySelectorAll<HTMLElement>("*")).filter((n) => {
      const cs = getComputedStyle(n);
      if (cs.overflowX !== "visible" || n.clientWidth < 80 || cs.position === "absolute" || n.closest("svg, details:not([open])")) return false;
      return n.scrollWidth > n.clientWidth + 2 && !n.closest("[data-testid='compare']") && cs.display !== "inline";
    }).slice(0, 5).map((n) => `${n.tagName.toLowerCase()}.${(n.className || "").toString().slice(0, 40)}: ${n.scrollWidth}>${n.clientWidth}`);
    const options = Array.from(el.querySelectorAll<HTMLElement>("[data-option]")).map((o) => ({
      id: o.dataset.option, pick: o.hasAttribute("data-pick"), title: text(o.querySelector("h4")),
      photo: o.querySelector<HTMLElement>("[data-photo]")?.dataset.photo ?? null,
      rating: o.querySelector<HTMLElement>("[data-rating]")?.dataset.rating ?? null,
      freshness: o.querySelector<HTMLElement>("[data-freshness]")?.dataset.freshness ?? null,
      sources: o.querySelectorAll("[data-testid='sources'] a").length,
      sourceHosts: Array.from(o.querySelectorAll<HTMLAnchorElement>("[data-testid='sources'] a")).map((a) => { try { return new URL(a.href).hostname; } catch { return a.href; } }).slice(0, 6),
      text: text(o).slice(0, 420),
    }));
    return { type: (el as HTMLElement).dataset.cardType, slot: (el as HTMLElement).dataset.slot ?? null, text: text(el).slice(0, 900), imgs, spills, options };
  });
}

async function run({ page, baseURL, label, prompt }: { page: Page; baseURL: string; label: string; prompt: string }): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  mkdirSync(RESULTS, { recursive: true });
  const errors = watchConsole(page, [/Google Maps JavaScript API/i, /maps\.googleapis\.com/i, /Failed to load resource/i]);
  const failedRequests: string[] = [];
  page.on("response", (r) => { if (r.status() >= 400 && /\/api\//.test(r.url())) failedRequests.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });

  // --- sign in as the seeded test user
  await page.goto("/login");
  await expect(page.getByTestId("login-submit")).toBeEnabled();
  await page.locator("#email").fill(EMAIL);
  await page.locator("#password").fill(PASSWORD);
  await page.getByTestId("login-submit").click();
  await expect(page.locator('[data-testid="prompt-form"][data-hydrated="true"]')).toBeVisible({ timeout: 20_000 });

  // --- one sentence in (or pick up a trip that is already under way)
  let t0 = Date.now();
  const resume = process.env.E2E_REAL_TRIP;
  if (resume) {
    await page.goto(`/trips/${resume}`);
  } else {
    await page.getByTestId("prompt-input").fill(prompt);
    t0 = Date.now();
    await page.keyboard.press("Enter");
    await expect(page.getByText(prompt).first(), "the prompt is on screen at once").toBeVisible({ timeout: 3_000 });
    await page.waitForURL(/\/trips\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  }
  const tripId = new URL(page.url()).pathname.split("/").pop() as string;
  const studio = page.getByTestId("studio");
  await expect(studio).toBeVisible({ timeout: 30_000 });
  const fetchView = () => page.evaluate(async (url) => (await fetch(url, { cache: "no-store" })).json() as Promise<Record<string, unknown>>, `/api/trips/${tripId}/view`);
  if (resume) {
    const v = (await fetchView()) as { trip?: { createdAt?: string } };
    if (v.trip?.createdAt) t0 = Date.parse(v.trip.createdAt);
  }
  const since = () => Date.now() - t0;
  console.log(`real journey [${label}] trip ${tripId}: "${prompt}"`);

  const lane = page.getByTestId("lane");
  const reveal = page.getByTestId("reveal").last(); // an amended trip has one per locked version
  /** Locked and not being changed: a trip under amendment still shows the reveal of its previous version. */
  const finished = async () => (await reveal.isVisible().catch(() => false)) && (await studio.getAttribute("data-trip-status").catch(() => null)) === "ready" && (await studio.getAttribute("data-amending").catch(() => null)) == null;
  const milestones: Partial<Record<Milestone, number>> = {};
  const steps: Step[] = [];
  const waits: Wait[] = [];
  const problems: Problem[] = [];
  const audits: Record<string, unknown>[] = [];
  const refusals: Problem[] = [];
  const shots: string[] = [];
  const seenCards = new Set<string>();
  const attempts = new Map<string, number>();
  const skip = new Set<string>();
  let shotNo = 0;
  let stayCards = 0;
  let delegated = false;

  const mark = (m: Milestone) => { if (milestones[m] == null) { milestones[m] = since(); console.log(`  ${(since() / 1000).toFixed(1).padStart(6)}s  milestone: ${m}`); } };
  const problem = (where: string, what: string) => { problems.push({ t: since(), where, what }); console.log(`  ${(since() / 1000).toFixed(1).padStart(6)}s  PROBLEM [${where}] ${what}`); };

  /** A desktop shot and a phone-width shot of the same moment; both are checked for horizontal overflow. */
  const shoot = async (step: string, opts: { mobile?: boolean } = {}) => {
    const n = String(++shotNo).padStart(2, "0");
    const file = (kind: string) => path.join(SHOTS, `real-${label}-${n}-${step}-${kind}.jpg`);
    await page.screenshot({ path: file("desktop"), type: "jpeg", quality: 80 });
    shots.push(file("desktop"));
    for (const w of await noHorizontalOverflow(page)) problem(`${step} desktop`, `overflows horizontally: ${w}`);
    if (opts.mobile === false) return;
    const desktop = page.viewportSize() ?? { width: 1440, height: 900 };
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(450);
    await page.screenshot({ path: file("mobile"), type: "jpeg", quality: 80 });
    shots.push(file("mobile"));
    for (const w of await noHorizontalOverflow(page)) problem(`${step} mobile`, `overflows horizontally: ${w}`);
    await page.setViewportSize(desktop);
    await page.waitForTimeout(250);
  };

  /** While there is nothing to answer: the lane must say who is working and on what. Sampled once a second. */
  let lastFeedCount = -1;
  let lastFeedChange = Date.now();
  let lastWaitText = "";
  let deadShots = 0;
  let deadStreak = 0;
  const sampleWaiting = async () => {
    // one look at the page, so a card arriving between two reads cannot fake a dead screen
    const now = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('[data-testid="typing-row"]');
      return {
        cards: document.querySelectorAll('[data-testid="lane"] [data-card-id]').length,
        open: document.querySelectorAll('[data-testid="lane"] [data-card-state="open"]:not([data-card-type="message"]):not([data-card-type="user_message"]):not([data-card-type="reveal"]):not([data-card-type="notice"])').length,
        row: row != null && row.offsetParent !== null, text: (row?.innerText ?? "").replace(/\s+/g, " ").trim(),
        working: document.querySelectorAll('[data-testid="trip-bar"] [data-state="working"]').length,
      };
    });
    if (now.cards !== lastFeedCount) { lastFeedCount = now.cards; lastFeedChange = Date.now(); }
    const quietFor = Date.now() - lastFeedChange;
    if (now.text && now.text !== lastWaitText) { lastWaitText = now.text; waits.push({ t: since(), text: now.text }); }
    if (quietFor <= 3_000 || now.open > 0) { deadStreak = 0; return; }
    if (!now.row) {
      // two looks in a row: the row is really missing, not between renders
      if (++deadStreak < 2) return;
      problem("waiting", `dead screen: nothing new for ${(quietFor / 1000).toFixed(0)}s and no working row (crew working: ${now.working})`);
      if (deadShots++ < 3) await page.screenshot({ path: path.join(SHOTS, `real-${label}-dead-${deadShots}.jpg`), type: "jpeg", quality: 80 });
    } else {
      deadStreak = 0;
      if (now.working > 0 && !CREW_NAMES.test(now.text)) problem("waiting", `the working row does not name who is working: "${now.text}"`);
    }
  };

  const answerAsk = async (card: Locator): Promise<string> => {
    const did: string[] = [];
    const questions = card.locator("fieldset[data-question]");
    for (let i = 0; i < (await questions.count()); i++) {
      const q = questions.nth(i);
      const id = (await q.getAttribute("data-question")) ?? "";
      if (id === "origin") {
        // the suggested airports are one tap; anything else is typed
        const jfk = q.locator('[data-airport="JFK"]');
        if ((await jfk.count()) > 0) { await jfk.click(); did.push("origin: JFK (suggestion)"); continue; }
        await q.getByRole("textbox").fill("JFK");
        await q.getByRole("textbox").press("Enter");
        did.push("origin: JFK");
        continue;
      }
      const chips = q.locator("button[aria-pressed]:not(:has-text('Pick dates')):not([data-airport])");
      if ((await chips.count()) > 0) {
        // the month the prompt names when it names one ("a weekend in March"); otherwise one a little way out
        const named = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.exec(prompt)?.[1]?.slice(0, 3);
        const byName = named ? chips.filter({ hasText: new RegExp(`^\\s*${named}`, "i") }) : null;
        const chip = id === "dates" && byName && (await byName.count()) > 0 ? byName.first() : chips.nth(Math.min(2, (await chips.count()) - 1));
        did.push(`${id}: ${(await chip.innerText()).trim()}`);
        await chip.click();
        continue;
      }
      const picker = q.getByTestId("date-range");
      if ((await picker.count()) > 0) {
        await picker.locator("button[data-day]:not([disabled])").nth(12).click();
        const confirm = picker.getByRole("button", { name: /Confirm dates/ });
        if (!(await confirm.isEnabled())) await picker.locator("button[data-day]:not([disabled])").nth(16).click();
        await confirm.click();
        did.push(`${id}: picked a range`);
        continue;
      }
      const value = id === "origin" ? "JFK" : id === "nights" ? "4" : id === "destination" ? "Vietnam" : "Surprise me";
      await q.getByRole("textbox").fill(value);
      await q.getByRole("textbox").press("Enter");
      did.push(`${id}: ${value}`);
    }
    return `answered (${did.join("; ")})`;
  };

  const handle = async (card: Locator, type: string, id: string, slot: string | null): Promise<string | null> => {
    switch (type) {
      case "ask": return answerAsk(card);
      case "duel": await card.locator('[data-duel="a"]').click(); return "picked A";
      case "notice": {
        const choice = card.locator("[data-choice]").first();
        if ((await choice.count()) === 0) { skip.add(id); return null; }
        const text = (await choice.innerText()).trim();
        await choice.click();
        return `chose "${text}"`;
      }
      case "discovery": await card.locator('[data-discovery="add"]').click(); return "added";
      case "memory_prompt": await card.locator('[data-memory="trip_only"]').click(); return "just this trip";
      case "gate": await card.locator('[data-gate="confirm"]').click(); return "confirmed";
      case "options": {
        const isStay = (slot ?? "").startsWith("stay");
        if (isStay && !delegated) { delegated = true; await card.getByTestId("you-pick").click(); return "said “You pick”"; }
        const pick = card.locator("[data-pick] [data-choose]").first();
        const title = (await card.locator("[data-pick] h4").first().innerText().catch(() => "")).trim();
        await pick.click();
        return `chose the pick${title ? ` (${title})` : ""}`;
      }
      case "day_plan": case "dining": await card.locator("[data-accept]").click(); return "accepted";
      case "checklist": {
        const first = card.locator("[data-item] [data-choice]").first();
        if ((await first.count()) > 0) await first.click();
        await card.locator("[data-accept]").click();
        return "accepted";
      }
      case "review": {
        const lock = card.locator("[data-lock]");
        if (!(await lock.isEnabled())) {
          // blockers: apply the first offered fix once, like a person would, then look again
          const fix = card.locator("[data-fix]:not([disabled])").first();
          if ((await fix.count()) > 0 && (attempts.get(`${id}:fix`) ?? 0) < 2) {
            attempts.set(`${id}:fix`, (attempts.get(`${id}:fix`) ?? 0) + 1);
            const text = (await fix.innerText()).trim();
            await fix.click();
            return `applied fix "${text}"`;
          }
          problem("review", `cannot lock: ${(await card.innerText()).replace(/\s+/g, " ").slice(0, 400)}`);
          skip.add(id);
          return null;
        }
        await lock.click();
        return "locked";
      }
      default: skip.add(id); return null;
    }
  };

  const STEP_NAME: Record<string, string> = { ask: "ask", duel: "duel", notice: "notice", discovery: "discovery", memory_prompt: "memory", gate: "gate", day_plan: "days", dining: "dining", checklist: "checklist", review: "review" };
  const started = Date.now();
  let lastProgress = Date.now();
  let firstReplySeen = false;

  // --- answer whatever the Director serves, in the order it serves it
  while (Date.now() - started < TOTAL_MS) {
    if (!firstReplySeen && (await page.locator('[data-card-type="message"]').count()) > 0) { firstReplySeen = true; mark("firstReply"); await shoot("first-reply"); }
    if (await finished()) break;

    const open = lane.locator(INTERACTIVE);
    let target: { card: Locator; type: string; id: string; slot: string | null } | null = null;
    for (let i = (await open.count()) - 1; i >= 0; i--) {
      const el = open.nth(i);
      const id = await el.getAttribute("data-card-id").catch(() => null);
      if (!id || skip.has(id)) continue;
      target = { card: page.locator(`[data-card-id="${id}"]`), type: (await el.getAttribute("data-card-type").catch(() => null)) ?? "", id, slot: await el.getAttribute("data-slot").catch(() => null) };
      break;
    }

    if (!target) {
      await sampleWaiting();
      const working = await page.locator('[data-testid="trip-bar"] [data-state="working"]').count();
      if (working > 0) lastProgress = Date.now();
      if (Date.now() - lastProgress > STALL_MS) { problem("stall", `nothing to answer and nobody working for ${Math.round(STALL_MS / 1000)}s`); await shoot("stalled"); break; }
      await page.waitForTimeout(1000);
      continue;
    }
    lastProgress = Date.now();

    // first sight of this card: note the milestone, let its photos arrive, look at it, record what it shows
    if (!seenCards.has(target.id)) {
      seenCards.add(target.id);
      const isStay = target.type === "options" && (target.slot ?? "").startsWith("stay");
      if (target.type === "ask") mark("ask");
      if (target.type === "options" && target.slot === "route") mark("routeOptions");
      if (target.type === "options" && target.slot === "flights") mark("flights");
      if (isStay) { mark("stays"); stayCards++; }
      if (target.type === "day_plan") mark("dayPlan");
      if (target.type === "review") mark("review");
      await target.card.scrollIntoViewIfNeeded().catch(() => {});
      if (isStay) await expect.poll(async () => target.card.locator("img").evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).complete)), { timeout: 12_000 }).toBe(true).catch(() => {});
      await page.waitForTimeout(isStay ? 900 : 500);
      const audit = await auditCard(target.card).catch((e: unknown) => ({ error: String(e) }));
      audits.push({ t: since(), id: target.id, ...audit });
      const a = audit as { imgs?: { loaded: boolean; viaProxy: boolean; src: string }[]; spills?: string[]; options?: { title: string; sources: number; freshness: string | null; rating: string | null; photo: string | null }[] };
      for (const img of a.imgs ?? []) {
        if (!img.loaded) problem(`${target.type} ${target.slot ?? ""}`, `broken image: ${img.src}`);
        else if (!img.viaProxy && !img.src.startsWith("data:")) problem(`${target.type} ${target.slot ?? ""}`, `image not served through /api/photo: ${img.src}`);
      }
      for (const s of a.spills ?? []) problem(`${target.type} ${target.slot ?? ""}`, `content spills its box: ${s}`);
      for (const o of a.options ?? []) {
        if (o.sources === 0) problem(`options ${target.slot ?? ""}`, `no sources reachable for "${o.title}"`);
        if ((target.slot === "flights" || isStay) && !o.freshness) problem(`options ${target.slot ?? ""}`, `no price freshness badge for "${o.title}"`);
        if (isStay && !o.rating) problem(`options ${target.slot ?? ""}`, `no rating shown for "${o.title}"`);
        if (isStay && o.photo !== "image") problem(`options ${target.slot ?? ""}`, `no real photo for "${o.title}" (showing the placeholder)`);
      }
      const name = target.type === "options" ? (target.slot === "route" ? "route" : target.slot === "flights" ? "flights" : `stay${stayCards}`) : (STEP_NAME[target.type] ?? target.type);
      const key = target.type === "options" || target.type === "day_plan" || target.type === "review" || target.type === "ask" || target.type === "dining" || target.type === "checklist";
      await shoot(name, { mobile: key });
      if (target.type === "options" && target.slot !== "route") {
        // sources are one tap away on every option
        const src = target.card.locator("[data-testid='sources'] summary").first();
        if ((await src.count()) > 0) { await src.click(); await page.waitForTimeout(250); await shoot(`${name}-sources`, { mobile: false }); await src.click(); }
      }
    }

    const tries = (attempts.get(target.id) ?? 0) + 1;
    attempts.set(target.id, tries);
    if (tries > 4) { problem(target.type, `gave up on card ${target.id} after ${tries - 1} attempts`); skip.add(target.id); continue; }

    let did: string | null;
    try {
      did = await handle(target.card, target.type, target.id, target.slot);
    } catch {
      await page.waitForTimeout(400); // the card moved on between looking and tapping (a refetch landed): look again
      continue;
    }
    if (did == null) continue;
    steps.push({ t: since(), card: `${target.type}${target.slot ? ` (${target.slot})` : ""}`, did });
    console.log(`  ${(since() / 1000).toFixed(1).padStart(6)}s  ${target.type}${target.slot ? ` (${target.slot})` : ""}: ${did}`);

    // the tap lands at once; the card stays answered once the engine confirms. A refusal must be readable.
    const refused = page.getByTestId("toasts").getByRole("alert");
    const settled = await expect.poll(async () => {
      if ((await refused.count()) > 0) return "refused";
      if (await finished()) return "ok";
      if ((await target.card.count()) === 0) return "ok";
      const state = await target.card.getAttribute("data-card-state").catch(() => null);
      if (state === "answered") return "ok";
      // a fix or a refine keeps the card open while it is reworked
      return did.startsWith("applied fix") ? "ok" : "waiting";
    }, { timeout: SETTLE_MS, intervals: [200, 400, 800] }).not.toBe("waiting").then(() => "done").catch(() => "timeout");
    if ((await refused.count()) > 0) {
      const text = ((await refused.first().innerText().catch(() => "")) ?? "").trim();
      refusals.push({ t: since(), where: `${target.type}${target.slot ? ` (${target.slot})` : ""}`, what: text });
      console.log(`  ${(since() / 1000).toFixed(1).padStart(6)}s  REFUSED: ${text}`);
      if (!text || /^(error|undefined|null|\[object)/i.test(text)) problem("toast", `the refusal is not readable: "${text}"`);
      await shoot("refused", { mobile: false });
      await page.waitForTimeout(6500); // let the toast leave before the next look
    } else if (settled === "timeout") {
      problem(target.type, `"${did}" did not settle within ${SETTLE_MS / 1000}s`);
    } else if (target.type !== "review") {
      // an answered card folds to a one-line summary
      await page.waitForTimeout(900);
      if ((await target.card.count()) > 0 && (await target.card.getAttribute("data-card-state").catch(() => null)) === "answered") {
        const h = (await target.card.boundingBox())?.height ?? 0;
        const expandable = target.type === "day_plan" || target.type === "dining" || target.type === "checklist";
        if ((await target.card.locator("[data-collapsed]").count()) === 0 && !expandable) problem(target.type, "answered but not collapsed to a summary");
        else if (h > 140) problem(target.type, `collapsed summary is ${Math.round(h)}px tall`);
      }
    }
  }

  // --- where the run ended
  const realtime = await studio.getAttribute("data-realtime").catch(() => null);
  const locked = await finished();
  const version = await studio.getAttribute("data-version").catch(() => null);
  if (locked) {
    mark("lock");
    await reveal.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1600);
    await shoot("reveal");
  } else {
    await shoot("ended-unlocked");
  }

  // the map: live tiles, pins where the places are
  const mapInfo = await page.evaluate(() => {
    const map = document.querySelector<HTMLElement>('[data-testid="map"]');
    const pins = Array.from(document.querySelectorAll<HTMLElement>("[data-pin]")).map((p) => ({ id: p.dataset.pin, role: p.dataset.role, label: p.getAttribute("title") }));
    const ids = pins.map((p) => p.id);
    return { mode: map?.dataset.map ?? null, pins: pins.length, duplicates: ids.filter((x, i) => ids.indexOf(x) !== i), roles: pins.reduce<Record<string, number>>((m, p) => { m[p.role ?? "?"] = (m[p.role ?? "?"] ?? 0) + 1; return m; }, {}) };
  });
  // a pin drawn more often than the view lists it is a UI bug (two layers); ids repeated in the view itself are data
  const listed = await fetchView().then((v) => ((v as { map?: { kind: string; id: string }[] }).map ?? []).filter((f) => f.kind === "pin").map((f) => f.id)).catch(() => [] as string[]);
  const drawn = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("[data-pin]")).map((p) => p.dataset.pin ?? ""));
  const times = (list: string[], id: string) => list.filter((x) => x === id).length;
  const twice = [...new Set(drawn)].filter((id) => times(drawn, id) > Math.max(1, times(listed, id)));
  if (twice.length > 0) problem("map", `pins drawn twice: ${twice.join(", ")}`);
  const repeated = [...new Set(listed)].filter((id) => times(listed, id) > 1);
  if (repeated.length > 0) problem("data", `the view lists the same pin id more than once: ${repeated.join(", ")}`);
  await page.getByTestId("map").first().screenshot({ path: path.join(SHOTS, `real-${label}-map.jpg`), type: "jpeg", quality: 86 });
  shots.push(path.join(SHOTS, `real-${label}-map.jpg`));

  // collapsed history: scroll the lane to the top and look at the folded cards
  await lane.evaluate((el) => { el.scrollTop = 0; });
  await page.waitForTimeout(500);
  await shoot("history-top");

  const view = await fetchView();
  writeFileSync(path.join(RESULTS, `real-${label}-view.json`), JSON.stringify(view, null, 1));

  if (locked) {
    await lane.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await reveal.getByTestId("open-dossier").click();
    await page.waitForURL(new RegExp(`/trips/${tripId}/dossier`), { timeout: 30_000 });
    await expect(page.getByTestId("dossier-title")).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
    await page.waitForTimeout(1500);
    await shoot("dossier");
    const stays = page.getByRole("tab", { name: "Stays & flights" });
    if ((await stays.count()) > 0) { await stays.click(); await page.waitForTimeout(1200); await shoot("dossier-stays"); }
    const token = (view as { trip?: { shareToken?: string | null } }).trip?.shareToken;
    if (token) {
      await page.goto(`/share/${token}`);
      await expect(page.getByTestId("share-title")).toBeVisible({ timeout: 30_000 });
      await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
      await page.waitForTimeout(1200);
      await shoot("share");
    }
  }

  // --- the record
  const sec = (ms: number | undefined) => (ms == null ? null : Math.round(ms / 100) / 10);
  const order: Milestone[] = ["firstReply", "ask", "routeOptions", "flights", "stays", "dayPlan", "review", "lock"];
  const timings = Object.fromEntries(order.map((m) => [m, sec(milestones[m])]));
  const summary = {
    label, prompt, tripId, baseURL, locked, version, resumed: Boolean(resume), realtime,
    timings, steps: steps.map((s) => ({ t: sec(s.t), card: s.card, did: s.did })),
    waits: waits.map((w) => ({ t: sec(w.t), text: w.text })),
    refusals: refusals.map((r) => ({ t: sec(r.t), where: r.where, what: r.what })),
    problems: problems.map((p) => ({ t: sec(p.t), where: p.where, what: p.what })),
    map: mapInfo, audits, failedRequests: [...new Set(failedRequests)].slice(0, 40), consoleErrors: errors().slice(0, 30), screenshots: shots,
  };
  writeFileSync(path.join(RESULTS, `real-${label}.json`), JSON.stringify(summary, null, 2));
  console.log(`real journey [${label}] trip ${tripId}: ${locked ? "LOCKED" : "NOT LOCKED"} · ${order.map((m) => `${m} ${timings[m] ?? "—"}s`).join(" · ")}`);
  for (const p of summary.problems) console.log(`  problem @${p.t}s [${p.where}] ${p.what}`);
  test.info().annotations.push({ type: "timings", description: JSON.stringify(timings) });

  expect(firstReplySeen, "the engine never replied: is the worker running in real mode?").toBe(true);
  expect(locked, `the plan did not reach lock (see e2e/real-runs/real-${label}.json)`).toBe(true);
  expect(summary.problems.filter((p) => /dead screen|drawn twice|broken image|overflows horizontally/.test(p.what)), "UI problems during the run").toEqual([]);
}

test.describe("journey (real agents)", () => {
  test.skip(process.env.E2E_REAL !== "1", "costs real money: set E2E_REAL=1 to run");
  test.describe.configure({ mode: "serial" });

  for (const r of RUNS) {
    test(`real: ${r.prompt}`, async ({ page, baseURL }) => {
      test.setTimeout(TOTAL_MS + 4 * 60_000);
      await run({ page, baseURL: baseURL as string, label: r.label, prompt: r.prompt });
    });
  }
});
