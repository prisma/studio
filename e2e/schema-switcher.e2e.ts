/**
 * Real-browser checks for the sidebar's schema switcher.
 *
 * These cover what the happy-dom unit tests cannot see: real keyboard focus
 * moving from the grid to the switcher, Enter reaching the page-level grid
 * handler, and the popover's search in a real layout.
 *
 * By default this starts its own demo on a free port. Set STUDIO_E2E_URL to
 * run against a demo that is already running.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let browser: Browser;

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  demo?.stop();
});

async function openTable(): Promise<Page> {
  const context = await browser.newContext({
    viewport: { height: 900, width: 1440 },
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/#table=organizations&schema=public&view=table`);
  await cell(page, 2, "name").waitFor();
  return page;
}

const cell = (page: Page, row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
const switcher = (page: Page): Locator =>
  page.getByTestId("studio-schema").getByRole("combobox");
const options = (page: Page): Locator => page.getByRole("option");
const cellEditor = (page: Page): Locator =>
  page.locator('[data-studio-cell-editor="true"]');

describe("schema switcher", () => {
  it("searches and switches schema, opening the new schema's first table", async () => {
    const page = await openTable();

    await expect(switcher(page).innerText()).resolves.toBe("public");
    await switcher(page).click();
    await page.getByPlaceholder("Find schema…").waitFor();
    const schemaNames = await options(page).allInnerTexts();
    expect(schemaNames).toContain("public");
    expect(schemaNames).toContain("test_app");

    await page.keyboard.type("test");
    await expect
      .poll(() => options(page).allInnerTexts())
      .toEqual(["test_app"]);
    await page.keyboard.press("Enter");

    await expect.poll(() => switcher(page).innerText()).toBe("test_app");
    await expect.poll(() => page.url()).toContain("schema=test_app");
    expect(await options(page).count()).toBe(0);
    await page.context().close();
  });

  it("opens with Enter on the focused trigger instead of editing the focused cell", async () => {
    const page = await openTable();

    // A focused grid cell, then keyboard focus on the switcher.
    await cell(page, 2, "name").click();
    await page.waitForTimeout(400);
    await expect(
      cell(page, 2, "name").getAttribute("data-focused"),
    ).resolves.toBe("true");
    await switcher(page).focus();
    await page.keyboard.press("Enter");

    await page.getByPlaceholder("Find schema…").waitFor();
    expect(await cellEditor(page).count()).toBe(0);

    // Enter on an item picks it; the closing list must not open a cell editor.
    await page.keyboard.press("Enter");
    await expect.poll(() => options(page).count()).toBe(0);
    await page.waitForTimeout(200);
    expect(await cellEditor(page).count()).toBe(0);
    await page.context().close();
  });
});
