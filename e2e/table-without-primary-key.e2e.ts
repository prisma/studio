/**
 * Real-browser checks that the table view shows every row of a table without
 * a primary key (PRS-1664).
 *
 * Rows were keyed by their primary key, so in a table without one every row
 * got the same key and the grid kept only the last row, while the footer
 * counted all of them. These tests open such a table, a view over it, a table
 * with a composite primary key, and a table with more than one page of rows,
 * and check what the grid shows, what row selection copies, and paging.
 *
 * They use their own tables and view (`*_e2e_<random id>`), created once and
 * dropped at the end, so no other table is touched. Nothing is written to them
 * from the grid.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save screenshots of the grid.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
} from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";
import { ownTable } from "./own-table";

const SUFFIX = randomUUID().replaceAll("-", "");
const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
const plainTable = ownTable((sql) => runSql(sql), `no_pk_e2e_${SUFFIX}`);
const compositeTable = ownTable(
  (sql) => runSql(sql),
  `composite_pk_e2e_${SUFFIX}`,
);
const pagedTable = ownTable((sql) => runSql(sql), `no_pk_paged_e2e_${SUFFIX}`);
const selectionTable = ownTable(
  (sql) => runSql(sql),
  `no_pk_selection_e2e_${SUFFIX}`,
);
const VIEW = `no_pk_view_e2e_${SUFFIX}`;
let isViewCreated = false;
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext | undefined;
let page: Page;

const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
const rowSelectionStatus = (): Locator =>
  page.locator("[data-row-selection-status]");

/** Runs SQL through the demo's own query endpoint and returns the rows. */
async function runSql<Row = Record<string, unknown>>(
  sql: string,
): Promise<Row[]> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({
      procedure: "query",
      query: { parameters: [], sql },
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const [error, rows] = (await response.json()) as [unknown, Row[]];

  if (!response.ok || error) {
    throw new Error(`SQL failed: ${sql}\n${JSON.stringify(error)}`);
  }

  return rows;
}

async function openTable(name: string, firstColumn: string) {
  context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
  await page.goto(`${baseUrl}/#table=${name}&schema=public&view=table`);
  await cell(0, firstColumn).waitFor();
  // Let every row of the response render before reading the grid.
  await page.waitForTimeout(500);
}

/** The text each row shows in `column`, top to bottom. */
async function columnTexts(column: string): Promise<string[]> {
  const texts = await page
    .locator(`td[data-grid-column-id="${column}"]`)
    .allTextContents();

  return texts.map((text) => text.trim());
}

async function screenshot(name: string) {
  if (!SCREENSHOT_DIR) {
    return;
  }

  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`) });
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();

  await plainTable.create("name text, v double precision");
  // Two identical rows: nothing but their position tells them apart.
  await runSql(
    `insert into public.${plainTable.name} values ('a', 1), ('b', 2), ('b', 2), ('c', 3)`,
  );
  await runSql(
    `create view public.${VIEW} as select * from public.${plainTable.name}`,
  );
  isViewCreated = true;

  await compositeTable.create(
    "a integer, b integer, v text, primary key (a, b)",
  );
  await runSql(
    `insert into public.${compositeTable.name} values (1, 1, 'x'), (1, 2, 'y'), (2, 1, 'z')`,
  );

  await selectionTable.create("name text, v integer");

  await pagedTable.create("name text, n integer");
  await runSql(
    `insert into public.${pagedTable.name} select 'r' || i, i from generate_series(1, 30) as i`,
  );
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();

  if (isViewCreated) {
    await runSql(`drop view if exists public.${VIEW}`).catch(() => {});
  }

  await plainTable.drop();
  await compositeTable.drop();
  await pagedTable.drop();
  await selectionTable.drop();
  demo?.stop();
});

afterEach(async () => {
  await context?.close();
  context = undefined;
});

describe("a table without a primary key", () => {
  it("shows every row, in order, with the count in the footer", async () => {
    await openTable(plainTable.name, "name");
    await screenshot("no-primary-key-table");

    expect(await columnTexts("name")).toEqual(["a", "b", "b", "c"]);
    expect(await columnTexts("v")).toEqual(["1", "2", "2", "3"]);
    await page.getByText("4 rows", { exact: true }).waitFor();
  });

  it("selects and copies every row", async () => {
    await openTable(plainTable.name, "name");

    // The grid opens with the first cell focused, and clicking a focused cell
    // opens its editor, so focus a cell in another column.
    await cell(0, "v").click();
    await page.waitForTimeout(400);
    await page.keyboard.press("Shift+Space");
    await expect
      .poll(() => rowSelectionStatus().textContent())
      .toBe("1 row selected");
    await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
    await expect
      .poll(() => rowSelectionStatus().textContent())
      .toBe("4 rows selected");
    await screenshot("no-primary-key-rows-selected");

    await page.keyboard.press("ControlOrMeta+c");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("a\t1\nb\t2\nb\t2\nc\t3");
  });

  it("shows the rows of the next page when paging", async () => {
    await openTable(pagedTable.name, "name");

    expect(await columnTexts("name")).toEqual(
      Array.from({ length: 25 }, (_, index) => `r${index + 1}`),
    );
    await page.getByText("30 rows", { exact: true }).waitFor();

    await page.getByRole("button", { name: "Go to next page" }).click();
    await cell(0, "name").filter({ hasText: "r26" }).waitFor();
    await page.waitForTimeout(500);
    await screenshot("no-primary-key-second-page");

    expect(await columnTexts("name")).toEqual([
      "r26",
      "r27",
      "r28",
      "r29",
      "r30",
    ]);
  });
  it("shows every row with infinite scroll", async () => {
    await openTable(pagedTable.name, "name");

    await page.getByRole("switch", { name: "Infinite scroll" }).click();
    const grid = cell(0, "name");
    const box = await grid.boundingBox();
    await page.mouse.move(box!.x + 50, box!.y + 200);

    const allNames = Array.from({ length: 30 }, (_, index) => `r${index + 1}`);
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, 2000);
          return await columnTexts("name");
        },
        { timeout: 10_000 },
      )
      .toEqual(allNames);
    await screenshot("no-primary-key-infinite-scroll");
  });
});

describe("row selection in a table without a primary key", () => {
  const selectedRowIndexes = () =>
    page
      .locator('td[data-grid-column-id="__ps_select"]')
      .evaluateAll((cells) =>
        cells
          .filter((cell) => cell.closest("tr")?.dataset.rowSelected === "true")
          .map((cell) => Number((cell as HTMLElement).dataset.gridRowIndex)),
      );

  beforeEach(async () => {
    await runSql(`delete from public.${selectionTable.name}`);
    await runSql(
      `insert into public.${selectionTable.name} values ('a', 1), ('b', 2), ('c', 3)`,
    );
  });

  async function selectRow(row: number) {
    await cell(row, "v").click();
    await page.waitForTimeout(400);
    await page.keyboard.press("Shift+Space");
    await expect
      .poll(() => rowSelectionStatus().textContent())
      .toBe("1 row selected");
  }

  it("stays on the selected row when the table is sorted", async () => {
    await openTable(selectionTable.name, "name");
    await selectRow(0);

    await page.evaluate(() => {
      window.location.hash = `${window.location.hash}&sort=name:desc`;
    });
    await expect.poll(() => columnTexts("name")).toEqual(["c", "b", "a"]);

    await expect.poll(selectedRowIndexes).toEqual([2]);
    await page.keyboard.press("ControlOrMeta+c");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("a\t1");
  });

  it("stays on the selected row when a refresh drops another row", async () => {
    await openTable(selectionTable.name, "name");
    await selectRow(1);

    await runSql(`delete from public.${selectionTable.name} where name = 'a'`);
    await page
      .getByRole("button", { exact: true, name: "Refresh table" })
      .click();
    await expect.poll(() => columnTexts("name")).toEqual(["b", "c"]);

    await expect.poll(selectedRowIndexes).toEqual([0]);
    await page.keyboard.press("ControlOrMeta+c");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("b\t2");
  });
});

describe("a view", () => {
  it("shows every row of the view", async () => {
    await openTable(VIEW, "name");
    await screenshot("no-primary-key-view");

    expect(await columnTexts("name")).toEqual(["a", "b", "b", "c"]);
    await page.getByText("4 rows", { exact: true }).waitFor();
  });
});

describe("a table with a composite primary key", () => {
  it("shows every row, as before", async () => {
    await openTable(compositeTable.name, "v");

    expect(await columnTexts("v")).toEqual(["x", "y", "z"]);
    await page.getByText("3 rows", { exact: true }).waitFor();
  });
});
