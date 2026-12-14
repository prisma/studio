/**
 * Real-browser checks for grid selection and cell editing.
 *
 * These cover behaviour that the happy-dom unit tests cannot see: real focus
 * and blur (the Escape-cancel bug only shows up there), real clipboard paste,
 * real modifier-key drags and keystroke timing.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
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
const tick = (row: number): Locator => cell(row, "__ps_select");
const editorInput = (): Locator =>
  page.locator('[data-studio-cell-editor="true"] :is(input, textarea)');
const editorInputHasFocus = () =>
  editorInput().evaluate((element) => element === document.activeElement);
const stagedCellCount = () => page.locator("td.ps-staged-cell").count();
const rowSelectionStatus = (): Locator =>
  page.locator("[data-row-selection-status]");
const selectedCellCoordinates = () =>
  page.locator('td[data-selected="true"]').evaluateAll((cells) =>
    cells
      .map((cell) => {
        const { gridColumnId, gridRowIndex } = (cell as HTMLElement).dataset;
        return `${gridRowIndex}:${gridColumnId}`;
      })
      .sort(),
  );
const selectedRowIndexes = () =>
  page
    .locator('td[data-grid-column-id="__ps_select"]')
    .evaluateAll((cells) =>
      cells
        .filter((cell) => cell.closest("tr")?.dataset.rowSelected === "true")
        .map((cell) => Number((cell as HTMLElement).dataset.gridRowIndex)),
    );

async function openTable() {
  await page.goto(`${baseUrl}/#table=organizations&schema=public&view=table`);
  await cell(2, "name").waitFor();
}

/** Clicks a cell and waits past the typing-to-edit focus grace period. */
async function focusCell(row: number, column: string) {
  await cell(row, column).click();
  await page.waitForTimeout(400);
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

async function newPage(viewport = { height: 900, width: 1440 }) {
  context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
    viewport,
  });
  page = await context.newPage();
}

