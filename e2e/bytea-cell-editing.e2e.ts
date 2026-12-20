/**
 * Real-browser checks for editing a `bytea` cell (PRS-1463).
 *
 * The grid shows a binary value as `\x…` hex, but the editor showed the
 * Buffer JSON (`{"type":"Buffer","data":[0,1]}`), and saving an edit of it
 * wrote the JSON's text into the column as bytes. These tests edit bytea
 * cells in the demo and read the stored bytes back with SQL.
 *
 * They use their own table (`bytea_edit_e2e_<random id>`), reset before each
 * test and dropped at the end, so no other table is written to.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save screenshots of the editor.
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

const TABLE = `bytea_edit_e2e_${randomUUID().replaceAll("-", "")}`;
const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;
const INVALID_MESSAGE =
  "Enter bytes as \\x followed by two hex digits per byte, like \\x48656c6c6f.";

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
const field = (): Locator => editor().locator(":is(input, textarea)");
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

/** The stored bytes of each row as hex, without the `\x`, in id order. */
async function storedHex(): Promise<(string | null)[]> {
  const rows = await runSql<{ hex: string | null }>(
    `select encode(data, 'hex') as hex from public.${TABLE} order by id`,
  );

  return rows.map((row) => row.hex);
}

async function screenshot(name: string) {
  if (!SCREENSHOT_DIR) {
    return;
  }

  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`) });
}

async function openTable() {
  context = await browser.newContext({
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
  await page.goto(`${baseUrl}/#table=${TABLE}&schema=public&view=table`);
  await cell(2, "data").waitFor();
}

async function openEditor(row: number) {
  await cell(row, "data").dblclick();
  await field().waitFor({ timeout: 3000 });
}

/** Replaces the editor's text by typing, like a person would. */
async function typeInEditor(text: string) {
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(text);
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
  await table.create("id integer primary key, data bytea");
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  await table.drop();
  demo?.stop();
});

beforeEach(async () => {
  await runSql(`delete from public.${TABLE}`);
  await runSql(
    `insert into public.${TABLE} (id, data) values (1, '\\x0001'), (2, '\\x48656c6c6f'), (3, null)`,
  );
});

afterEach(async () => {
  await context?.close();
});

describe("editing a bytea cell", () => {
  it("shows the same hex as the grid, and closing it writes nothing", async () => {
    await openTable();

    expect((await cell(0, "data").textContent())?.trim()).toBe("\\x0001");

    await openEditor(0);
    await screenshot("bytea-editor-open");
    expect(await field().inputValue()).toBe("\\x0001");

    await page.keyboard.press("Escape");
    await editor().waitFor({ state: "detached" });
    expect(await stagedCellCount()).toBe(0);

    await openEditor(0);
    await page.keyboard.press("Enter");
    await editor().waitFor({ state: "detached" });
    expect(await stagedCellCount()).toBe(0);
    expect(await storedHex()).toEqual(["0001", "48656c6c6f", null]);
  });

  it("saves exactly the bytes typed as hex", async () => {
    await openTable();
    await openEditor(0);
    await typeInEditor("\\x00ff5c27");
    await page.keyboard.press("Enter");
    await editor().waitFor({ state: "detached" });

    expect(await stagedCellCount()).toBe(1);
    expect((await cell(0, "data").textContent())?.trim()).toBe("\\x00ff5c27");

    await saveStagedRows("Save 1 row");

    await expect
      .poll(() => storedHex(), { timeout: 10_000 })
      .toEqual(["00ff5c27", "48656c6c6f", null]);
    expect((await cell(0, "data").textContent())?.trim()).toBe("\\x00ff5c27");
  });

  it("saves hex typed into a NULL cell as bytes", async () => {
    await openTable();
    await openEditor(2);
    expect(await field().inputValue()).toBe("");
    await page.keyboard.type("\\xcafe");
    await page.keyboard.press("Enter");
    await editor().waitFor({ state: "detached" });
    await saveStagedRows("Save 1 row");

    await expect
      .poll(() => storedHex(), { timeout: 10_000 })
      .toEqual(["0001", "48656c6c6f", "cafe"]);
  });

  it("rejects text that is not hex and stages nothing", async () => {
    await openTable();
    await openEditor(0);
    // The ticket's repro: a character added at the end of the value.
    await page.keyboard.press("End");
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");

    await expect
      .poll(() => editor().getByRole("alert").textContent())
      .toBe(INVALID_MESSAGE);
    await screenshot("bytea-editor-invalid");
    expect(await field().inputValue()).toBe("\\x0001x");
    expect(await stagedCellCount()).toBe(0);

    // Typing again clears the message.
    await page.keyboard.press("Backspace");
    await expect.poll(() => editor().getByRole("alert").count()).toBe(0);

    // Clicking away from an invalid draft closes the editor and stages
    // nothing.
    await page.keyboard.type("zz");
    await page.keyboard.press("Enter");
    await editor().getByRole("alert").waitFor();
    await cell(1, "id").click();
    await editor().waitFor({ state: "detached" });
    expect(await stagedCellCount()).toBe(0);
    expect(await storedHex()).toEqual(["0001", "48656c6c6f", null]);
  });

  it("inserts a row with the bytes typed as hex", async () => {
    await openTable();
    await page.getByRole("button", { name: "Insert row" }).click();
    const insertCell = (column: string) =>
      page.locator(
        `td[data-grid-visual-row-index="0"][data-grid-column-id="${column}"]`,
      );

    await insertCell("id").dblclick();
    await field().click();
    await page.keyboard.type("4");
    // In the insert row, Enter stages the value and may open the next cell.
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await editor().waitFor({ state: "detached" });

    await insertCell("data").dblclick();
    await field().click();
    await page.keyboard.type("\\x00ff");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await editor().waitFor({ state: "detached" });
    expect((await insertCell("data").textContent())?.trim()).toBe("\\x00ff");
    await saveStagedRows("Save 1 row");

    await expect
      .poll(() => storedHex(), { timeout: 10_000 })
      .toEqual(["0001", "48656c6c6f", null, "00ff"]);
  });

  it("rejects the Buffer JSON the editor used to show", async () => {
    await openTable();
    await openEditor(1);
    await typeInEditor('{"type":"Buffer","data":[0,1]} ');
    await page.keyboard.press("Enter");

    await expect
      .poll(() => editor().getByRole("alert").textContent())
      .toBe(INVALID_MESSAGE);
    await page.keyboard.press("Escape");
    await editor().waitFor({ state: "detached" });
    expect(await stagedCellCount()).toBe(0);
    expect(await storedHex()).toEqual(["0001", "48656c6c6f", null]);
  });
});
