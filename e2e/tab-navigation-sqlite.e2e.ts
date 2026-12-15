/**
 * Tab and Shift+Tab with no cell editor open, on SQLite (PRS-1675). The grid's
 * keyboard handling does not depend on the database, so this repeats the core
 * Postgres checks in `tab-navigation.e2e.ts` against the SQLite demo to show
 * it.
 *
 * By default this starts its own `pnpm demo:sqlite` on a free port. Set
 * STUDIO_SQLITE_E2E_URL to run against a SQLite demo that is already running.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

let baseUrl = process.env.STUDIO_SQLITE_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let browser: Browser;
let page: Page;

const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );

const focusedCell = () =>
  page.evaluate(() => {
    const focused = document.querySelector<HTMLElement>(
      'td[data-focused="true"]',
    );

    return focused
      ? `${focused.dataset.gridRowIndex}:${focused.dataset.gridColumnId}`
      : null;
  });

const isGridFocused = () =>
  page.evaluate(
    () =>
      document.activeElement?.matches('[data-grid-scroll-container="true"]') ??
      false,
  );

async function press(key: string) {
  await page.keyboard.press(key);
  await page.waitForTimeout(250);
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo({}, { script: "demo:sqlite" });
    baseUrl = demo.url;
  }

  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { height: 600, width: 2560 } });
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  demo?.stop();
});

describe("Tab and Shift+Tab with no cell editor open on SQLite", () => {
  it("move and wrap the focused cell, and Tab past the last cell leaves the grid", async () => {
    await page.goto(`${baseUrl}/#table=column_types&schema=main&view=table`);
    await cell(1, "email").waitFor();
    // The window is wide enough to render all of column_types' columns.
    const columns = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          "th[data-grid-header-column-id]",
        ),
      )
        .map((header) => header.dataset.gridHeaderColumnId!)
        .filter((id) => id !== "__ps_select"),
    );
    const firstColumn = columns[0]!;
    const lastColumn = columns.at(-1)!;
    const nextAfterEmail = columns[columns.indexOf("email") + 1]!;

    await cell(1, "email").click();
    await page.waitForTimeout(250);
    expect(await focusedCell()).toBe("1:email");

    await press("Tab");
    expect(await focusedCell()).toBe(`1:${nextAfterEmail}`);
    await press("Shift+Tab");
    expect(await focusedCell()).toBe("1:email");
    expect(await isGridFocused()).toBe(true);

    await cell(0, lastColumn).click();
    await page.waitForTimeout(250);
    await press("Tab");
    expect(await focusedCell()).toBe(`1:${firstColumn}`);
    await press("Shift+Tab");
    expect(await focusedCell()).toBe(`0:${lastColumn}`);

    // Escape changes nothing: Tab still moves the focused cell.
    await press("Escape");
    await press("Tab");
    expect(await focusedCell()).toBe(`1:${firstColumn}`);
    expect(await isGridFocused()).toBe(true);

    // column_types has three rows: Tab past the last cell leaves the grid.
    await cell(2, lastColumn).click();
    await page.waitForTimeout(250);
    await press("Tab");
    expect(await isGridFocused()).toBe(false);
    expect(await focusedCell()).toBe(`2:${lastColumn}`);
    expect(await page.locator("td.ps-staged-cell").count()).toBe(0);
  });
});
