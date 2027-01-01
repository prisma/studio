/**
 * Real-browser checks for copying and pasting cells whose text has line
 * breaks or tabs (PRS-1584).
 *
 * Spreadsheets put a multi-line cell on the clipboard as a quoted field,
 * `"Line one\nLine two"`. Studio split that at the line break, so pasting it
 * into two cells saved `"Line one` in one row and `Line two"` in the next,
 * quotes included. Copying a multi-line cell put the raw text on the
 * clipboard, so it spread over several cells when pasted. These tests copy
 * and paste with the real keyboard, save, and read the stored text back with
 * SQL.
 *
 * They use their own table (`multiline_clipboard_e2e_<random id>`), reset
 * before each test and dropped at the end, so no other table is written to.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { randomUUID } from "node:crypto";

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

const TABLE = `multiline_clipboard_e2e_${randomUUID().replaceAll("-", "")}`;
const MULTILINE = "Line 1\nLine 2\tTabbed\n\nAfter blank";
const QUOTED_MULTILINE = '"Line 1\nLine 2\tTabbed\n\nAfter blank"';

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
const table = ownTable((sql) => runSql(sql), TABLE);
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext;
let page: Page;

// Grid rows count from 0: grid row 0 is id 1.
const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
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

/** Each row's id, description and note, in id order. */
async function stored(): Promise<[number, string | null, string | null][]> {
  const rows = await runSql<{
    description: string | null;
    id: number;
    note: string | null;
  }>(`select id, description, note from public.${TABLE} order by id`);

  return rows.map((row) => [Number(row.id), row.description, row.note]);
}

const UNCHANGED: [number, string | null, string | null][] = [
  [1, "a", "x"],
  [2, "b", "y"],
  [3, MULTILINE, "z"],
];

async function newPage() {
  context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
}

async function openTable() {
  await newPage();
  await page.goto(`${baseUrl}/#table=${TABLE}&schema=public&view=table`);
  await cell(2, "description").waitFor();
}

/** Clicks a cell that is not focused yet, which focuses it. */
async function focusCell(row: number, column: string) {
  await cell(row, column).click();
  await page.waitForTimeout(300);
}

async function setClipboard(text: string) {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
}

async function readClipboard() {
  return await page.evaluate(() => navigator.clipboard.readText());
}

/**
 * Copies with the keyboard. The clipboard first holds a marker, so a copy
 * that never happened can't pass on an earlier test's clipboard.
 */
async function copy() {
  await setClipboard("nothing copied");
  await page.keyboard.press("ControlOrMeta+c");
  await page.waitForTimeout(300);
}

async function paste() {
  await page.keyboard.press("ControlOrMeta+v");
  await page.waitForTimeout(500);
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
  await table.create("id integer primary key, description text, note text");
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  await table.drop();
  demo?.stop();
});

beforeEach(async () => {
  await runSql(`delete from public.${TABLE}`);
  await runSql(
    `insert into public.${TABLE} (id, description, note) values (1, 'a', 'x'), (2, 'b', 'y'), (3, E'Line 1\\nLine 2\\tTabbed\\n\\nAfter blank', 'z')`,
  );
});

afterEach(async () => {
  await context?.close();
});

describe("copying and pasting text with line breaks and tabs", () => {
  it("saves a quoted multi-line cell pasted into a range as that text in every cell", async () => {
    await openTable();
    await setClipboard('"Line one\nLine two"');
    await focusCell(0, "description");
    await cell(1, "description").click({ modifiers: ["Shift"] });
    await paste();

    expect(await stagedCellCount()).toBe(2);

    await saveStagedRows("Save 2 rows");

    await expect
      .poll(() => stored(), { timeout: 10_000 })
      .toEqual([
        [1, "Line one\nLine two", "x"],
        [2, "Line one\nLine two", "y"],
        UNCHANGED[2],
      ]);
  });

  it("saves a quoted multi-line cell pasted into the focused cell", async () => {
    await openTable();
    await setClipboard('"He said ""hi""\nbye"');
    await focusCell(1, "note");
    await paste();

    expect(await stagedCellCount()).toBe(1);

    await saveStagedRows("Save 1 row");

    await expect
      .poll(() => stored(), { timeout: 10_000 })
      .toEqual([UNCHANGED[0], [2, "b", 'He said "hi"\nbye'], UNCHANGED[2]]);
  });

  it("copies a multi-line cell as a quoted field and pastes it back exactly", async () => {
    await openTable();
    await focusCell(2, "description");
    await copy();

    expect(await readClipboard()).toBe(QUOTED_MULTILINE);

    await focusCell(0, "note");
    await paste();
    await saveStagedRows("Save 1 row");

    await expect
      .poll(() => stored(), { timeout: 10_000 })
      .toEqual([[1, "a", MULTILINE], UNCHANGED[1], UNCHANGED[2]]);
  });

  it("copies a range with a multi-line cell and pastes it back in the same shape", async () => {
    await openTable();
    await focusCell(1, "description");
    await cell(2, "note").click({ modifiers: ["Shift"] });
    await copy();

    expect(await readClipboard()).toBe(`b\ty\n${QUOTED_MULTILINE}\tz`);

    await focusCell(0, "description");
    await cell(1, "note").click({ modifiers: ["Shift"] });
    await paste();

    expect(await stagedCellCount()).toBe(4);

    await saveStagedRows("Save 2 rows");

    await expect
      .poll(() => stored(), { timeout: 10_000 })
      .toEqual([[1, "b", "y"], [2, MULTILINE, "z"], UNCHANGED[2]]);
  });

  it("copies text with quotes but no line break or tab as it is", async () => {
    await runSql(
      `update public.${TABLE} set description = '{"a":1}', note = 'He said "hi"' where id = 1`,
    );
    await openTable();
    await focusCell(0, "description");
    await copy();

    expect(await readClipboard()).toBe('{"a":1}');

    await focusCell(0, "note");
    await copy();

    expect(await readClipboard()).toBe('He said "hi"');
  });

  it("copies a multi-line cell from SQL view results as a quoted field", async () => {
    await newPage();
    await page.goto(`${baseUrl}/#view=sql&schema=public`);
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(
      `select description from public.${TABLE} order by id`,
    );
    await page.getByRole("button", { name: "Run SQL" }).click();
    const result = page.locator('td[data-grid-column-id="description"]').nth(2);
    await result.waitFor();
    await setClipboard("nothing copied");
    await result.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy" }).click();

    await expect.poll(() => readClipboard()).toBe(QUOTED_MULTILINE);
  });
});
