/**
 * Real-browser checks for Tab and Shift+Tab with no cell editor open
 * (PRS-1675): like a spreadsheet, they move the focused cell, but only while
 * the grid itself has keyboard focus, and Escape (or Tab past the very last
 * cell) still lets the keyboard leave the grid.
 *
 * happy-dom moves no focus on Tab, so only a real browser shows where a Tab
 * the grid does not take ends up.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 *
 * Nothing is edited: each test checks that nothing was staged.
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

const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
const stagedCellCount = () => page.locator("td.ps-staged-cell").count();

/** The focused cell as `row:column`, or null when no cell shows focus. */
const focusedCell = () =>
  page.evaluate(() => {
    const focused = document.querySelector<HTMLElement>(
      'td[data-focused="true"]',
    );

    return focused
      ? `${focused.dataset.gridRowIndex}:${focused.dataset.gridColumnId}`
      : null;
  });

/** What has keyboard focus, in words a failure message can show. */
const activeElement = () =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;

    if (!element || element === document.body) {
      return "body";
    }

    if (element.matches('[data-grid-scroll-container="true"]')) {
      return "grid";
    }

    const header = element.closest<HTMLElement>(
      "th[data-grid-header-column-id]",
    );
    const label =
      element.getAttribute("aria-label") ?? element.textContent?.trim();

    return header
      ? `header:${header.dataset.gridHeaderColumnId}:${element.tagName.toLowerCase()}`
      : `${element.tagName.toLowerCase()}:${label}`;
  });

/**
 * The grid's column ids in the order they are shown, without the row ticks.
 * Only for tables narrow enough to render every column: a wide table renders
 * only the columns near the screen.
 */
const columnOrder = () =>
  page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>("th[data-grid-header-column-id]"),
    )
      .map((header) => header.dataset.gridHeaderColumnId!)
      .filter((id) => id !== "__ps_select"),
  );

/**
 * Whether the focused cell is fully visible: inside the grid's scroll area,
 * below the sticky header, and not behind a pinned column. Also returns its
 * focus outline, which must be drawn.
 */
const focusedCellVisibility = () =>
  page.evaluate(() => {
    const focused = document.querySelector<HTMLElement>(
      'td[data-focused="true"]',
    );
    const container = focused?.closest<HTMLElement>(
      '[data-grid-scroll-container="true"]',
    );

    if (!focused || !container) {
      return { fullyVisible: false, outline: "none" };
    }

    const cellRect = focused.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const headerBottom =
      container.querySelector("thead th")?.getBoundingClientRect().bottom ??
      containerRect.top;
    let left = containerRect.left;

    for (const sibling of focused.parentElement?.children ?? []) {
      if (
        sibling instanceof HTMLElement &&
        sibling !== focused &&
        sibling.style.left !== ""
      ) {
        left = Math.max(left, sibling.getBoundingClientRect().right);
      }
    }

    const outline = getComputedStyle(focused, "::before");

    return {
      fullyVisible:
        cellRect.top >= headerBottom - 1 &&
        cellRect.bottom <= containerRect.bottom + 1 &&
        cellRect.left >= left - 1 &&
        cellRect.right <= containerRect.right + 1,
      outline: `${outline.borderTopWidth} ${outline.borderTopStyle} ${outline.borderTopColor}`,
    };
  });

async function press(key: string) {
  await page.keyboard.press(key);
  await page.waitForTimeout(250);
}

async function newPage(viewport = { height: 900, width: 1440 }) {
  context = await browser.newContext({ viewport });
  page = await context.newPage();
}

/**
 * Opens a table and puts keyboard focus on one of its cells with a click. A
 * click on the cell that already has focus would open its editor instead, so
 * for that cell (the first one, on a fresh page) focus goes to the grid.
 */
async function openAndFocus(table: string, row: number, column: string) {
  await page.goto(`${baseUrl}/#table=${table}&schema=public&view=table`);
  await cell(row, column).waitFor();
  await page.waitForTimeout(250);

  if ((await focusedCell()) === `${row}:${column}`) {
    await page.locator('[data-grid-scroll-container="true"]').focus();
  } else {
    await cell(row, column).click();
  }

  await page.waitForTimeout(250);
  expect(await focusedCell()).toBe(`${row}:${column}`);
  expect(await activeElement()).toBe("grid");
}

/**
 * Opens all_data_types in a short window with keyboard focus on `row`'s first
 * cell, scrolled so that row sits right under the sticky header: the row
 * above it is then hidden behind the header.
 */
async function openWithRowUnderHeader(row: number) {
  await newPage({ height: 600, width: 1440 });
  await openAndFocus("all_data_types", row, "id");
  await page.evaluate((rowIndex) => {
    const rowCell = document.querySelector<HTMLElement>(
      `td[data-grid-row-index="${rowIndex}"]`,
    )!;
    const container = rowCell.closest<HTMLElement>(
      '[data-grid-scroll-container="true"]',
    )!;
    const headerBottom = container
      .querySelector("thead th")!
      .getBoundingClientRect().bottom;

    container.scrollTop += rowCell.getBoundingClientRect().top - headerBottom;
  }, row);
  await page.waitForTimeout(250);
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
  expect(await stagedCellCount()).toBe(0);
  await context?.close();
});