describe("cell editing", () => {
  it("a first click focuses a cell, clicking it again opens the editor", async () => {
    await newPage();
    await openTable();

    await focusCell(2, "name");
    await expect(cell(2, "name").getAttribute("data-focused")).resolves.toBe(
      "true",
    );
    expect(await editorInput().count()).toBe(0);

    await cell(2, "name").click();
    await editorInput().waitFor();

    await page.keyboard.press("Escape");
    expect(await stagedCellCount()).toBe(0);
  });

  it("Escape cancels a changed edit instead of staging it", async () => {
    await newPage();
    await openTable();

    // Double-click opens the editor on every Studio version.
    await cell(3, "name").dblclick();
    await editorInput().waitFor();
    await editorInput().fill("changed");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    expect(await editorInput().count()).toBe(0);
    expect(await stagedCellCount()).toBe(0);
    await expect(cell(3, "name").textContent()).resolves.toBe(
      "Harbor Logistics",
    );
  });

  it("Escape cancels a cleared edit instead of staging it", async () => {
    await newPage();
    await openTable();

    await cell(3, "name").dblclick();
    await editorInput().waitFor();
    await editorInput().fill("");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    expect(await editorInput().count()).toBe(0);
    expect(await stagedCellCount()).toBe(0);
    await expect(cell(3, "name").textContent()).resolves.toBe(
      "Harbor Logistics",
    );
  });

  it("Escape cancels a changed numeric edit instead of staging it", async () => {
    await newPage();
    await page.goto(`${baseUrl}/#table=feature_flags&schema=public&view=table`);
    await cell(0, "rollout").waitFor();

    await cell(0, "rollout").dblclick();
    await editorInput().waitFor();
    await editorInput().fill("50");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    expect(await editorInput().count()).toBe(0);
    expect(await stagedCellCount()).toBe(0);
    await expect(cell(0, "rollout").textContent()).resolves.toBe("25");
  });

  it("the editor footer's Cancel changes button cancels without staging", async () => {
    await newPage();
    await openTable();

    await cell(3, "name").dblclick();
    await editorInput().waitFor();
    await editorInput().fill("changed");
    await page.getByRole("button", { name: /cancel changes/i }).click();
    await page.waitForTimeout(300);

    expect(await editorInput().count()).toBe(0);
    expect(await stagedCellCount()).toBe(0);
    await expect(cell(3, "name").textContent()).resolves.toBe(
      "Harbor Logistics",
    );
  });

  it("typing on a focused cell starts editing without losing keystrokes", async () => {
    await newPage();
    await openTable();

    await focusCell(2, "name");
    await page.keyboard.type("qr");
    await editorInput().waitFor();
    await expect(editorInput().inputValue()).resolves.toBe("qr");

    await page.keyboard.press("Escape");
    expect(await stagedCellCount()).toBe(0);
  });

  it("after Enter stages an edit, the keyboard still drives the grid", async () => {
    await newPage();
    await openTable();

    await focusCell(6, "name");
    await page.keyboard.type("abc");
    await editorInput().waitFor();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    expect(await editorInput().count()).toBe(0);
    expect(await stagedCellCount()).toBe(1);

    // Focus must be back in the grid, not on <body>, so the next keystrokes
    // edit the next cell instead of being ignored.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type("de");
    await editorInput().waitFor({ timeout: 3000 });
    await expect(editorInput().inputValue()).resolves.toBe("de");

    // Tab stages this edit too and moves on to the next cell's editor,
    // instead of jumping to a link somewhere else in the grid.
    await page.keyboard.press("Tab");
    await page.waitForTimeout(400);
    expect(await stagedCellCount()).toBe(2);
    // The next column is an array, whose editor is not a plain input.
    await page
      .locator('[data-studio-cell-editor="true"]')
      .waitFor({ timeout: 3000 });

    // Edits are only staged in this page and never saved.
    await page.keyboard.press("Escape");
  });

  it("a numeric editor rejects non-numeric text and keeps the draft", async () => {
    await newPage();
    await page.goto(`${baseUrl}/#table=feature_flags&schema=public&view=table`);
    await cell(0, "rollout").waitFor();

    await focusCell(0, "rollout");
    await page.keyboard.type("abc");
    await editorInput().waitFor();
    await expect(editorInput().inputValue()).resolves.toBe("abc");

    // Tab and Cmd/Ctrl+Arrow must neither stage the text nor move the focus
    // out of the editor: in a real browser the native Tab focus movement
    // would dismiss the editor and discard the draft.
    await page.keyboard.press("Tab");
    await page.waitForTimeout(300);
    expect(await editorInput().count()).toBe(1);
    expect(await stagedCellCount()).toBe(0);
    await expect(editorInput().inputValue()).resolves.toBe("abc");
    expect(await editorInputHasFocus()).toBe(true);

    await page.keyboard.press("Control+ArrowRight");
    await page.waitForTimeout(300);
    expect(await editorInput().count()).toBe(1);
    expect(await stagedCellCount()).toBe(0);
    await expect(editorInput().inputValue()).resolves.toBe("abc");
    expect(await editorInputHasFocus()).toBe(true);

    // Correcting the value stages it as usual.
    await editorInput().fill("42");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    expect(await editorInput().count()).toBe(0);
    expect(await stagedCellCount()).toBe(1);
    await expect(cell(0, "rollout").textContent()).resolves.toBe("42");

    // Edits are only staged in this page and never saved.
    await page.keyboard.press("Escape");
  });

  it("Backspace and Delete open an empty editor on the focused cell", async () => {
    await newPage();
    await openTable();

    for (const key of ["Backspace", "Delete"]) {
      await focusCell(4, "name");
      await page.keyboard.press(key);
      await editorInput().waitFor({ timeout: 3000 });
      await expect(editorInput().inputValue()).resolves.toBe("");

      // Nothing is staged until the user confirms, and Escape backs out.
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      expect(await stagedCellCount()).toBe(0);
      await expect(cell(4, "name").textContent()).resolves.toBe(
        "Lighthouse Health",
      );
      // Move away so the next click focuses the cell instead of opening it.
      await focusCell(5, "name");
    }

    // Typing after Backspace adds to the empty draft; Enter stages it.
    await focusCell(4, "name");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("New name");
    await expect(editorInput().inputValue()).resolves.toBe("New name");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    expect(await stagedCellCount()).toBe(1);
    await expect(cell(4, "name").textContent()).resolves.toBe("New name");
    // Edits are only staged in this page and never saved.
  });

  it("Backspace also empties JSON and date editors", async () => {
    await newPage();
    await openTable();

    await focusCell(4, "settings");
    await page.keyboard.press("Backspace");
    const jsonEditor = page.locator(
      '[data-studio-cell-editor="true"] textarea',
    );
    await jsonEditor.waitFor({ timeout: 3000 });
    await expect(jsonEditor.inputValue()).resolves.toBe("");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    await focusCell(4, "created_at");
    await page.keyboard.press("Delete");
    await editorInput().first().waitFor({ timeout: 3000 });
    await expect(editorInput().first().inputValue()).resolves.toBe("");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    expect(await stagedCellCount()).toBe(0);
  });

  it("closing an editor with the keyboard logs no React flushSync warning", async () => {
    await newPage();
    const flushSyncWarnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" && message.text().includes("flushSync")) {
        flushSyncWarnings.push(message.text());
      }
    });
    await openTable();

    await focusCell(2, "name");
    await page.keyboard.type("q");
    await editorInput().waitFor();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    await page.keyboard.type("r");
    await editorInput().waitFor();
    await page.keyboard.press("Tab");
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    await page.getByRole("button", { name: /Insert row/ }).click();
    await page.keyboard.type("bc");
    await editorInput().waitFor();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    expect(flushSyncWarnings).toEqual([]);
  });

  it("typing right after Insert row edits the new row without losing the first character", async () => {
    await newPage();
    await openTable();

    await page.getByRole("button", { name: /Insert row/ }).click();
    await page.waitForTimeout(500);
    await page.keyboard.type("bc");
    await editorInput().waitFor();

    await expect(editorInput().inputValue()).resolves.toBe("bc");
    await page.keyboard.press("Escape");
  });

  it("ignores typing while a toolbar control has keyboard focus", async () => {
    await newPage();
    await openTable();

    await focusCell(2, "name");
    await page.getByRole("button", { name: /Insert row/ }).focus();
    await page.waitForTimeout(400);
    await page.keyboard.type("x");
    await page.waitForTimeout(300);

    expect(await editorInput().count()).toBe(0);
    expect(await stagedCellCount()).toBe(0);
  });

  it("typing immediately after Insert row is not swallowed", async () => {
    await newPage();
    await openTable();

    await page.getByRole("button", { name: /Insert row/ }).click();
    await page.keyboard.type("bc");
    await editorInput().waitFor();

    await expect(editorInput().inputValue()).resolves.toBe("bc");
    await page.keyboard.press("Escape");
  });

  it("typing right after Insert row works even if the window just regained focus", async () => {
    await newPage();
    await openTable();

    // The window regains focus (e.g. switching back from another app), then
    // Insert row is clicked within the typing grace period.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.getByRole("button", { name: /Insert row/ }).click();
    await page.keyboard.type("bc");
    await editorInput().waitFor({ timeout: 2_000 });

    await expect(editorInput().inputValue()).resolves.toBe("bc");
    await page.keyboard.press("Escape");
  });

  it("ignores typing when the focused cell is scrolled out of view", async () => {
    // Narrow enough that scrolling sideways takes the name column off screen.
    await newPage({ height: 600, width: 800 });
    await openTable();

    await focusCell(2, "name");
    const scrollArea = page.locator('[data-grid-scroll-container="true"]');
    await scrollArea.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    await page.waitForTimeout(300);

    const cellBox = await cell(2, "name").boundingBox();
    const viewBox = await scrollArea.boundingBox();
    expect(cellBox && viewBox).toBeTruthy();
    expect(cellBox!.x + cellBox!.width).toBeLessThanOrEqual(viewBox!.x);
    await page.keyboard.type("w");
    await page.waitForTimeout(300);

    expect(await editorInput().count()).toBe(0);
    expect(await stagedCellCount()).toBe(0);
  });

  it("drops a pending large paste when the table changes before it is confirmed", async () => {
    await newPage();
    await openTable();

    await focusCell(2, "name");
    await page.keyboard.press("ControlOrMeta+a");
    await page.evaluate(() => navigator.clipboard.writeText("PASTED"));
    await page.keyboard.press("ControlOrMeta+v");
    await page.getByRole("alertdialog").waitFor();

    // The view changes underneath the open dialog (e.g. browser back/forward).
    await page.evaluate(() => {
      window.location.hash = "#table=project&schema=public&view=table";
    });
    await page.waitForTimeout(1_000);

    expect(await page.getByRole("alertdialog").count()).toBe(0);
    expect(await stagedCellCount()).toBe(0);
  });

  it("confirming the large-paste dialog with Enter doesn't also open a cell editor", async () => {
    await newPage();
    await openTable();

    await focusCell(2, "name");
    await page.keyboard.press("ControlOrMeta+a");
    await page.evaluate(() => navigator.clipboard.writeText("PASTED"));
    await page.keyboard.press("ControlOrMeta+v");
    await page.getByRole("alertdialog").waitFor();

    // Enter confirms the dialog's primary action ("yes, paste"). The edits are
    // only staged in this throwaway browser context, never saved.
    await page.keyboard.press("Enter");
    await page.waitForTimeout(500);

    expect(await page.getByRole("alertdialog").count()).toBe(0);
    expect(await stagedCellCount()).toBeGreaterThan(0);
    expect(await editorInput().count()).toBe(0);
  });

  it("asks before a large paste, and cancelling stages nothing", async () => {
    await newPage();
    await openTable();

    await focusCell(2, "name");
    await page.keyboard.press("ControlOrMeta+a");
    await page.evaluate(() => navigator.clipboard.writeText("PASTED"));
    await page.keyboard.press("ControlOrMeta+v");

    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    await expect(dialog.textContent()).resolves.toMatch(
      /Paste into \d+ cells\?/,
    );

    await page.getByRole("button", { name: "no, cancel" }).click();
    await page.waitForTimeout(300);
    expect(await stagedCellCount()).toBe(0);
  });
});

