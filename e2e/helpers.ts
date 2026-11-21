import { expect, type Locator, type Page, type Request } from "@playwright/test";

export const CARD_TYPES = [
  "user_message", "message", "ask", "duel", "options", "notice", "discovery", "day_plan", "dining", "checklist", "memory_prompt", "gate", "review", "reveal",
  "vibe_board", "debrief",
] as const;

/** Card types the default fixture does not carry, and the fixture scenario that shows each. */
export const CARD_SCENARIO: Partial<Record<(typeof CARD_TYPES)[number], string>> = { vibe_board: "scenario=vibe", debrief: "scenario=after" };

/** Runs `trigger` and returns the JSON body of the next POST to a path matching `path` (an upload, a monitor check). */
export async function postFrom(page: Page, path: RegExp, trigger: () => Promise<unknown>): Promise<Request> {
  const [request] = await Promise.all([page.waitForRequest((r) => r.method() === "POST" && path.test(new URL(r.url()).pathname)), trigger()]);
  return request;
}

/** Nothing may make the page itself scroll sideways (for pages that are not the Studio). */
export async function expectPageFits(page: Page): Promise<void> {
  const { doc, vw } = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: window.innerWidth }));
  expect(doc, "document is wider than the viewport").toBeLessThanOrEqual(vw);
}

export const card = (page: Page, id: string): Locator => page.locator(`[data-card-id="${id}"]`);

const isAction = (r: Request) => /\/api\/(dev\/actions|trips\/[^/]+\/actions)$/.test(new URL(r.url()).pathname) && r.method() === "POST";

/** Runs `trigger` and returns the JSON body of the action POST it causes. */
export async function actionFrom(page: Page, trigger: () => Promise<unknown>): Promise<Record<string, unknown>> {
  const [request] = await Promise.all([page.waitForRequest(isAction), trigger()]);
  return request.postDataJSON() as Record<string, unknown>;
}

/** Collects console errors and uncaught exceptions; call the returned function to read them. */
export function watchConsole(page: Page, ignore: RegExp[] = []): () => string[] {
  const errors: string[] = [];
  const keep = (text: string) => { if (!ignore.some((re) => re.test(text))) errors.push(text); };
  page.on("console", (m) => { if (m.type() === "error") keep(m.text()); });
  page.on("pageerror", (e) => keep(`uncaught: ${e.message}`));
  return () => errors;
}

export async function openFixture(page: Page, query = ""): Promise<void> {
  await page.goto(`/dev/studio?map=static${query ? `&${query}` : ""}`);
  // server-rendered markup is visible before React is listening: wait until taps will land
  await expect(page.locator('[data-testid="studio"][data-hydrated="true"]')).toBeVisible();
}

/** Nothing may stick out past the right edge of the viewport. */
export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const result = await page.evaluate(() => {
    const vw = window.innerWidth;
    const doc = document.documentElement.scrollWidth;
    const wide: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-card-id], [data-testid='trip-bar'], [data-testid='composer'], [data-testid='map']"))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5)) wide.push(`${el.dataset.cardId ?? el.dataset.testid}: ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    return { vw, doc, wide };
  });
  expect(result.doc, "document is wider than the viewport").toBeLessThanOrEqual(result.vw);
  expect(result.wide, "elements overflow the viewport").toEqual([]);
}
