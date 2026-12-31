/**
 * Real-browser checks for pasting into a `bytea` cell (PRS-2090).
 *
 * Copying a bytea cell puts its `\x…` hex on the clipboard, but pasting that
 * into another bytea cell staged the text, and saving stored the text's own
 * bytes (`5c7830616666` for `\x0aff`). The staged cell showed `\x0aff`, so
 * nothing looked wrong. These tests copy and paste with the real keyboard,
 * save, and read the stored bytes back with SQL.
 *
 * They use their own table (`bytea_paste_e2e_<random id>`), reset before each
 * test and dropped at the end, so no other table is written to.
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

const TABLE = `bytea_paste_e2e_${randomUUID().replaceAll("-", "")}`;
const HINT =
  "Binary cells take bytes as \\x followed by two hex digits per byte, like \\x48656c6c6f.";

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
const insertCell = (column: string): Locator =>
  page.locator(
    `td[data-grid-visual-row-index="0"][data-grid-column-id="${column}"]`,
  );
const editor = (): Locator => page.locator('[data-studio-cell-editor="true"]');
const field = (): Locator => editor().locator(":is(input, textarea)");
const stagedCellCount = () => page.locator("td.ps-staged-cell").count();
// Sonner stacks toasts with the newest in front and hides the text of the
// ones behind it (opacity 0) until the stack is hovered.
const toasts = (): Locator => page.locator("[data-sonner-toast]");
const frontToast = (): Locator =>
  page.locator('[data-sonner-toast][data-front="true"]');
const cellText = async (locator: Locator) =>
  (await locator.textContent())?.trim();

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

/** Each row's stored bytes as hex (without `\x`) and label, in id order. */
async function stored(): Promise<[number, string | null, string | null][]> {
  const rows = await runSql<{
    hex: string | null;
    id: number;
    label: string | null;
  }>(
    `select id, encode(data, 'hex') as hex, label from public.${TABLE} order by id`,
  );

  return rows.map((row) => [Number(row.id), row.hex, row.label]);
}

const UNCHANGED: [number, string | null, string | null][] = [
  [1, "0aff", "a"],
  [2, "00", "b"],
  [3, "00", "c"],
  [4, null, "d"],
];

async function openTable() {
  context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
  await page.goto(`${baseUrl}/#table=${TABLE}&schema=public&view=table`);
  await cell(3, "data").waitFor();
}

/** Clicks a cell that is not focused yet, which focuses it. */
async function focusCell(row: number, column: string) {
  await cell(row, column).click();
  await page.waitForTimeout(300);
}

/** Copies the `data` cell of the first row (`\x0aff`) with the keyboard. */
async function copyFirstBytes() {
  await focusCell(0, "data");
  await page.keyboard.press("ControlOrMeta+c");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("\\x0aff");
}

async function setClipboard(text: string) {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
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
  await table.create("id integer primary key, data bytea, label text");
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  await table.drop();
  demo?.stop();
});

beforeEach(async () => {
  await runSql(`delete from public.${TABLE}`);
  await runSql(
    `insert into public.${TABLE} (id, data, label) values (1, '\\x0aff', 'a'), (2, '\\x00', 'b'), (3, '\\x00', 'c'), (4, null, 'd')`,
  );
});

afterEach(async () => {
  await context?.close();
});

