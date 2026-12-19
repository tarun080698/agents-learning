import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { actionFrom, card, openFixture, watchConsole } from "./helpers";

/** Accessibility of the fixture Studio: keyboard-only use, focus, announcements, motion, contrast and touch targets. */

/** Presses Tab until the focused element's accessible name matches, or fails after `max` presses. */
async function tabTo(page: Page, name: RegExp, max = 14): Promise<void> {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const label = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el ? (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() : "";
    });
    if (name.test(label)) return;
  }
  throw new Error(`Tab never reached ${name}`);
}

/** The first Tab lands on the skip link; Enter moves focus to the step that needs an answer. */
async function skipToCurrent(page: Page, cardId: string): Promise<void> {
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("skip-link")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(`#card-${cardId}`)).toBeFocused();
}

test.describe("keyboard only", () => {
  let errors: () => string[];
  test.beforeEach(async ({ page, isMobile }) => {
    test.skip(isMobile, "keyboard use is a desktop concern");
    errors = watchConsole(page);
  });
  test.afterEach(async ({ isMobile }) => { if (!isMobile) expect(errors(), "console errors").toEqual([]); });

  test("the whole fixture journey can be answered without a mouse", async ({ page }) => {
    // ask: Tab to a chip in each question, Enter
    await openFixture(page, "until=c-ask");
    await skipToCurrent(page, "c-ask");
    await tabTo(page, /^Feb$/);
    await page.keyboard.press("Enter");
    await tabTo(page, /^Balanced$/);
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toEqual({ type: "answer", cardId: "c-ask", answers: { dates: "2027-02", pace: "moderate" } });

    // notice: the first control in the card
    await openFixture(page, "until=c-notice");
    await skipToCurrent(page, "c-notice");
    await page.keyboard.press("Tab");
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toMatchObject({ type: "notice_choice", cardId: "c-notice" });

    // duel: A / B, then U takes it back
    await openFixture(page, "until=c-duel");
    expect(await actionFrom(page, () => page.keyboard.press("a"))).toEqual({ type: "duel_pick", cardId: "c-duel", choice: "a" });
    expect(await actionFrom(page, () => page.keyboard.press("u"))).toEqual({ type: "undo" });

    // options: 1 / 2 / 3 choose, Enter takes the pick
    await openFixture(page, "until=c-route");
    expect(await actionFrom(page, () => page.keyboard.press("1"))).toMatchObject({ type: "choose", slotId: "route" });
    await openFixture(page, "until=c-flights");
    expect(await actionFrom(page, () => page.keyboard.press("3"))).toMatchObject({ type: "choose", slotId: "flights" });
    await openFixture(page, "until=c-stay");
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toEqual({ type: "choose", slotId: "stay:hoi-an", optionId: "st-riverside" });

    // discovery: Y adds it
    await openFixture(page, "until=c-discovery");
    expect(await actionFrom(page, () => page.keyboard.press("y"))).toEqual({ type: "discovery", cardId: "c-discovery", accept: true });

    // memory prompt and gate: plain buttons, reached from the skip link
    await openFixture(page, "until=c-memory");
    await skipToCurrent(page, "c-memory");
    await page.keyboard.press("Tab");
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toMatchObject({ type: "memory_answer", cardId: "c-memory" });
    await openFixture(page, "until=c-gate");
    await skipToCurrent(page, "c-gate");
    await page.keyboard.press("Tab");
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toMatchObject({ type: "gate", cardId: "c-gate" });

    // day plan, dining, checklist: Enter accepts as shown
    for (const id of ["c-days", "c-dining", "c-checklist"]) {
      await openFixture(page, `until=${id}`);
      expect(await actionFrom(page, () => page.keyboard.press("Enter")), id).toEqual({ type: "accept", cardId: id });
    }

    // review: Enter locks
    await openFixture(page, "until=c-review");
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toEqual({ type: "lock" });
  });

  test("the cards around the plan can be answered without a mouse: vibe board, debrief, bookings", async ({ page }) => {
    // vibe board: every photo is a toggle button; Space picks, Enter on the send button answers
    await openFixture(page, "scenario=vibe&until=c-vibe");
    await skipToCurrent(page, "c-vibe");
    await page.keyboard.press("Tab");
    await expect(page.locator('[data-testid="vibe-tile"][data-id="v-lanterns"]')).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(page.locator('[data-testid="vibe-tile"][data-id="v-street"]')).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-testid="vibe-tile"][aria-pressed="true"]')).toHaveCount(2);
    await tabTo(page, /^That's my vibe$/);
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toEqual({ type: "vibe_pick", cardId: "c-vibe", picks: ["v-lanterns", "v-street"] });

    // debrief: chips, a text field, chips, send
    await openFixture(page, "scenario=after&until=c-debrief");
    await skipToCurrent(page, "c-debrief");
    await tabTo(page, /^Cooking class with a market visit$/);
    await page.keyboard.press("Enter");
    await tabTo(page, /^Too crowded$/);
    await page.keyboard.press("Space");
    await tabTo(page, /^Anything else that did not work$/);
    await page.keyboard.type("Too many transfers");
    await tabTo(page, /^About right$/);
    await page.keyboard.press("Enter");
    await tabTo(page, /^Send$/);
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toEqual({ type: "debrief_answer", cardId: "c-debrief", bestId: "d2-4", issues: ["crowds"], pace: "right", note: "Too many transfers" });

    // bookings: open the list from the reveal card, mark an item as booked, close with Escape
    await openFixture(page, "state=done");
    await page.getByTestId("attach-confirmation").focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Your bookings" });
    await expect(sheet).toBeVisible();
    await tabTo(page, /^Mark as booked$/, 8);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("booking-code")).toBeVisible();
    await tabTo(page, /^$/, 2); // the code field (no text of its own)
    await page.keyboard.type("ZX8K2P");
    expect(await actionFrom(page, () => page.keyboard.press("Enter"))).toEqual({ type: "booking_mark", slotId: "flights", code: "ZX8K2P" });
    await expect(sheet.locator('[data-testid="bookable"][data-slot="flights"]')).toHaveAttribute("data-booked", "true");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page.getByTestId("attach-confirmation")).toBeFocused(); // focus returns to where the list was opened
  });

  test("after a keyboard answer, focus moves to the next step instead of falling back to the top", async ({ page }) => {
    await openFixture(page, "until=c-route");
    await page.keyboard.press("2"); // answers the route card; the duel above it is the step still open
    await expect(page.locator("#card-c-duel")).toBeFocused();
  });

  test("Escape closes whatever is open", async ({ page }) => {
    await openFixture(page);
    // trip details
    await page.getByTestId("trip-details-open").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: /Trip details/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: /Trip details/ })).toBeHidden();

    // an assumption editor inside the ask card
    await card(page, "c-ask").locator('[data-assumption="origin"]').focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("assumption-editor")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("assumption-editor")).toBeHidden();

    // the "why not?" form on an option
    await card(page, "c-route").locator('[data-reject="route-north"]').focus();
    await page.keyboard.press("Enter");
    await expect(card(page, "c-route").getByRole("textbox", { name: /Reason/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(card(page, "c-route").getByRole("textbox", { name: /Reason/ })).toBeHidden();
  });

  test("the crew strip is one tab stop; arrows move along it", async ({ page }) => {
    await openFixture(page);
    const crew = page.getByRole("list", { name: /^Crew/ });
    await expect(crew.locator('button[tabindex="0"]')).toHaveCount(1);
    await crew.locator('button[tabindex="0"]').focus();
    await expect(page.getByTestId("crew-popover")).toBeVisible();
    const first = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    await page.keyboard.press("ArrowRight");
    const second = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    expect(second).not.toBe(first);
    await page.keyboard.press("Tab"); // leaves the strip in one step
    expect(await page.evaluate(() => document.activeElement?.closest('[aria-label^="Crew"]') != null)).toBe(false);
  });

  test("focus is always visible", async ({ page }) => {
    await openFixture(page, "until=c-stay");
    const missing: string[] = [];
    for (let i = 0; i < 45; i++) {
      await page.keyboard.press("Tab");
      const state = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const ring = (node: Element | null): boolean => {
          if (!node) return false;
          const cs = getComputedStyle(node);
          return cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2;
        };
        // a field may show its ring on the box that frames it
        const ok = ring(el) || ((el.tagName === "TEXTAREA" || el.tagName === "INPUT") && ring(el.parentElement));
        return { ok, name: (el.getAttribute("aria-label") ?? el.textContent ?? el.tagName).trim().slice(0, 40) };
      });
      if (state && !state.ok) missing.push(state.name);
    }
    expect(missing, "focused elements without a visible focus ring").toEqual([]);
  });
});

