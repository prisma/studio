/**
 * Real-browser check that a fresh SQL view opens without a lint error.
 *
 * A new SQL tab used to open prefilled with the incomplete `select * from `,
 * which the SQL linter flags as soon as it runs, so the editor showed a red
 * marker before the user typed anything. A fresh tab now opens empty with a
 * placeholder.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

// The linter waits 500 ms after the last change, then asks the database.
const LINT_SETTLE_MS = 2_500;
const LINT_TIMEOUT_MS = 15_000;

const LINT_ERROR_SELECTOR = ".cm-lintRange-error, .cm-lint-marker-error";

let browser: Browser;
let demo: RunningDemo | undefined;
let url = process.env.STUDIO_E2E_URL ?? "";
let page: Page | undefined;

beforeAll(async () => {
  if (!url) {
    demo = await startDemo();
    url = demo.url;
  }
  browser = await chromium.launch();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});

afterAll(async () => {
  await browser?.close();
  demo?.stop();
});

async function openFreshSqlView(): Promise<Page> {
  // A new context has empty localStorage, so there is no saved SQL draft.
  const context = await browser.newContext({
    viewport: { height: 900, width: 1440 },
  });
  const nextPage = await context.newPage();
  page = nextPage;
  await nextPage.goto(`${url}/#view=sql`);
  await nextPage.locator(".cm-content").waitFor();
  return nextPage;
}

describe("a fresh SQL tab", () => {
  it("opens empty with a placeholder and no lint error", async () => {
    const sqlPage = await openFreshSqlView();
    const editor = sqlPage.locator(".cm-content");

    await sqlPage.waitForTimeout(LINT_SETTLE_MS);

    expect(await sqlPage.locator(LINT_ERROR_SELECTOR).count()).toBe(0);

    // CodeMirror only shows the placeholder while the document is empty.
    expect(await sqlPage.locator(".cm-line").count()).toBe(1);
    expect(await sqlPage.locator(".cm-placeholder").count()).toBe(1);
    expect(await sqlPage.locator(".cm-placeholder").innerText()).toBe(
      "Write SQL...",
    );

    // The editor still has focus, so the user can start typing right away.
    expect(
      await editor.evaluate((element) =>
        element.contains(document.activeElement),
      ),
    ).toBe(true);
  });

  it("still flags an incomplete query once the user types one", async () => {
    // Shows the linter is live in this demo, so the check above is not
    // passing only because linting never ran.
    const sqlPage = await openFreshSqlView();

    await sqlPage.keyboard.type("select * from ");

    await sqlPage
      .locator(LINT_ERROR_SELECTOR)
      .first()
      .waitFor({ timeout: LINT_TIMEOUT_MS });
  });
});
