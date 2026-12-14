/**
 * Real-browser checks for the save confirmation wording (PRS-1388).
 *
 * Staging a new row, edits to existing rows, or both, then opening the save
 * dialog in the running demo shows that the dialog counts inserts and updates
 * separately. Every test answers "no, keep editing" and never saves, so the
 * demo data does not change.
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
const stagedCellCount = () => page.locator("td.ps-staged-cell").count();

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

async function openTable() {
  context = await browser.newContext({
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
  await page.goto(`${baseUrl}/#table=organizations&schema=public&view=table`);
  await cell(2, "name").waitFor();
}

async function insertRows(count: number) {
  for (let index = 0; index < count; index += 1) {
    await page.getByRole("button", { name: /Insert row/ }).click();
    await page.waitForTimeout(200);
  }
}

/** Stages an edit to each given cell of an existing row. */
async function editCells(cells: Array<[row: number, column: string]>) {
  for (const [row, column] of cells) {
    await cell(row, column).dblclick();
    const input = page.locator(
      '[data-studio-cell-editor="true"] :is(input, textarea)',
    );
    await input.waitFor();
    await input.fill(`changed ${row}`);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
  }

  expect(await stagedCellCount()).toBe(cells.length);
}

/** Stages an edit to the name of each given existing row. */
const editNames = (rows: number[]) =>
  editCells(rows.map((row) => [row, "name"]));

/** Opens the save dialog, reads its question, and backs out without saving. */
async function readSaveQuestion(saveLabel: string) {
  await page.getByRole("button", { exact: true, name: saveLabel }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  const question = (await dialog.locator("p").textContent())?.trim();
  const title = (await dialog.locator("h2").textContent())?.trim();

  await dialog.getByRole("button", { name: "no, keep editing" }).click();
  await dialog.waitFor({ state: "hidden" });

  return { question, title };
}

describe("save confirmation", () => {
  it("says a single new row will be inserted", async () => {
    await openTable();
    await insertRows(1);

    await expect(readSaveQuestion("Save 1 row")).resolves.toEqual({
      question: "Insert 1 new row into the database?",
      title: "Confirm save",
    });
  });

  it("says several new rows will be inserted", async () => {
    await openTable();
    await insertRows(3);

    await expect(readSaveQuestion("Save 3 rows")).resolves.toMatchObject({
      question: "Insert 3 new rows into the database?",
    });
  });

  it("says edited rows will be updated", async () => {
    await openTable();
    await editNames([2, 3]);

    await expect(readSaveQuestion("Save 2 rows")).resolves.toMatchObject({
      question: "Update 2 rows in the database?",
    });
  });

  it("counts an edited row once however many of its cells changed", async () => {
    await openTable();
    await editCells([
      [2, "name"],
      [2, "id"],
    ]);

    await expect(readSaveQuestion("Save 1 row")).resolves.toMatchObject({
      question: "Update 1 row in the database?",
    });
  });

  it("counts inserts and updates separately when both are staged", async () => {
    await openTable();
    await editNames([2, 3]);
    await insertRows(1);

    await expect(readSaveQuestion("Save 3 rows")).resolves.toMatchObject({
      question: "Insert 1 row and update 2 rows in the database?",
    });
  });
});