test.describe("announcements and motion", () => {
  test("agent progress is announced politely, gates assertively, and the lane is a log", async ({ page }) => {
    await openFixture(page);
    const live = page.getByTestId("crew-live");
    await expect(live).toHaveAttribute("aria-live", "polite");
    await expect(live).toContainText("Food Scout");
    await expect(page.getByRole("log", { name: "Conversation" })).toBeAttached();
    await expect(page.getByRole("main")).toBeAttached();
    await expect(card(page, "c-gate").locator('[aria-live="assertive"]')).toBeAttached();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  });

  test("reduced motion is honoured", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openFixture(page);
    // every running CSS animation and transition collapses to (almost) nothing
    const motion = await page.evaluate(() => {
      const pulse = document.querySelector(".pulse-ring");
      const anims = document.getAnimations().map((a) => Number((a.effect?.getTiming().duration as number | undefined) ?? 0));
      const button = document.querySelector("[data-testid='composer'] button");
      return {
        pulse: pulse ? { duration: parseFloat(getComputedStyle(pulse, "::after").animationDuration), count: getComputedStyle(pulse, "::after").animationIterationCount } : null,
        longestMs: anims.length ? Math.max(...anims) : 0,
        transition: button ? parseFloat(getComputedStyle(button).transitionDuration) : 0,
        prefers: matchMedia("(prefers-reduced-motion: reduce)").matches,
      };
    });
    expect(motion.prefers).toBe(true);
    expect(motion.pulse, "a working crew member is on screen").not.toBeNull();
    expect(motion.pulse?.duration ?? 1).toBeLessThan(0.001);
    expect(motion.pulse?.count).toBe("1");
    expect(motion.longestMs, "longest running animation, ms").toBeLessThan(1);
    expect(motion.transition).toBeLessThan(0.001);

    // script-driven scrolling follows suit: jumping to a slot lands at once instead of gliding
    const lane = page.getByTestId("lane");
    await lane.evaluate((el) => { el.scrollTop = 0; });
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-slot-chip="days"], [data-testid="open-board"]')?.click());
    const chip = page.locator('[data-slot-chip="days"]').last();
    if (!(await chip.isVisible())) await chip.waitFor();
    await chip.click();
    await page.waitForTimeout(120); // a smooth scroll would still be near the top at this point
    expect(await lane.evaluate((el) => el.scrollTop)).toBeGreaterThan(400);
  });
});