describe("pasting into a bytea cell", () => {
  it("saves a copied bytea cell pasted into another as the same bytes", async () => {
    await openTable();
    await copyFirstBytes();
    await focusCell(1, "data");
    await paste();

    expect(await stagedCellCount()).toBe(1);
    expect(await cellText(cell(1, "data"))).toBe("\\x0aff");

    await saveStagedRows("Save 1 row");

    await expect
      .poll(() => stored(), { timeout: 10_000 })
      .toEqual([[1, "0aff", "a"], [2, "0aff", "b"], ...UNCHANGED.slice(2)]);
  });

  it("refuses pasted text that isn't hex and stages nothing", async () => {
    await openTable();

    await focusCell(1, "data");

    for (const text of ["hello", "0aff", '{"type":"Buffer","data":[1,2]}']) {
      await setClipboard(text);
      await paste();

      expect(await stagedCellCount()).toBe(0);
      expect(await cellText(cell(1, "data"))).toBe("\\x00");
      await page
        .getByText(`Couldn't paste into 1 binary cell in "data". ${HINT}`)
        .first()
        .waitFor();
    }

    // Nothing was staged, so no toast says otherwise.
    expect(
      await toasts().filter({ hasText: "Bulk paste staged" }).count(),
    ).toBe(0);
    expect(await stored()).toEqual(UNCHANGED);
  });

  it("fills a selected range, NULL cell included, with copied bytes", async () => {
    await openTable();
    await copyFirstBytes();
    await focusCell(1, "data");
    await cell(3, "data").click({ modifiers: ["Shift"] });
    await paste();

    expect(await stagedCellCount()).toBe(3);

    await saveStagedRows("Save 3 rows");

    await expect
      .poll(() => stored(), { timeout: 10_000 })
      .toEqual([
        [1, "0aff", "a"],
        [2, "0aff", "b"],
        [3, "0aff", "c"],
        [4, "0aff", "d"],
      ]);
  });

  it("pastes a range: stages the hex and the text, and leaves a binary cell it can't read alone", async () => {
    await openTable();
    await setClipboard("\\x0102\tnew-b\nnot hex\tnew-c");
    await focusCell(1, "data");
    await cell(2, "label").click({ modifiers: ["Shift"] });
    await paste();

    // One toast says both what was refused and what was staged, in front
    // and readable without hovering the toast stack.
    await frontToast()
      .locator("[data-title]")
      .getByText(`Couldn't paste into 1 binary cell in "data". ${HINT}`)
      .waitFor();
    expect(await frontToast().getAttribute("data-type")).toBe("error");
    await frontToast()
      .locator("[data-description]")
      .getByText("Bulk paste staged for 2 rows.", { exact: true })
      .waitFor();
    expect(await toasts().count()).toBe(1);
    expect(await stagedCellCount()).toBe(3);
    expect(await cellText(cell(1, "data"))).toBe("\\x0102");
    expect(await cellText(cell(2, "data"))).toBe("\\x00");
    expect(
      await cell(2, "data").evaluate((node) =>
        node.classList.contains("ps-staged-cell"),
      ),
    ).toBe(false);

    await saveStagedRows("Save 2 rows");

    await expect
      .poll(() => stored(), { timeout: 10_000 })
      .toEqual([
        [1, "0aff", "a"],
        [2, "0102", "new-b"],
        [3, "00", "new-c"],
        [4, null, "d"],
      ]);
  });

  it("doesn't count cells pasted with the values they already hold as staged", async () => {
    await openTable();
    // Grid rows 0 and 1 hold labels "a" and "b", so pasting them back changes
    // nothing, and the binary cells refuse text that isn't hex.
    await setClipboard("not hex\ta\nnot hex\tb");
    await focusCell(0, "data");
    await cell(1, "label").click({ modifiers: ["Shift"] });
    await paste();

    await frontToast()
      .locator("[data-title]")
      .getByText(`Couldn't paste into 2 binary cells in "data". ${HINT}`)
      .waitFor();
    expect(await frontToast().locator("[data-description]").count()).toBe(0);
    expect(await toasts().count()).toBe(1);
    expect(await stagedCellCount()).toBe(0);
    expect(await stored()).toEqual(UNCHANGED);
  });

  it("shows no toast when the pasted cell already holds the value", async () => {
    await openTable();
    // Grid row 0's label is "a".
    await setClipboard("a");
    await focusCell(0, "label");
    await paste();
    await page.waitForTimeout(1000);

    expect(await editor().count()).toBe(0);
    expect(await stagedCellCount()).toBe(0);
    expect(await toasts().count()).toBe(0);
  });

  it("saves bytes pasted into a new row's editor, and a paste onto its cell stages nothing", async () => {
    await openTable();
    await copyFirstBytes();
    await page.getByRole("button", { name: "Insert row" }).click();
    await insertCell("data").waitFor();

    // A paste onto a focused cell of the new row is not taken, as on main.
    // The new row's own cells count as staged, so compare before and after.
    await insertCell("data").click();
    await page.waitForTimeout(300);
    const stagedBefore = await stagedCellCount();
    const textBefore = await cellText(insertCell("data"));
    await paste();
    expect(await stagedCellCount()).toBe(stagedBefore);
    expect(await cellText(insertCell("data"))).toBe(textBefore);

    // Pasted into the cell's editor, the hex is read like typed hex.
    await insertCell("data").dblclick();
    await field().waitFor();
    await page.keyboard.press("ControlOrMeta+v");
    expect(await field().inputValue()).toBe("\\x0aff");
    await page.keyboard.press("Enter");
    await editor().waitFor({ state: "detached" });

    await insertCell("id").dblclick();
    await field().waitFor();
    await field().fill("5");
    await page.keyboard.press("Enter");
    await editor().waitFor({ state: "detached" });

    await saveStagedRows("Save 1 row");

    await expect
      .poll(() => stored(), { timeout: 10_000 })
      .toEqual([...UNCHANGED, [5, "0aff", null]]);
  });
});
