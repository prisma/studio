/**
 * Real-browser checks for `NaN`, `Infinity` and `-Infinity` in floating-point
 * and numeric columns (PRS-1220).
 *
 * Query results reach the browser as JSON, which has no NaN or Infinity, so
 * the table once showed these values as NULL. These tests open a table that
 * holds them, read what each cell shows, and save an edit to another column
 * of such a row, checking with SQL that the special value is still stored.
 *
 * They use their own table (`special_floats_e2e_<random id>`), reset before
 * each test and dropped at the end, so no other table is written to.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save screenshots of the table and SQL view.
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

const TABLE = `special_floats_e2e_${randomUUID().replaceAll("-", "")}`;
const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
const table = ownTable((sql) => runSql(sql), TABLE);
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext;
let page: Page;

const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
const editor = (): Locator => page.locator('[data-studio-cell-editor="true"]');
const stagedCellCount = () => page.locator("td.ps-staged-cell").count();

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

async function resetTable() {
  await runSql(`delete from public.${TABLE}`);
  await runSql(`
    insert into public.${TABLE} (id, name, v, r, n) values
      (1, 'nan', 'NaN', 'NaN', 'NaN'),
      (2, 'inf', 'Infinity', 'Infinity', 'Infinity'),
      (3, 'neg', '-Infinity', '-Infinity', '-Infinity'),
      (4, 'x', 1.5, 2.5, 3.5),
      (5, 'missing', null, null, null)
  `);
}

async function openTable() {
  context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
  await page.goto(`${baseUrl}/#table=${TABLE}&schema=public&view=table`);
  await cell(4, "name").waitFor();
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

/** Saves the staged rows to the database through the save dialog. */
async function saveStagedRows(label: string) {
  await page.getByRole("button", { exact: true, name: label }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "yes, write to db" }).click();
  await dialog.waitFor({ state: "hidden" });
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();
  await table.create(
    "id integer primary key, name text, v double precision, r real, n numeric",
  );
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  await table.drop();
  demo?.stop();
});

beforeEach(async () => {
  await resetTable();
});

afterEach(async () => {
  await context?.close();
});

describe("NaN and infinite values", () => {
  it.each(["v", "r", "n"])(
    "the table view shows them in column %s, and NULL only for NULL",
    async (column) => {
      await openTable();
      await screenshot(`table-view-${column}`);

      expect(await columnTexts(column)).toEqual([
        "NaN",
        "Infinity",
        "-Infinity",
        column === "v" ? "1.5" : column === "r" ? "2.5" : "3.5",
        "NULL",
      ]);
      // A NULL cell renders its label as <code>; the special values are
      // plain text, so they never look like missing data.
      for (const row of [0, 1, 2]) {
        expect(await cell(row, column).locator("code").count()).toBe(0);
      }
      expect(await cell(4, column).locator("code").count()).toBe(1);
    },
  );

  it("the SQL view shows them in query results", async () => {
    context = await browser.newContext({
      viewport: { height: 900, width: 1440 },
    });
    page = await context.newPage();
    await page.goto(`${baseUrl}/#view=sql&schema=public`);
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(
      `select name, v, r from public.${TABLE} order by id`,
    );
    await page.getByRole("button", { name: "Run SQL" }).click();
    await page.locator('td[data-grid-column-id="v"]').nth(4).waitFor();
    await screenshot("sql-view");

    expect(await columnTexts("v")).toEqual([
      "NaN",
      "Infinity",
      "-Infinity",
      "1.5",
      "NULL",
    ]);
    expect(await columnTexts("r")).toEqual([
      "NaN",
      "Infinity",
      "-Infinity",
      "2.5",
      "NULL",
    ]);
  });

  it("opening the editor shows the stored value and closing it stages nothing", async () => {
    await openTable();
    await cell(0, "v").dblclick();
    const input = editor().locator("input");
    await input.waitFor({ timeout: 3000 });

    expect(await input.inputValue()).toBe("NaN");

    await page.keyboard.press("Enter");
    await editor().waitFor({ state: "detached" });
    expect(await stagedCellCount()).toBe(0);
  });

  it("saving an edit to another column of the row keeps them stored", async () => {
    await openTable();

    for (const row of [0, 1, 2]) {
      await cell(row, "name").dblclick();
      await editor().locator(":is(input, textarea)").waitFor({ timeout: 3000 });
      await page.keyboard.press("End");
      await page.keyboard.type(" (renamed)");
      await page.keyboard.press("Enter");
      await editor().waitFor({ state: "detached" });
    }

    expect(await stagedCellCount()).toBe(3);
    await saveStagedRows("Save 3 rows");

    await expect
      .poll(
        () =>
          runSql(
            `select name, v::text as v, r::text as r, n::text as n from public.${TABLE} where id <= 3 order by id`,
          ),
        { timeout: 10_000 },
      )
      .toEqual([
        { n: "NaN", name: "nan (renamed)", r: "NaN", v: "NaN" },
        { n: "Infinity", name: "inf (renamed)", r: "Infinity", v: "Infinity" },
        {
          n: "-Infinity",
          name: "neg (renamed)",
          r: "-Infinity",
          v: "-Infinity",
        },
      ]);
    expect(await columnTexts("v")).toEqual([
      "NaN",
      "Infinity",
      "-Infinity",
      "1.5",
      "NULL",
    ]);
  });

  it.each([
    { label: "Infinity", sourceRow: 1 },
    { label: "-Infinity", sourceRow: 2 },
  ])(
    "copying $label and pasting it keeps $label stored",
    async ({ label, sourceRow }) => {
      await openTable();

      // Pasting a cell's own value back changes nothing.
      await cell(sourceRow, "v").click();
      await page.keyboard.press("ControlOrMeta+c");
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(label);
      await page.keyboard.press("ControlOrMeta+v");
      await page.waitForTimeout(300);
      expect(await stagedCellCount()).toBe(0);

      // Pasting it over the finite value in row 4 saves the special value.
      await cell(3, "v").click();
      await page.keyboard.press("ControlOrMeta+v");
      await cell(3, "v").and(page.locator(".ps-staged-cell")).waitFor();
      expect(await stagedCellCount()).toBe(1);
      await saveStagedRows("Save 1 row");

      await expect
        .poll(
          () =>
            runSql(
              `select id, v::text as v from public.${TABLE} where id in (${sourceRow + 1}, 4) order by id`,
            ),
          { timeout: 10_000 },
        )
        .toEqual([
          { id: sourceRow + 1, v: label },
          { id: 4, v: label },
        ]);
    },
  );
});