/** WCAG relative luminance contrast between two CSS colours, resolved by the browser. */
async function contrast(page: Page, fg: string, bg: string): Promise<number> {
  return page.evaluate(([f, b]) => {
    const rgb = (value: string): [number, number, number] => {
      const el = document.createElement("span");
      el.style.color = `var(${value})`;
      document.body.appendChild(el);
      const m = getComputedStyle(el).color.match(/[\d.]+/g) ?? ["0", "0", "0"];
      el.remove();
      return [Number(m[0]), Number(m[1]), Number(m[2])];
    };
    const lum = (c: [number, number, number]) => {
      const [r, g, bl] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    };
    const a = lum(rgb(f as string));
    const z = lum(rgb(b as string));
    return (Math.max(a, z) + 0.05) / (Math.min(a, z) + 0.05);
  }, [fg, bg]);
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`contrast (${scheme})`, () => {
    test.use({ colorScheme: scheme });
    test("text tokens meet 4.5:1 on every surface they sit on", async ({ page }) => {
      await page.goto("/login");
      const pairs: [string, string][] = [];
      for (const text of ["--ink", "--ink-2", "--ink-3"]) for (const surface of ["--paper", "--surface", "--sunken"]) pairs.push([text, surface]);
      pairs.push(["--accent-ink", "--accent"], ["--ok", "--ok-soft"], ["--warn", "--warn-soft"], ["--bad", "--bad-soft"], ["--info", "--info-soft"], ["--accent-deep", "--accent-soft"], ["--paper", "--ink"]);
      for (let d = 0; d < 7; d++) pairs.push(["--day-ink", `--d${d}`]);
      const low: string[] = [];
      for (const [fg, bg] of pairs) {
        const ratio = await contrast(page, fg, bg);
        if (ratio < 4.5) low.push(`${fg} on ${bg}: ${ratio.toFixed(2)}`);
      }
      expect(low).toEqual([]);
    });
  });
}

