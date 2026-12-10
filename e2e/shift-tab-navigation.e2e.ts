/**
 * Real-browser checks for Tab and Shift+Tab inside a cell editor (PRS-1383).
 *
 * happy-dom cannot show where a real Shift+Tab key press leaves the editor
 * and focus, so these drive the demo with real key presses.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 *
 * Edits are only staged in the page and never saved: each test closes its
 * browser context, which throws the staged edits away.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
} from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext;
let page: Page;

// The organizations table edits its columns in this order, which is also the
// order they are shown in: id, created_at, name, regions, settings, tier.
const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
const editor = (): Locator => page.locator('[data-studio-cell-editor="true"]');
const stagedCellCount = () => page.locator("td.ps-staged-cell").count();

/**
 * The cells whose editor is open, as `row:column`. Insert-row cells have no
 * persisted row index, so they read as `insert:column`.
 */
const openEditorCells = () =>
  page.locator('td[aria-expanded="true"]').evaluateAll((cells) =>
    cells.map((cell) => {
      const { gridColumnId, gridRowIndex } = (cell as HTMLElement).dataset;

      return `${gridRowIndex ?? "insert"}:${gridColumnId}`;
    }),
  );

/** Waits for the editor to open on `expected` (e.g. `3:name`), or fails. */
async function expectEditorOn(expected: string) {
  const deadline = Date.now() + 3000;
  let cells = await openEditorCells();

  while (
    (cells.length !== 1 || cells[0] !== expected) &&
    Date.now() < deadline
  ) {
    await page.waitForTimeout(100);
    cells = await openEditorCells();
  }

  expect(cells).toEqual([expected]);
  await editor().waitFor({ timeout: 3000 });
}

async function expectEditorInViewport() {
  const box = await editor().boundingBox();
  const viewport = page.viewportSize();

  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  // The editor is 1px wider than its cell, so allow a sliver at the edge.
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 2);
}

async function pressAndSettle(key: string) {
  await page.keyboard.press(key);
  await page.waitForTimeout(400);
}

async function openOrganizations() {
  await page.goto(`${baseUrl}/#table=organizations&schema=public&view=table`);
  await cell(3, "name").waitFor();
}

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

afterEach(async () => {
  await context?.close();
});