describe("cell ranges", () => {
  // Regression guard: this already worked when review flagged it (the grid's own
  // Shift+Arrow handler extends from the range end).
  it("Shift+Down after a Shift-click extends the range from its far end", async () => {
    await newPage();
    await openTable();

    const block = (rows: number[]) =>
      rows.flatMap((row) => [`${row}:created_at`, `${row}:name`]).sort();

    await focusCell(1, "created_at");
    await cell(3, "name").click({ modifiers: ["Shift"] });
    const selected = () => page.locator('td[data-selected="true"]').count();
    expect(await selected()).toBe(6);
    await expect(selectedCellCoordinates()).resolves.toEqual(block([1, 2, 3]));

    await page.keyboard.press("Shift+ArrowDown");
    // Rows 1-4 across created_at and name: extended from the far end (row 3),
    // not rows 0-3.
    expect(await selected()).toBe(8);
    await expect(selectedCellCoordinates()).resolves.toEqual(
      block([1, 2, 3, 4]),
    );
  });

  it("a plain click after a drag clears the range, so a paste lands in the clicked cell", async () => {
    await newPage();
    await openTable();

    // Drag-select rows 0-2 of the name column.
    const startBox = await cell(0, "name").boundingBox();
    const endBox = await cell(2, "name").boundingBox();
    await page.mouse.move(
      startBox!.x + startBox!.width / 2,
      startBox!.y + startBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      endBox!.x + endBox!.width / 2,
      endBox!.y + endBox!.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await expect(selectedCellCoordinates()).resolves.toEqual([
      "0:name",
      "1:name",
      "2:name",
    ]);

    // Plain click on a cell in a different row, then paste at human speed,
    // with no settle wait. The click clears the range and only focuses the
    // clicked cell, so the paste lands there.
    await cell(4, "name").click();
    await expect(selectedCellCoordinates()).resolves.toEqual([]);
    await page.evaluate(() => navigator.clipboard.writeText("PASTED"));
    await page.keyboard.press("ControlOrMeta+v");
    await cell(4, "name").and(page.locator(".ps-staged-cell")).waitFor();
    await expect(cell(4, "name").textContent()).resolves.toContain("PASTED");

    // The paste must never land in the cells the user stopped looking at.
    expect(await stagedCellCount()).toBe(1);
  });

  it("a paste does nothing once the focused cell has scrolled under the sticky header", async () => {
    await newPage({ height: 400, width: 900 });
    await openTable();

    await focusCell(0, "name");
    // Scroll row 0 fully underneath the sticky header row.
    await page
      .locator('[data-grid-scroll-container="true"]')
      .evaluate((container) => {
        const header = container.querySelector("thead th");
        const row = container.querySelector(
          'td[data-grid-row-index="0"][data-grid-column-id="name"]',
        );
        container.scrollTop =
          (row?.getBoundingClientRect().bottom ?? 0) -
          (header?.getBoundingClientRect().bottom ?? 0) +
          2;
      });
    await page.evaluate(() => navigator.clipboard.writeText("PASTED"));
    await page.keyboard.press("ControlOrMeta+v");
    await page.waitForTimeout(500);

    expect(await stagedCellCount()).toBe(0);
  });

  it("a paste after moving focus with the arrow keys lands in the focused cell", async () => {
    await newPage();
    await openTable();

    await focusCell(2, "name");
    await page.keyboard.press("ArrowDown");
    await expect(cell(3, "name").getAttribute("data-focused")).resolves.toBe(
      "true",
    );
    await page.evaluate(() => navigator.clipboard.writeText("PASTED"));
    await page.keyboard.press("ControlOrMeta+v");
    await cell(3, "name").and(page.locator(".ps-staged-cell")).waitFor();
    await expect(cell(3, "name").textContent()).resolves.toContain("PASTED");

    expect(await stagedCellCount()).toBe(1);
  });
});

describe("row selection", () => {
  it("click selects a row, Shift-click selects the range in between", async () => {
    await newPage();
    await openTable();

    await tick(1).click();
    await tick(4).click({ modifiers: ["Shift"] });

    await expect(rowSelectionStatus().textContent()).resolves.toBe(
      "4 rows selected",
    );
  });

  it("Cmd/Ctrl-drag adds another block of rows", async () => {
    await newPage();
    await openTable();

    await tick(1).click();

    const from = await tick(6).boundingBox();
    const to = await tick(8).boundingBox();

    if (!from || !to) {
      throw new Error("Row selector cells are not visible");
    }

    await page.keyboard.down("ControlOrMeta");
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
      steps: 5,
    });
    await page.mouse.up();
    await page.keyboard.up("ControlOrMeta");

    await expect(rowSelectionStatus().textContent()).resolves.toBe(
      "4 rows selected",
    );
    // Added to row 1, not a replacement: rows 1 and 6–8, with row 5 untouched.
    await expect(selectedRowIndexes()).resolves.toEqual([1, 6, 7, 8]);
  });

  it("Shift+Down after a drag extends from the drag's far end", async () => {
    await newPage();
    await openTable();

    await tick(1).hover();
    await page.mouse.down();
    await tick(2).hover();
    await page.mouse.up();
    await expect(rowSelectionStatus().textContent()).resolves.toBe(
      "2 rows selected",
    );
    await expect(selectedRowIndexes()).resolves.toEqual([1, 2]);

    await page.keyboard.press("Shift+ArrowDown");
    await expect(rowSelectionStatus().textContent()).resolves.toBe(
      "3 rows selected",
    );
    // Extended from the far end (row 2), not the start: rows 1-3, not 0-2.
    await expect(selectedRowIndexes()).resolves.toEqual([1, 2, 3]);
  });

  // Regression guard: this already worked before the review round (the header
  // cell is its own hover group); it keeps the hint from silently breaking.
  it("hovering the select-all header cell shows its empty box", async () => {
    await newPage();
    await openTable();

    const headerBox = page.locator(
      'th[aria-label="Row selection"] [aria-hidden="true"][role="checkbox"], th[aria-label="Row selection"] button[aria-hidden="true"]',
    );
    const opacity = () =>
      headerBox
        .first()
        .evaluate((element) => Number(getComputedStyle(element).opacity));

    await cell(2, "name").hover();
    await page.waitForTimeout(300);
    expect(await opacity()).toBe(0);

    await page.locator('th[aria-label="Row selection"]').hover();
    await page.waitForTimeout(300);
    expect(await opacity()).toBeGreaterThan(0);
  });

  it("Shift+Space selects the focused row and Cmd/Ctrl+Shift+Down extends to the last row", async () => {
    await newPage();
    await openTable();

    const rowCount = await page
      .locator('td[data-grid-column-id="name"]')
      .count();

    await focusCell(2, "name");
    await page.keyboard.press("Shift+Space");
    await expect(rowSelectionStatus().textContent()).resolves.toBe(
      "1 row selected",
    );

    await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
    await expect(rowSelectionStatus().textContent()).resolves.toBe(
      `${rowCount - 2} rows selected`,
    );
  });
});

