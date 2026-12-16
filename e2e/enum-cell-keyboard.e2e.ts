/**
 * Real-browser checks that an enum cell can be edited from the keyboard
 * (PRS-1377).
 *
 * The enum editor showed its values as a row of buttons. The arrow keys did
 * not move between them, and Enter closed the editor without picking the
 * focused value, so changing an enum needed the mouse. happy-dom cannot show
 * this: it needs real focus, real key presses and the browser's default
 * button behaviour.
 *
 * It uses its own enum type and table (`*_e2e_<random id>`), created once and
 * dropped at the end. Edits are only ever staged, never saved, and each test
 * gets a fresh browser context, so staged edits are thrown away.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show the test fails there.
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
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";
import { ownTable } from "./own-table";

const SUFFIX = randomUUID().replaceAll("-", "").slice(0, 12);
const ENUM_TYPE = `invoice_status_e2e_${SUFFIX}`;

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
const table = ownTable((sql) => runSql(sql), `enum_keyboard_e2e_${SUFFIX}`);
let isEnumCreated = false;
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext | undefined;
let page: Page;

const cell = (column: string): Locator =>
  page.locator(`td[data-grid-row-index="0"][data-grid-column-id="${column}"]`);
const editor = (): Locator => page.locator('[data-studio-cell-editor="true"]');
const stagedCellCount = () => page.locator("td.ps-staged-cell").count();

/**
 * What has keyboard focus: "grid", "option:<text>" for anything in the cell
 * editor, or the tag name of anything else.
 */
const focused = () =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;

    if (!element || element === document.body) {
      return "body";
    }

    if (element.matches('[data-grid-scroll-container="true"]')) {
      return "grid";
    }

    if (element.closest('[data-studio-cell-editor="true"]')) {
      return `option:${element.textContent?.trim()}`;
    }

    return element.tagName.toLowerCase();
  });

/** Runs SQL through the demo's own query endpoint and returns the rows. */
async function runSql(sql: string): Promise<unknown[]> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({
      procedure: "query",
      query: { parameters: [], sql },
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const [error, rows] = (await response.json()) as [unknown, unknown[]];

  if (!response.ok || error) {
    throw new Error(`SQL failed: ${sql}\n${JSON.stringify(error)}`);
  }

  return rows;
}

/**
 * Focuses a cell with a click, waits past the typing-to-edit grace period,
 * and opens its editor with Enter, as a keyboard user would.
 */
async function openEditorWithKeyboard(column: string) {
  await cell(column).click();
  await page.waitForTimeout(400);
  await page.keyboard.press("Enter");
  await editor().waitFor();
  // Let the popover move focus into the editor.
  await page.waitForTimeout(200);
}

async function editorIsClosed() {
  await editor().waitFor({ state: "detached" });
  // The editor closes before focus settles back on the grid.
  await page.waitForTimeout(200);
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();

  await runSql(
    `create type public.${ENUM_TYPE} as enum ('draft', 'open', 'paid', 'void')`,
  );
  isEnumCreated = true;
  await table.create(
    `id serial primary key, status public.${ENUM_TYPE} not null default 'open', note_status public.${ENUM_TYPE}, is_paid boolean not null default false`,
  );
  await runSql(`insert into public.${table.name} default values`);
}, DEMO_START_TIMEOUT_MS + 30_000);

afterEach(async () => {
  await context?.close();
  context = undefined;
});

afterAll(async () => {
  await browser?.close();
  await table.drop();

  if (isEnumCreated) {
    await runSql(`drop type if exists public.${ENUM_TYPE}`).catch(() => {});
  }

  demo?.stop();
});