test.describe("touch targets", () => {
  test.beforeEach(({ isMobile }) => { test.skip(!isMobile, "measured at phone width"); });
  for (const path of ["/dev/studio?map=static", "/dev/studio?map=static&state=done", "/dev/studio?map=static&scenario=after", "/dev/studio?map=static&scenario=vibe", "/dev/studio?map=static&scenario=mismatch", "/dev/studio?map=static&scenario=archived", "/dev/studio?map=static&trip=boston&stage=ask", "/dev/studio?map=static&trip=boston&stage=plan", "/dev/studio?map=static&trip=boston&stage=done", "/dev/studio?map=static&trip=goa", "/dev/dossier?map=static&trip=boston", "/dev/dossier?map=static", "/dev/dossier?map=static&tab=stays", "/dev/dossier?map=static&tab=booking", "/dev/dossier?map=static&tab=updates", "/dev/share?map=static", "/", "/login"]) {
    test(`every control is at least 44 by 44 px: ${path}`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const small = await page.evaluate(() => {
        const shown = (el: Element): boolean => {
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) return false;
          for (let p: Element | null = el; p; p = p.parentElement) {
            const cs = getComputedStyle(p);
            if (cs.display === "none" || cs.visibility === "hidden" || p.hasAttribute("inert") || p.getAttribute("aria-hidden") === "true") return false;
          }
          return true;
        };
        const out: string[] = [];
        for (const el of Array.from(document.querySelectorAll("button, a[href], summary, [role=tab], [role=radio], input[type=checkbox]"))) {
          if (!shown(el)) continue;
          const r = el.getBoundingClientRect();
          let w = r.width;
          let h = r.height;
          // a wrapping label, or an invisible ::after hit area, counts as the target
          const label = el.closest("label");
          if (label) { const lr = label.getBoundingClientRect(); w = Math.max(w, lr.width); h = Math.max(h, lr.height); }
          const after = getComputedStyle(el, "::after");
          if (after.content !== "none" && after.position === "absolute") { w = Math.max(w, parseFloat(after.width) || 0); h = Math.max(h, parseFloat(after.height) || 0); }
          const inlineLink = el.tagName === "A" && getComputedStyle(el).display === "inline"; // links inside a sentence are exempt (WCAG 2.5.8)
          if (!inlineLink && (w < 43.5 || h < 43.5)) out.push(`${(el.getAttribute("aria-label") ?? el.textContent ?? el.tagName).trim().slice(0, 30)} ${Math.round(w)}x${Math.round(h)}`);
        }
        return [...new Set(out)];
      });
      expect(small).toEqual([]);
    });
  }
});

/* ------------------------------------------------------------------ the social layer (fixtures, no session needed) */