describe("cell ranges with a pinned column", () => {
  // Pinning `tier` shows it first, right before id, although it comes after
  // id and name in the table. Ranges, copy and paste must follow the order
  // the grid shows, not the table's column order.
  async function openPinnedTable() {
    await page.goto(
      `${baseUrl}/#table=organizations&schema=public&view=table&pin=tier`,
    );
    await cell(2, "tier").waitFor();
  }

  const displayedColumnIds = (row: number) =>
    page
      .locator(`td[data-grid-row-index="${row}"][data-grid-column-id]`)
      .evaluateAll((cells) =>
        cells
          .map((cell) => (cell as HTMLElement).dataset.gridColumnId ?? "")
          .filter((columnId) => columnId !== "__ps_select"),
      );
  const selectedColumnIds = (row: number) =>
    page
      .locator(`td[data-grid-row-index="${row}"][data-selected="true"]`)
      .evaluateAll((cells) =>
        cells.map((cell) => (cell as HTMLElement).dataset.gridColumnId ?? ""),
      );

  it("Shift+Right from the pinned column selects and copies the next displayed column", async () => {
    await newPage();
    await openPinnedTable();

    const displayed = await displayedColumnIds(2);
    expect(displayed.slice(0, 2)).toEqual(["tier", "id"]);

    await focusCell(2, "tier");
    await page.keyboard.press("Shift+ArrowRight");

    await expect(selectedColumnIds(2)).resolves.toEqual(["tier", "id"]);

    await page.keyboard.press("ControlOrMeta+c");
    const tier = (await cell(2, "tier").textContent())?.trim();
    const id = (await cell(2, "id").textContent())?.trim();
    await expect(
      page.evaluate(() => navigator.clipboard.readText()),
    ).resolves.toBe(`${tier}\t${id}`);
  });

  it("Cmd/Ctrl+Shift+Right from the pinned column selects the whole displayed row", async () => {
    await newPage();
    await openPinnedTable();

    const displayed = await displayedColumnIds(2);

    await focusCell(2, "tier");
    await page.keyboard.press("ControlOrMeta+Shift+ArrowRight");

    await expect(selectedColumnIds(2)).resolves.toEqual(displayed);
  });

  it("a drag from the pinned column selects only the columns it crosses", async () => {
    await newPage();
    await openPinnedTable();

    await cell(1, "tier").hover();
    await page.mouse.down();
    await cell(2, "id").hover();
    await page.mouse.up();

    await expect(selectedColumnIds(1)).resolves.toEqual(["tier", "id"]);
    await expect(selectedColumnIds(2)).resolves.toEqual(["tier", "id"]);
  });

  it("pastes into the displayed columns of the selection", async () => {
    await newPage();
    await openPinnedTable();

    await cell(2, "tier").hover();
    await page.mouse.down();
    await cell(2, "id").hover();
    await page.mouse.up();
    await expect(selectedColumnIds(2)).resolves.toEqual(["tier", "id"]);

    const name = await cell(2, "name").textContent();
    await page.evaluate(() =>
      navigator.clipboard.writeText("enterprise\torg_pasted"),
    );
    await page.keyboard.press("ControlOrMeta+v");
    await page.waitForTimeout(300);

    // Staged only; the test's browser context closes without saving.
    await expect(cell(2, "tier").textContent()).resolves.toContain(
      "enterprise",
    );
    await expect(cell(2, "id").textContent()).resolves.toContain("org_pasted");
    // Nothing spills into a column outside the selection.
    await expect(cell(2, "name").textContent()).resolves.toBe(name);
  });
});

