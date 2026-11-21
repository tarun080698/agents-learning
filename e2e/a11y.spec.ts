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