/** Fixture pages of the social layer, the share kit and Trip Wrapped: none of them needs a worker or a model. */
const SOCIAL_FIXTURES = [
  "/dev/social", "/dev/social?signed=0", "/dev/social?view=empty", "/dev/social?view=trip", "/dev/social?view=trip&signed=0", "/dev/social?view=self",
  "/dev/social?view=profile", "/dev/social?view=me", "/dev/social?view=composer", "/dev/social?view=composer-live", "/dev/social?view=notifications",
  "/dev/social?view=notifications-empty", "/dev/social?view=group-studio", "/dev/social?view=group-member", "/dev/social?view=join",
  "/dev/social?view=join&signed=0", "/dev/social?view=join-closed", "/dev/social?view=join-missing",
  "/dev/share-kit", "/dev/share-kit?trip=long&open=0", "/dev/wrapped", "/dev/wrapped?case=empty",
];

test.describe("social layer: keyboard", () => {
  test.beforeEach(({ isMobile }) => { test.skip(isMobile, "keyboard use is a desktop concern"); });

  /** Opens a sheet from `trigger` with Enter, checks it is a named dialog, closes it with Escape, and expects focus back. */
  async function sheetRoundTrip(page: Page, trigger: string, name: RegExp): Promise<void> {
    const button = page.locator(trigger).first();
    await button.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[role=dialog]") != null), { message: "focus moves into the sheet" }).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
  }

  test("sheets open from the keyboard, close with Escape and hand focus back", async ({ page }) => {
    await page.goto("/dev/social?view=trip");
    await expect(page.getByTestId("copy-cta")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await sheetRoundTrip(page, '[data-testid="copy-cta"]', /Make it yours/);
    await sheetRoundTrip(page, '[data-testid="twin-open"]', /Find a cheaper twin/); // opening it never starts a trip
    await page.goto("/dev/social?view=group-studio");
    await page.waitForLoadState("networkidle");
    await sheetRoundTrip(page, '[data-testid="plan-together"]', /Plan together/);
    await page.goto("/dev/social?view=group-member");
    await page.waitForLoadState("networkidle");
    await sheetRoundTrip(page, '[data-testid="leave-trip"]', /Leave this trip/);
  });

  test("vote buttons are toggles a screen reader can hear", async ({ page }) => {
    await page.goto("/dev/social?view=group-member");
    await page.waitForLoadState("networkidle");
    const vote = page.getByRole("button", { name: /^Vote/ }).first();
    await expect(vote).toHaveAttribute("aria-pressed", /true|false/);
  });
});

test.describe("social layer: names, motion and fit", () => {
  for (const path of SOCIAL_FIXTURES) {
    test(`every control has a name and nothing scrolls sideways: ${path}`, async ({ page }) => {
      // fixtures run without a session, so the bell and saved-trip calls answer 401: only real errors count
      const errors = watchConsole(page, [/Failed to load resource/]);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const report = await page.evaluate(() => {
        const unnamed: string[] = [];
        for (const el of Array.from(document.querySelectorAll<HTMLElement>("button, a[href], [role=button], [role=switch], [role=tab]"))) {
          if (el.closest("[aria-hidden=true], [inert]") || el.getAttribute("tabindex") === "-1") continue;
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) continue;
          const labelled = el.getAttribute("aria-labelledby")?.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ") ?? "";
          const name = (el.getAttribute("aria-label") ?? "") || labelled || el.innerText || el.getAttribute("title") || el.querySelector("img[alt]")?.getAttribute("alt") || "";
          if (!name.trim()) unnamed.push(el.outerHTML.slice(0, 90));
        }
        const longest = document.getAnimations().map((a) => Number((a.effect?.getTiming().duration as number | undefined) ?? 0) + Number(a.effect?.getTiming().delay ?? 0));
        return { unnamed, doc: document.documentElement.scrollWidth, vw: window.innerWidth, longestMs: longest.length ? Math.max(...longest) : 0 };
      });
      expect(report.unnamed, "controls without an accessible name").toEqual([]);
      expect(report.doc, "document is wider than the viewport").toBeLessThanOrEqual(report.vw);
      expect(report.longestMs, "with reduced motion nothing animates for long").toBeLessThan(1);
      expect(errors(), "console errors (hydration, uncaught)").toEqual([]);
    });
  }
});