describe("Tab and Shift+Tab with no cell editor open", () => {
  it("move the focused cell right and left, and keyboard focus stays on the grid", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");

    await press("Tab");
    expect(await focusedCell()).toBe("2:regions");
    expect(await activeElement()).toBe("grid");

    await press("Tab");
    expect(await focusedCell()).toBe("2:settings");

    await press("Shift+Tab");
    await press("Shift+Tab");
    expect(await focusedCell()).toBe("2:name");
    expect(await activeElement()).toBe("grid");

    // The focused cell keeps its visible outline, and the keys that already
    // worked still do.
    const { outline } = await focusedCellVisibility();
    expect(outline).toMatch(/^1px solid rgb/);
    await press("ArrowDown");
    expect(await focusedCell()).toBe("3:name");
  });

  it("wrap from the last column to the next row and from the first column to the previous row", async () => {
    await newPage();
    await page.goto(`${baseUrl}/#table=organizations&schema=public&view=table`);
    await cell(3, "id").waitFor();
    const columns = await columnOrder();
    const lastColumn = columns.at(-1)!;

    await openAndFocus("organizations", 3, lastColumn);

    await press("Tab");
    expect(await focusedCell()).toBe(`4:${columns[0]}`);

    await press("Shift+Tab");
    expect(await focusedCell()).toBe(`3:${lastColumn}`);
    expect(await activeElement()).toBe("grid");
  });

  it("leave the grid before the very first cell and past the very last cell", async () => {
    await newPage();
    await openAndFocus("organizations", 0, "id");

    await press("Shift+Tab");
    expect(await activeElement()).toBe("button:Refresh table");
    expect(await focusedCell()).toBe("0:id");

    const columns = await columnOrder();
    const lastRow = await page.evaluate(() =>
      Math.max(
        ...Array.from(
          document.querySelectorAll<HTMLElement>("td[data-grid-row-index]"),
        ).map((td) => Number(td.dataset.gridRowIndex)),
      ),
    );
    const lastColumn = columns.at(-1)!;

    await cell(lastRow, lastColumn).scrollIntoViewIfNeeded();
    await cell(lastRow, lastColumn).click();
    await page.waitForTimeout(250);
    expect(await focusedCell()).toBe(`${lastRow}:${lastColumn}`);

    await press("Tab");
    // The browser moved focus on, to the next stop: the first column header.
    expect(await activeElement()).not.toBe("grid");
    expect(await focusedCell()).toBe(`${lastRow}:${lastColumn}`);
  });

  it("let the keyboard leave the grid after Escape, keeping the place in the grid", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");

    await press("Escape");
    await press("Tab");
    expect(await activeElement()).toBe("header:id:th");
    expect(await focusedCell()).toBe("2:name");

    // Back into the grid with Shift+Tab: Tab moves cells again from there.
    await press("Shift+Tab");
    expect(await activeElement()).toBe("grid");
    await press("Tab");
    expect(await focusedCell()).toBe("2:regions");

    await press("Escape");
    await press("Shift+Tab");
    expect(await activeElement()).toBe("button:Refresh table");
    expect(await focusedCell()).toBe("2:regions");
  });

  it("Escape that closes an editor does not open the way out; the next Escape does", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");

    await press("Enter");
    await page.locator('[data-studio-cell-editor="true"]').waitFor();
    await press("Escape");
    expect(await page.locator('[data-studio-cell-editor="true"]').count()).toBe(
      0,
    );
    expect(await activeElement()).toBe("grid");

    // That Escape closed the editor, so Tab moves the focused cell.
    await press("Tab");
    expect(await focusedCell()).toBe("2:regions");
    expect(await activeElement()).toBe("grid");

    await press("Escape");
    await press("Tab");
    expect(await activeElement()).toBe("header:id:th");
    expect(await focusedCell()).toBe("2:regions");
  });

  it("let the keyboard leave after Escape clears a cell range, with one Escape", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");
    await cell(3, "regions").click({ modifiers: ["Shift"] });
    await page.waitForTimeout(250);
    expect(await page.locator('td[data-selected="true"]').count()).toBe(4);

    await press("Escape");
    expect(await page.locator('td[data-selected="true"]').count()).toBe(0);
    await press("Tab");
    expect(await activeElement()).toBe("header:id:th");
  });

  it("are left to the browser while rows are ticked, so the selection actions stay reachable", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");
    await cell(2, "__ps_select").click();
    await cell(3, "__ps_select").click({ modifiers: ["ControlOrMeta"] });
    await page.waitForTimeout(250);
    const tickedRows = () =>
      page
        .locator(
          'td[data-grid-column-id="__ps_select"] button[role="checkbox"][data-state="checked"]',
        )
        .count();
    expect(await tickedRows()).toBe(2);
    expect(await activeElement()).toBe("grid");
    const before = await focusedCell();

    await press("Shift+Tab");
    expect(await activeElement()).not.toBe("grid");
    expect(await focusedCell()).toBe(before);
    expect(await tickedRows()).toBe(2);

    // Shift+Tab on through the toolbar reaches the delete action, which
    // still names both rows.
    let reachedDelete = false;

    for (let presses = 0; presses < 8 && !reachedDelete; presses += 1) {
      reachedDelete = /^button:Delete 2 rows/.test(await activeElement());

      if (!reachedDelete) {
        await press("Shift+Tab");
      }
    }

    expect(reachedDelete).toBe(true);
    expect(await tickedRows()).toBe(2);
  });

  it("are left to the browser while a cell range is selected, keeping the range", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");
    await cell(3, "regions").click({ modifiers: ["Shift"] });
    await page.waitForTimeout(250);
    const before = await focusedCell();

    await press("Tab");
    expect(await activeElement()).not.toBe("grid");
    expect(await focusedCell()).toBe(before);
    expect(await page.locator('td[data-selected="true"]').count()).toBe(4);
  });

  it("Escape that closes a hovered header tooltip does not open the way out", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");

    const keyIcon = page.locator(
      'th[data-grid-header-column-id="id"] [role="img"][aria-label="Primary key"]',
    );
    const box = (await keyIcon.boundingBox())!;
    // Come in from the grid below, the way a real pointer would.
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
      steps: 8,
    });
    await page.getByRole("tooltip").waitFor();
    expect(await activeElement()).toBe("grid");

    await press("Escape");
    await page.getByRole("tooltip").waitFor({ state: "detached" });
    await press("Tab");
    expect(await activeElement()).toBe("grid");
    expect(await focusedCell()).toBe("2:regions");
  });

  it("are left to the browser in the toolbar, the column headers and the search box", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");

    await page.getByRole("button", { name: "Refresh table" }).first().focus();
    await press("Tab");
    expect(await activeElement()).not.toBe("button:Refresh table");
    expect(await focusedCell()).toBe("2:name");

    await page.locator('th[data-grid-header-column-id="id"]').focus();
    await press("Tab");
    expect(await activeElement()).toBe("header:id:span");
    expect(await focusedCell()).toBe("2:name");

    await page.getByRole("button", { name: "Global search" }).first().click();
    const searchInput = page.locator("[data-row-search-input-wrapper] input");
    await searchInput.waitFor();
    await searchInput.focus();
    await press("Tab");
    expect(await activeElement()).not.toBe("grid");
    expect(
      await searchInput.evaluate((input) => input === document.activeElement),
    ).toBe(false);
    expect(await focusedCell()).toBe("2:name");
  });

  it("are left to the browser in the Add filter popover", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");

    await page.getByRole("button", { name: "Add filter" }).click();
    await page.waitForTimeout(250);
    const before = await activeElement();
    expect(before).not.toBe("grid");

    await press("Tab");
    expect(await activeElement()).not.toBe(before);
    expect(await activeElement()).not.toBe("grid");
    expect(await focusedCell()).toBe("2:name");
    await press("Escape");
  });

  it("are left to the command menu dialog while it is open", async () => {
    await newPage();
    await openAndFocus("organizations", 2, "name");

    await press("ControlOrMeta+k");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();

    await press("Tab");
    expect(
      await dialog.evaluate((element) =>
        element.contains(document.activeElement),
      ),
    ).toBe(true);
    expect(await focusedCell()).toBe("2:name");
    await press("Escape");
  });

  it("on a table wider than the screen, scroll the wrapped-to cell into view", async () => {
    await newPage();
    await page.goto(
      `${baseUrl}/#table=all_data_types&schema=public&view=table`,
    );
    await cell(1, "id").waitFor();

    // id is the first column and xml_col the last; the grid starts scrolled
    // to the left, so the last column is off screen.
    await openAndFocus("all_data_types", 1, "id");
    await press("Shift+Tab");
    expect(await focusedCell()).toBe("0:xml_col");
    expect((await focusedCellVisibility()).fullyVisible).toBe(true);

    await press("Tab");
    expect(await focusedCell()).toBe("1:id");
    expect((await focusedCellVisibility()).fullyVisible).toBe(true);
  });

  it("Shift+Tab wrapping up a row keeps the focused cell clear of the sticky header", async () => {
    await openWithRowUnderHeader(6);

    await press("Shift+Tab");
    expect(await focusedCell()).toBe("5:xml_col");
    expect((await focusedCellVisibility()).fullyVisible).toBe(true);
  });

  // The same scroll keeps every keyboard move clear of the header (PRS-1456).
  it("ArrowUp keeps the focused cell clear of the sticky header too", async () => {
    await openWithRowUnderHeader(6);

    await press("ArrowUp");
    expect(await focusedCell()).toBe("5:id");
    expect((await focusedCellVisibility()).fullyVisible).toBe(true);

    // Typing starts an edit on it, which a cell hidden under the header
    // ignores. Escape cancels the edit, so nothing is staged.
    await page.keyboard.type("4");
    const editor = page.locator('[data-studio-cell-editor="true"]');
    await editor.waitFor({ timeout: 3000 });
    expect(await editor.locator("input, textarea").first().inputValue()).toBe(
      "4",
    );
    await press("Escape");
  });
});
