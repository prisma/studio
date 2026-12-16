/**
 * Real-browser check that a fresh SQL view opens without a lint error.
 *
 * A new SQL tab used to open prefilled with the incomplete `select * from `,
 * which the SQL linter flags as soon as it runs, so the editor showed a red
 * marker before the user typed anything. A fresh tab now opens empty with a
 * placeholder.
 *
 * This runs against the Postgres demo and the SQLite demo, starting each on a
 * free port. Set STUDIO_E2E_URL and STUDIO_SQLITE_E2E_URL to run against demos
 * that are already running instead, for example ones built from `main`.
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

const DATABASES = [
  { envUrl: process.env.STUDIO_E2E_URL, name: "Postgres", script: "demo:ppg" },
  {
    envUrl: process.env.STUDIO_SQLITE_E2E_URL,
    name: "SQLite",
    script: "demo:sqlite",
  },
];

let browser: Browser;
let page: Page | undefined;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});

afterAll(async () => {
  await browser?.close();
});

async function openFreshSqlView(url: string): Promise<Page> {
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

describe.each(DATABASES)("a fresh SQL tab on $name", (database) => {
  let demo: RunningDemo | undefined;
  let url = database.envUrl ?? "";

  beforeAll(async () => {
    if (!url) {
      demo = await startDemo({}, { script: database.script });
      url = demo.url;
    }
  }, DEMO_START_TIMEOUT_MS + 30_000);

  afterAll(() => {
    demo?.stop();
  });

  it("opens empty with a placeholder and no lint error", async () => {
    const sqlPage = await openFreshSqlView(url);
    const editor = sqlPage.locator(".cm-content");

    await sqlPage.waitForTimeout(LINT_SETTLE_MS);

    expect(await sqlPage.locator(LINT_ERROR_SELECTOR).count()).toBe(0);

    // CodeMirror only shows the placeholder while the document is empty.
    expect(await sqlPage.locator(".cm-line").count()).toBe(1);
    expect(await sqlPage.locator(".cm-placeholder").count()).toBe(1);
    expect(await sqlPage.locator(".cm-placeholder").innerText()).toBe(
      "Write SQL...",
    );

    // There is nothing to run yet.
    expect(
      await sqlPage.getByRole("button", { name: "Run SQL" }).isDisabled(),
    ).toBe(true);

    // The editor still has focus, so the user can start typing right away.
    expect(
      await editor.evaluate((element) =>
        element.contains(document.activeElement),
      ),
    ).toBe(true);

    // The run shortcut on the empty editor runs nothing and shows no error.
    await sqlPage.keyboard.press("ControlOrMeta+Enter");
    await sqlPage.waitForTimeout(1_000);
    expect(await sqlPage.getByText("No results yet").count()).toBe(1);
    expect(await sqlPage.getByTestId("sql-feedback-panel").innerText()).toBe(
      "",
    );
  });

  it("still flags an incomplete query once the user types one", async () => {
    // Shows the linter is live in this demo, so the check above is not
    // passing only because linting never ran.
    const sqlPage = await openFreshSqlView(url);

    await sqlPage.keyboard.type("select * from ");

    await sqlPage
      .locator(LINT_ERROR_SELECTOR)
      .first()
      .waitFor({ timeout: LINT_TIMEOUT_MS });
    expect(
      await sqlPage.getByRole("button", { name: "Run SQL" }).isDisabled(),
    ).toBe(false);
  });
});