async function openTable() {
  context = await browser.newContext({
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
  await page.goto(`${baseUrl}/#table=${table.name}&schema=public&view=table`);
  await cell("status").waitFor();
}

describe("enum cell editor from the keyboard", () => {
  it("opens with focus on the cell's current value", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    expect(await focused()).toBe("option:open");
  });

  it("arrow keys move to another value and Enter stages it", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    await page.keyboard.press("ArrowDown");
    expect(await focused()).toBe("option:paid");
    await page.keyboard.press("ArrowDown");
    expect(await focused()).toBe("option:void");

    await page.keyboard.press("Enter");
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("void");
    expect(await stagedCellCount()).toBe(1);
    // Like every other cell editor, Enter hands focus back to the grid.
    expect(await focused()).toBe("grid");
  });

  it("keys pressed straight after each other all count", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    // No pause between the keys: an Enter that arrives right after an arrow
    // must stage the value the arrow moved to.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("void");
    expect(await stagedCellCount()).toBe(1);
  });

  it("arrow keys move both ways and the up arrow wraps to the last value", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    await page.keyboard.press("ArrowUp");
    expect(await focused()).toBe("option:draft");
    await page.keyboard.press("ArrowUp");
    expect(await focused()).toBe("option:void");
    await page.keyboard.press("ArrowLeft");
    expect(await focused()).toBe("option:paid");

    await page.keyboard.press("Enter");
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("paid");
    expect(await stagedCellCount()).toBe(1);
  });

  it("reaches (NULL) in a nullable enum column", async () => {
    await openTable();
    await openEditorWithKeyboard("note_status");

    // The cell is NULL, so focus starts on (NULL).
    expect(await focused()).toBe("option:(NULL)");
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toBe("option:draft");
    await page.keyboard.press("Enter");
    await editorIsClosed();

    expect(await cell("note_status").textContent()).toBe("draft");
    expect(await stagedCellCount()).toBe(1);
  });

  it("picks a value in the insert row and can go back to the default", async () => {
    await openTable();
    await page.getByRole("button", { name: "Insert row" }).click();
    const insertCell = page.locator(
      'td[data-grid-visual-row-index="0"][data-grid-column-id="status"]',
    );
    await insertCell.dblclick();
    await editor().waitFor();
    await page.waitForTimeout(200);

    // Untouched: the database default decides, so focus starts there.
    expect(await focused()).toBe("option:(default value)");
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toBe("option:draft");
    await page.keyboard.press("Enter");
    await editorIsClosed();
    expect(await insertCell.innerText()).toBe("draft");

    // Focus is back on the cell, so Enter reopens its editor.
    await page.keyboard.press("Enter");
    await editor().waitFor();
    await page.waitForTimeout(200);
    expect(await focused()).toBe("option:draft");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await editorIsClosed();
    expect(await insertCell.innerText()).toContain("(default)");
  });

  it("arrow keys still work after clicking empty space between the values", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    // The values sit in a padded, wrapping row; a click on its empty end
    // focuses the row itself rather than a value.
    const values = editor().getByRole("group");
    const box = await values.boundingBox();

    if (!box) {
      throw new Error("The values row has no box");
    }

    await page.mouse.click(box.x + box.width - 4, box.y + box.height - 4);
    await page.keyboard.press("ArrowDown");
    expect(await focused()).toBe("option:paid");

    await page.keyboard.press("Enter");
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("paid");
    expect(await stagedCellCount()).toBe(1);
  });

  it("Escape closes without changing the value", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("open");
    expect(await stagedCellCount()).toBe(0);
    expect(await focused()).toBe("grid");
  });

  it("Enter without moving stages nothing", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    await page.keyboard.press("Enter");
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("open");
    expect(await stagedCellCount()).toBe(0);
    expect(await focused()).toBe("grid");
  });

  it("Tab stages the value the arrow keys moved to", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Tab");
    // Tab moves editing on to the next column, as in every cell editor.
    await page.keyboard.press("Escape");
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("paid");
    expect(await stagedCellCount()).toBe(1);
  });

  it("Cmd/Ctrl+arrow stages the value the arrow keys moved to", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    await page.keyboard.press("ArrowDown");
    // Moves editing on to the next column, as in every cell editor.
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await page.keyboard.press("Escape");
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("paid");
    expect(await stagedCellCount()).toBe(1);
  });

  it("clicking outside stages the value the arrow keys moved to", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    await page.keyboard.press("ArrowDown");
    await page.mouse.click(700, 700);
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("paid");
    expect(await stagedCellCount()).toBe(1);
  });

  it("clicking a value still picks it", async () => {
    await openTable();
    await openEditorWithKeyboard("status");

    await editor().getByText("draft", { exact: true }).click();
    await page.keyboard.press("Enter");
    await editorIsClosed();

    expect(await cell("status").textContent()).toBe("draft");
    expect(await stagedCellCount()).toBe(1);
  });

  it("a boolean cell still toggles with Space and stages with Enter", async () => {
    await openTable();
    await openEditorWithKeyboard("is_paid");

    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    await editorIsClosed();

    expect(await cell("is_paid").textContent()).toBe("true");
    expect(await stagedCellCount()).toBe(1);
    expect(await focused()).toBe("grid");
  });
});