describe("SQL results grid", () => {
  it("Cmd/Ctrl+A selects every result cell without opening an editor", async () => {
    await newPage();
    await page.goto(`${baseUrl}/#view=sql`);

    const editor = page.locator(".cm-content");
    await editor.waitFor();
    await editor.click();
    // The editor starts with a draft; replace it.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("select id, name from organizations order by id");
    await page.getByRole("button", { name: "Run SQL" }).click();

    const firstName = page.locator(
      'td[data-grid-row-index="0"][data-grid-column-id="name"]',
    );
    await firstName.waitFor();

    const secondName = page.locator(
      'td[data-grid-row-index="1"][data-grid-column-id="name"]',
    );
    await firstName.hover();
    await page.mouse.down();
    await secondName.hover();
    await page.mouse.up();

    await page.keyboard.press("ControlOrMeta+a");

    const resultCells = await page
      .locator(
        'tbody td[data-grid-column-id]:not([data-grid-column-id="__ps_select"])',
      )
      .count();
    const selectedCells = await page
      .locator('td[data-selected="true"]')
      .count();

    expect(resultCells).toBeGreaterThan(0);
    expect(selectedCells).toBe(resultCells);
    expect(await editorInput().count()).toBe(0);
  });

  it("copies a selected result range as JSON from the Copy as menu", async () => {
    await newPage();
    await page.goto(`${baseUrl}/#view=sql`);

    const editor = page.locator(".cm-content");
    await editor.waitFor();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("select id, name from organizations order by id");
    await page.getByRole("button", { name: "Run SQL" }).click();

    const resultCell = (row: number, column: string) =>
      page.locator(
        `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
      );
    await resultCell(0, "id").waitFor();

    // No selection, no menu.
    const copyAs = page.getByRole("button", { name: "Copy selection as" });
    expect(await copyAs.count()).toBe(0);

    await resultCell(0, "id").hover();
    await page.mouse.down();
    await resultCell(1, "name").hover();
    await page.mouse.up();

    await copyAs.click();
    await page.getByRole("menuitem", { name: "copy json" }).click();

    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(
        JSON.stringify(
          [
            { id: "org_acme", name: "Acme Labs" },
            { id: "org_atlas", name: "Atlas Robotics" },
          ],
          null,
          2,
        ),
      );
  });
});

describe("copying empty and NULL cells (PRS-1265)", () => {
  // Whatever the user copied before. Copying an empty cell must replace it,
  // or the next paste silently uses this stale value.
  const STALE = "9223372036854775807";
  const readClipboard = () =>
    page.evaluate(() => navigator.clipboard.readText());
  const writeClipboard = (text: string) =>
    page.evaluate((value) => navigator.clipboard.writeText(value), text);

  async function openIncidents(): Promise<number> {
    await page.goto(`${baseUrl}/#table=incidents&schema=public&view=table`);
    // inc_1024 is still open, so its resolved_at is NULL.
    const idCell = page
      .locator('td[data-grid-column-id="id"]')
      .filter({ hasText: "inc_1024" });
    await idCell.waitFor();

    return Number(await idCell.getAttribute("data-grid-row-index"));
  }

  async function runSql(sql: string) {
    await page.goto(`${baseUrl}/#view=sql`);
    const editor = page.locator(".cm-content");
    await editor.waitFor();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(sql);
    await page.getByRole("button", { name: "Run SQL" }).click();
    await page.getByText(/row\(s\) returned/).waitFor();
  }

  it("Cmd/Ctrl+C on a NULL cell replaces what was on the clipboard", async () => {
    await newPage();
    const row = await openIncidents();
    await writeClipboard(STALE);

    await focusCell(row, "resolved_at");
    await page.keyboard.press("ControlOrMeta+c");

    await expect.poll(readClipboard).toBe("");
  });

  it("Cmd/Ctrl+C on a range with empty and NULL cells copies them as empty fields", async () => {
    await newPage();
    await runSql(
      "select 'a' as filled, '' as empty_text, null as null_value, 'z' as last_value",
    );
    await writeClipboard(STALE);

    // Empty and NULL cells stay as empty fields, so the columns still line up
    // when pasted into a spreadsheet.
    await cell(0, "filled").hover();
    await page.mouse.down();
    await cell(0, "last_value").hover();
    await page.mouse.up();
    await page.keyboard.press("ControlOrMeta+c");
    await expect.poll(readClipboard).toBe("a\t\t\tz");
  });

  for (const { label, sql } of [
    { label: "NULL", sql: "select null as only_value" },
    { label: "an empty string", sql: "select '' as only_value" },
  ]) {
    it(`Cmd/Ctrl+C on a selected row whose only cell is ${label} copies an empty value`, async () => {
      await newPage();
      await runSql(sql);
      await writeClipboard(STALE);

      await tick(0).click();
      await expect(rowSelectionStatus().textContent()).resolves.toBe(
        "1 row selected",
      );
      await page.keyboard.press("ControlOrMeta+c");
      await expect.poll(readClipboard).toBe("");
    });
  }

  it("Copy as csv without the header replaces the clipboard for a row whose only cell is NULL", async () => {
    await newPage();
    await runSql("select null as only_value");
    await writeClipboard(STALE);

    await tick(0).click();
    await page.getByRole("button", { name: "Copy selection as" }).click();
    await page
      .getByRole("menuitemcheckbox", { name: "include column header" })
      .click();
    await page.getByRole("menuitem", { name: "copy csv" }).click();
    await expect.poll(readClipboard).toBe("");
  });

  it("Cmd/Ctrl+C with no cell to copy leaves the clipboard alone", async () => {
    await newPage();
    // No rows, so there is no focused or selected cell.
    await runSql("select 'a' as filled where false");
    await writeClipboard(STALE);

    expect(await page.locator("td[data-grid-column-id]").count()).toBe(0);
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("ControlOrMeta+c");
    await page.waitForTimeout(300);

    expect(await readClipboard()).toBe(STALE);
  });

  it("Cmd/Ctrl+C inside an open cell editor copies the editor's text, not the cell", async () => {
    await newPage();
    const row = await openIncidents();
    await writeClipboard(STALE);

    await cell(row, "title").dblclick();
    await editorInput().waitFor();
    await editorInput().fill("draft");
    await editorInput().selectText();
    await page.keyboard.press("ControlOrMeta+c");
    await expect.poll(readClipboard).toBe("draft");

    // Nothing is staged: Escape cancels the edit.
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    expect(await stagedCellCount()).toBe(0);
  });

  // A range left over from a bigger result: the rows it covered are gone.
  async function selectRangeThenShrinkResult() {
    await runSql("select n from generate_series(1, 10) n");
    await cell(5, "n").hover();
    await page.mouse.down();
    await cell(7, "n").hover();
    await page.mouse.up();

    const editor = page.locator(".cm-content");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("select 1 as n");
    await page.getByRole("button", { name: "Run SQL" }).click();
    await page
      .locator('td[data-grid-row-index="1"][data-grid-column-id="n"]')
      .waitFor({ state: "detached" });
  }

  it("Cmd/Ctrl+C on a range whose rows are gone leaves the clipboard alone", async () => {
    await newPage();
    await selectRangeThenShrinkResult();
    await writeClipboard(STALE);

    await page.keyboard.press("ControlOrMeta+c");
    await page.waitForTimeout(300);

    expect(await readClipboard()).toBe(STALE);
  });

  it("Copy as on a range whose rows are gone leaves the clipboard alone", async () => {
    await newPage();
    await selectRangeThenShrinkResult();
    await writeClipboard(STALE);

    const copyAs = page.getByRole("button", { name: "Copy selection as" });

    if ((await copyAs.count()) > 0) {
      await copyAs.click();
      await page
        .getByRole("menuitemcheckbox", { name: "include column header" })
        .click();
      await page.getByRole("menuitem", { name: "copy csv" }).click();
      await page.waitForTimeout(300);
    }

    expect(await readClipboard()).toBe(STALE);
  });

  it("Cmd/Ctrl+C with focus on a toolbar button does not copy the grid's focused cell", async () => {
    await newPage();
    const row = await openIncidents();

    await focusCell(row, "resolved_at");
    await page.getByRole("button", { name: "Add filter" }).focus();
    await writeClipboard(STALE);
    await page.keyboard.press("ControlOrMeta+c");
    await page.waitForTimeout(300);

    expect(await readClipboard()).toBe(STALE);
  });
});
