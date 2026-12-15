/**
 * Real-browser check that a table still shows its rows when someone comes back
 * to it after more than five minutes on another table (#1636).
 *
 * TanStack Query garbage-collects a row query five minutes (its default
 * `gcTime`) after the table view that used it unmounts. Playwright's fake
 * clock (`page.clock`) does not reach that garbage collection, so the first
 * test waits five and a half minutes in real time.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show the test fails there.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

const AWAY_PAST_GC_TIME_MS = 330_000;

let browser: Browser;
let demo: RunningDemo | undefined;
let url = process.env.STUDIO_E2E_URL ?? "";
let page: Page | undefined;

beforeAll(async () => {
  browser = await chromium.launch();

  if (!url) {
    demo = await startDemo();
    url = demo.url;
  }
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  demo?.stop();
});

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});

const organizationNames = (currentPage: Page) =>
  currentPage.locator('td[data-grid-column-id="tier"]');

// The grid renders rows in batches, so wait until the count stops changing.
async function settledRowCount(currentPage: Page): Promise<number> {
  let previous = -1;

  for (let attempt = 0; attempt < 40; attempt += 1) {
    const current = await organizationNames(currentPage).count();

    if (current > 0 && current === previous) {
      return current;
    }

    previous = current;
    await currentPage.waitForTimeout(250);
  }

  throw new Error("The organizations grid never settled");
}

async function openTable(currentPage: Page, table: string): Promise<void> {
  await currentPage
    .getByRole("link", { exact: true, name: table })
    .first()
    .click();
  await currentPage.waitForFunction(
    (name) => window.location.hash.includes(`table=${name}`),
    table,
  );
}

async function setUp(): Promise<{
  page: Page;
  queryRequests: () => number;
  warnings: string[];
}> {
  const context = await browser.newContext({
    viewport: { height: 900, width: 1440 },
  });
  const currentPage = await context.newPage();
  const warnings: string[] = [];
  let queryRequestCount = 0;

  currentPage.on("console", (message) => {
    if (message.type() === "warning") {
      warnings.push(message.text());
    }
  });
  currentPage.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/query") {
      queryRequestCount += 1;
    }
  });

  await currentPage.goto(
    `${url}/#table=organizations&schema=public&view=table`,
  );
  await organizationNames(currentPage).first().waitFor();

  return {
    page: currentPage,
    queryRequests: () => queryRequestCount,
    warnings,
  };
}

describe("coming back to a table", () => {
  it(
    "shows its rows again after more than five minutes on another table",
    async () => {
      const setup = await setUp();
      page = setup.page;
      const rowCount = await settledRowCount(page);
      const footer = await page
        .getByText(/^\d[\d,]* rows?$/)
        .first()
        .innerText();

      expect(rowCount).toBeGreaterThan(0);

      await openTable(page, "team_members");
      await page.locator('td[data-grid-column-id="title"]').first().waitFor();

      // Past TanStack Query's default 5-minute gcTime.
      await page.waitForTimeout(AWAY_PAST_GC_TIME_MS);

      const requestsBeforeReturning = setup.queryRequests();
      await openTable(page, "organizations");

      await organizationNames(page).first().waitFor({ timeout: 10_000 });
      expect(await settledRowCount(page)).toBe(rowCount);
      expect(await page.getByText("No results found").count()).toBe(0);
      expect(
        await page
          .getByText(/^\d[\d,]* rows?$/)
          .first()
          .innerText(),
      ).toBe(footer);
      expect(setup.queryRequests()).toBeGreaterThan(requestsBeforeReturning);
      expect(
        setup.warnings.filter((warning) =>
          warning.includes("cleanupQueryIfIdle"),
        ),
      ).toEqual([]);
    },
    AWAY_PAST_GC_TIME_MS + 120_000,
  );

  it("serves the cached rows without a new request after a short visit elsewhere", async () => {
    const setup = await setUp();
    page = setup.page;
    const rowCount = await settledRowCount(page);

    await openTable(page, "team_members");
    await page.locator('td[data-grid-column-id="title"]').first().waitFor();
    await page.waitForTimeout(5_000);

    const requestsBeforeReturning = setup.queryRequests();
    await openTable(page, "organizations");

    await organizationNames(page).first().waitFor();
    expect(await settledRowCount(page)).toBe(rowCount);
    expect(setup.queryRequests()).toBe(requestsBeforeReturning);
  }, 60_000);
});