test.describe("social layer: touch targets", () => {
  test.beforeEach(({ isMobile }) => { test.skip(!isMobile, "measured at phone width"); });
  for (const path of SOCIAL_FIXTURES) {
    test(`every control is at least 44 by 44 px: ${path}`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await smallTargets(page)).toEqual([]);
    });
  }
});

/** Controls smaller than 44 by 44 px that are shown, counting a wrapping label or an invisible ::after hit area. */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const shown = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      for (let p: Element | null = el; p; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.display === "none" || cs.visibility === "hidden" || p.hasAttribute("inert") || p.getAttribute("aria-hidden") === "true") return false;
      }
      return true;
    };
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll("button, a[href], summary, [role=tab], [role=radio], [role=switch], input[type=checkbox]"))) {
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      let w = r.width;
      let h = r.height;
      const label = el.closest("label");
      if (label) { const lr = label.getBoundingClientRect(); w = Math.max(w, lr.width); h = Math.max(h, lr.height); }
      const after = getComputedStyle(el, "::after");
      if (after.content !== "none" && after.position === "absolute") { w = Math.max(w, parseFloat(after.width) || 0); h = Math.max(h, parseFloat(after.height) || 0); }
      const inlineLink = el.tagName === "A" && getComputedStyle(el).display === "inline";
      if (!inlineLink && (w < 43.5 || h < 43.5)) out.push(`${(el.getAttribute("aria-label") ?? el.textContent ?? el.tagName).trim().slice(0, 30)} ${Math.round(w)}x${Math.round(h)}`);
    }
    return [...new Set(out)];
  });
}

/* ------------------------------------------------------------------ axe on every social page */

/** Runs axe (WCAG 2.0 to 2.2 A and AA, plus its best-practice rules) on what is on screen and returns one line per rule that fails. */
async function axeViolations(page: Page, scope?: string): Promise<string[]> {
  let builder = new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .exclude("nextjs-portal"); // the dev overlay, not the app
  if (scope) builder = builder.include(scope);
  const { violations } = await builder.analyze();
  return violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s), e.g. ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

/** Waits for the page to be quiet (hydrated, images placed) before it is scanned. */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  // motion (the JS animation library) fades things with inline styles, which getAnimations() does not list
  await page.waitForFunction(() => ![...document.querySelectorAll<HTMLElement>("[style*='opacity']")].some((el) => { const o = parseFloat(el.style.opacity); return o > 0 && o < 1; }), null, { timeout: 3_000 }).catch(() => undefined); // some pages keep a fixed partial opacity on purpose
  await page.evaluate(async () => {
    await document.fonts.ready;
    // a sheet that is still fading in has half-mixed colours: wait out every animation that ends
    await Promise.all(document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished.catch(() => undefined)));
  });
}

const AXE_FIXTURES = [
  "/dev/social", "/dev/social?signed=0", "/dev/social?view=empty", "/dev/social?view=trip", "/dev/social?view=trip&signed=0", "/dev/social?view=self",
  "/dev/social?view=profile", "/dev/social?view=profile&signed=0", "/dev/social?view=me", "/dev/social?view=composer", "/dev/social?view=composer-live",
  "/dev/social?view=notifications", "/dev/social?view=notifications-empty", "/dev/social?view=join", "/dev/social?view=join&signed=0", "/dev/social?view=join-closed",
  "/dev/social?view=join-missing", "/dev/social?view=reports", "/dev/social?view=reports-empty", "/dev/share-kit", "/dev/share-kit?trip=long&open=0", "/dev/wrapped", "/dev/wrapped?case=empty",
  "/dev/wrapped?case=big", "/dev/wrapped?case=road", "/dev/wrapped?case=lonely", "/dev/wrapped?case=stars", "/dev/wrapped?state=error", "/dev/wrapped?state=loading", "/dev/dossier?map=static", "/dev/dossier?map=static&tab=booking",
  "/dev/dossier?map=static&tab=updates",
];