async function newPage() {
  context = await browser.newContext({
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
}

describe("Shift+Tab in a cell editor", () => {
  it("stages the edit and opens the editor on the previous cell", async () => {
    await newPage();
    await openOrganizations();

    await cell(3, "name").dblclick();
    await editor().locator(":is(input, textarea)").fill("Shift Tab Edit");
    await pressAndSettle("Shift+Tab");

    await expectEditorOn("3:created_at");
    expect(await stagedCellCount()).toBe(1);
    await expect(cell(3, "name").textContent()).resolves.toBe("Shift Tab Edit");

    await pressAndSettle("Escape");
    expect(await editor().count()).toBe(0);
    expect(await stagedCellCount()).toBe(1);
  });

  it("wraps from the first column to the last column of the row above, through every editor type", async () => {
    await newPage();
    await openOrganizations();

    await cell(3, "id").dblclick();
    await expectEditorOn("3:id");

    // Text, then the JSON, array and date editors, each with their own markup.
    await pressAndSettle("Shift+Tab");
    await expectEditorOn("2:tier");
    await pressAndSettle("Shift+Tab");
    await expectEditorOn("2:settings");
    await pressAndSettle("Shift+Tab");
    await expectEditorOn("2:regions");
    await pressAndSettle("Shift+Tab");
    await expectEditorOn("2:name");
    await pressAndSettle("Shift+Tab");
    await expectEditorOn("2:created_at");
    await pressAndSettle("Shift+Tab");
    await expectEditorOn("2:id");

    // Nothing was changed, so nothing is staged.
    expect(await stagedCellCount()).toBe(0);
    await pressAndSettle("Escape");
  });

  it("at the very first cell stages the edit and keeps focus on that cell", async () => {
    await newPage();
    await openOrganizations();

    await cell(0, "id").dblclick();
    await editor().locator(":is(input, textarea)").fill("org-shift-tab");
    await pressAndSettle("Shift+Tab");

    expect(await editor().count()).toBe(0);
    expect(await stagedCellCount()).toBe(1);
    await expect(cell(0, "id").textContent()).resolves.toBe("org-shift-tab");
    await expect(cell(0, "id").getAttribute("data-focused")).resolves.toBe(
      "true",
    );
    // Focus stays with the grid, so the arrow keys keep working.
    await pressAndSettle("ArrowRight");
    await expect(
      cell(0, "created_at").getAttribute("data-focused"),
    ).resolves.toBe("true");
  });

  it("keeps the editor and the draft when the save is rejected", async () => {
    await newPage();
    await page.goto(`${baseUrl}/#table=feature_flags&schema=public&view=table`);
    await cell(0, "rollout").waitFor();

    await cell(0, "rollout").dblclick();
    await editor().locator(":is(input, textarea)").fill("abc");
    await pressAndSettle("Shift+Tab");

    await expectEditorOn("0:rollout");
    expect(await stagedCellCount()).toBe(0);
    await expect(
      editor().locator(":is(input, textarea)").inputValue(),
    ).resolves.toBe("abc");
    await expect(
      editor()
        .locator("input")
        .evaluate((input) => input === document.activeElement),
    ).resolves.toBe(true);

    await pressAndSettle("Escape");
  });

  it("moves back within the insert row and between it and the table rows", async () => {
    await newPage();
    await openOrganizations();

    await page.getByRole("button", { name: /Insert row/ }).click();
    await page.keyboard.type("org-new");
    await expectEditorOn("insert:id");
    await pressAndSettle("Tab");
    await pressAndSettle("Tab");
    await expectEditorOn("insert:name");

    await pressAndSettle("Shift+Tab");
    await expectEditorOn("insert:created_at");
    await pressAndSettle("Escape");

    // The insert row sits above the first table row, so Shift+Tab from the
    // first table row's first cell wraps up into it, and Tab comes back.
    await cell(0, "id").dblclick();
    await expectEditorOn("0:id");
    await pressAndSettle("Shift+Tab");
    await expectEditorOn("insert:tier");
    await pressAndSettle("Tab");
    await expectEditorOn("0:id");
    await pressAndSettle("Escape");
  });
  it("on a table wider than the screen, scrolls the wrapped-to editor into view and keeps the keyboard working", async () => {
    await newPage();
    await page.goto(
      `${baseUrl}/#table=all_data_types&schema=public&view=table`,
    );
    await cell(1, "id").waitFor();

    // id is the first column and xml_col the last; the grid starts scrolled
    // to the left, so the last column is off screen.
    await cell(1, "id").dblclick();
    await pressAndSettle("Shift+Tab");
    await expectEditorOn("0:xml_col");
    await expectEditorInViewport();

    // The grid follows the editor, so the arrow keys work from there.
    await pressAndSettle("Escape");
    await pressAndSettle("ArrowDown");
    await expect(cell(1, "xml_col").getAttribute("data-focused")).resolves.toBe(
      "true",
    );

    // Tab wraps the other way, back to the first column, also into view.
    await pressAndSettle("Enter");
    await expectEditorOn("1:xml_col");
    await pressAndSettle("Tab");
    await expectEditorOn("2:id");
    await expectEditorInViewport();

    expect(await stagedCellCount()).toBe(0);
    await pressAndSettle("Escape");
  });
});

describe("Tab in a cell editor", () => {
  it("still moves forward and wraps to the first column of the next row", async () => {
    await newPage();
    await openOrganizations();

    await cell(3, "name").dblclick();
    await pressAndSettle("Tab");
    await expectEditorOn("3:regions");

    await cell(3, "tier").dblclick();
    await expectEditorOn("3:tier");
    await pressAndSettle("Tab");
    await expectEditorOn("4:id");

    expect(await stagedCellCount()).toBe(0);
    await pressAndSettle("Escape");
  });
});