test.describe("axe: fixture pages", () => {
  for (const path of AXE_FIXTURES) {
    test(`no violations on ${path}`, async ({ page }) => {
      await page.goto(path);
      await settle(page);
      expect(await axeViolations(page)).toEqual([]);
    });
  }

  test("axe: the Copy sheet and the twin sheet, open", async ({ page }) => {
    await page.goto("/dev/social?view=trip");
    await settle(page);
    for (const [trigger, name] of [["copy-cta", /Make it yours/], ["twin-open", /Find a cheaper twin/]] as const) {
      await page.getByTestId(trigger).first().click();
      await expect(page.getByRole("dialog", { name })).toBeVisible();
      await settle(page);
      expect(await axeViolations(page, "[role=dialog]"), `${trigger} sheet`).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name })).toBeHidden();
    }
  });

  test("axe: every Trip Wrapped slide", async ({ page }) => {
    await page.goto("/dev/wrapped");
    await settle(page);
    const canvas = page.getByTestId("wrapped-canvas");
    await page.getByTestId("wrapped-pause").click(); // a still slide, so the scan is of one thing
    const seen: string[] = [];
    for (let i = 0; i < 20; i++) {
      seen.push((await canvas.getAttribute("data-slide")) ?? "");
      await settle(page); // the page colour eases from one slide's tone to the next
      expect(await axeViolations(page), `slide ${seen[seen.length - 1]}`).toEqual([]);
      const next = page.getByRole("button", { name: "Next slide" });
      if (!(await next.isVisible())) break;
      await next.click();
      await expect(canvas).not.toHaveAttribute("data-slide", seen[seen.length - 1] ?? "");
    }
    expect(seen.length, "walked through the slides").toBeGreaterThan(3);
  });

  test("axe: the share kit sheet, open", async ({ page }) => {
    await page.goto("/dev/share-kit");
    await settle(page);
    await expect(page.getByRole("dialog")).toBeVisible();
    await settle(page);
    expect(await axeViolations(page, "[role=dialog]")).toEqual([]);
  });
});

async function signIn(page: Page, email = "test@trip.local", password = "trip-test-1234"): Promise<void> {
  await page.goto("/login");
  await expect(page.getByTestId("login-submit")).toBeEnabled();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByTestId("login-submit").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

/** Real pages on the local stack: they read the seeded database and write nothing. One sign-in, one pass over every page. */
test.describe("axe: real pages, signed in", () => {
  test("no violations on any social page", async ({ request, page }) => {
    // the dev server compiles a page the first time it is asked for, and may be busy: give the whole pass room
    test.setTimeout(480_000);
    const health = await request.get("/sb/auth/v1/health").catch(() => null);
    test.skip(!health || health.status() !== 200, "local Supabase is not running");
    // photos come from a provider that is not under test
    await page.route("**/api/photo**", (route) => route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") }));
    await signIn(page);

    // one share token and one trip id from the seeded data
    const feed = (await (await page.request.get("/api/feed?tab=for_you", { timeout: 60_000 })).json()) as { items: { shareToken: string; author: { handle: string } }[] };
    const trips = (await (await page.request.get("/api/trips", { timeout: 60_000 })).json()) as { trips: { id: string; status: string }[] };
    const first = feed.items[0];
    const trip = trips.trips.find((t) => t.status === "ready") ?? trips.trips[0];
    if (!first || !trip) throw new Error("the seeded database has no shared trip or no trip");

    const paths = [
      "/timeline", "/timeline?tab=popular", `/u/${first.author.handle}`, "/u/test", `/share/${first.shareToken}`, `/trips/${trip.id}/post`, "/notifications", "/from/JFK", "/to/vietnam",
      "/wrapped", "/join/not-a-real-invite", "/admin/reports", `/trips/${trip.id}/dossier`,
    ];
    const found: string[] = [];
    for (const path of paths) {
      await page.goto(path, { timeout: 90_000 });
      await settle(page);
      for (const line of await axeViolations(page)) found.push(`${path.replace(first.shareToken, "<token>").replace(trip.id, "<trip>")}  ${line}`);
    }
    expect(found, "axe violations by page").toEqual([]);
  });
});
