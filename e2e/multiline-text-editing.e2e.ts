/**
 * Real-browser checks for editing multi-line text (PRS-1239).
 *
 * A single-line `<input>` silently drops the line breaks from its value, and
 * jsdom/happy-dom do not, so only a real browser shows whether an edit keeps
 * them. These tests edit cells with real key presses, save to the demo
 * database, and read the saved value back with SQL.
 *
 * They use their own table (`multiline_text_e2e_<random id>`), reset before each
 * test and dropped at the end, so the demo's seeded tables, and any other
 * table, are never written to.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save a screenshot of the open editor.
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

const TABLE = `multiline_text_e2e_${randomUUID().replaceAll("-", "")}`;
const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;

const THREE_LINES = "Line one\nLine two\nLine three";
const CRLF_LINES = "Alpha\r\nBeta\r\nGamma";
const EDGE_LINES = "\nStarts and ends with a line break\n";
const SINGLE_LINE = "Just one line";
const LONG_TEXT = Array.from(
  { length: 12 },
  (_, index) =>
    `Sentence ${index + 1} of a long note that keeps going for a while.`,
).join(" ");

// Grid rows follow the primary key, so row index = id - 1.
const ROWS: Array<{ body: string; id: number }> = [
  { body: THREE_LINES, id: 1 },
  { body: CRLF_LINES, id: 2 },
  { body: SINGLE_LINE, id: 3 },
  { body: LONG_TEXT, id: 4 },
  { body: EDGE_LINES, id: 5 },
];

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let tableCreated = false;
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext;
let page: Page;

const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
const editor = (): Locator => page.locator('[data-studio-cell-editor="true"]');
// On main the text editor is an <input>; this branch uses a <textarea>.
const field = (): Locator => editor().locator(":is(input, textarea)");
const stagedCellCount = () => page.locator("td.ps-staged-cell").count();

/** Writes a JS string as a SQL literal that keeps CR and LF exactly. */
function sqlText(value: string): string {
  const parts = value.split(/(\r|\n)/).filter((part) => part !== "");

  return parts
    .map((part) =>
      part === "\r"
        ? "chr(13)"
        : part === "\n"
          ? "chr(10)"
          : `'${part.replaceAll("'", "''")}'`,
    )
    .join(" || ");
}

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

async function storedBody(id: number): Promise<string | null> {
  const [row] = await runSql<{ body: string | null }>(
    `select body from public.${TABLE} where id = ${id}`,
  );

  return row?.body ?? null;
}

/** Waits until the saved body of row `id` equals `expected`. */
async function expectStoredBody(id: number, expected: string | null) {
  await expect.poll(() => storedBody(id), { timeout: 10_000 }).toBe(expected);
}

async function resetTable() {
  await runSql(`delete from public.${TABLE}`);
  await runSql(
    `insert into public.${TABLE} (id, body, code) values ${ROWS.map(
      (row) =>
        `(${row.id}, ${sqlText(row.body)}, '00000000-0000-4000-8000-00000000000${row.id}')`,
    ).join(", ")}`,
  );
}

async function openTable(viewport = { height: 900, width: 1440 }) {
  context = await browser.newContext({ viewport });
  page = await context.newPage();
  await page.goto(`${baseUrl}/#table=${TABLE}&schema=public&view=table`);
  await cell(0, "body").waitFor();
  await expect(cell(0, "id").textContent()).resolves.toBe("1");
}

async function openEditor(row: number, column = "body") {
  await cell(row, column).dblclick();
  await field().waitFor({ timeout: 3000 });
}

/** Puts the caret at the very end of the editor's text. */
async function moveCaretToEnd() {
  await field().evaluate((element: HTMLInputElement | HTMLTextAreaElement) => {
    const end = element.value.length;
    element.setSelectionRange(end, end);
  });
}

async function pressAndSettle(key: string) {
  await page.keyboard.press(key);
  await page.waitForTimeout(300);
}

/** Saves the staged rows to the database through the save dialog. */
async function saveStagedRows(label: string) {
  await page.getByRole("button", { exact: true, name: label }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "yes, write to db" }).click();
  await dialog.waitFor({ state: "hidden" });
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
  // Fails, rather than reusing it, if a table of that name already exists.
  await runSql(
    `create table public.${TABLE} (id integer primary key, body text, code uuid)`,
  );
  tableCreated = true;
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();

  // Only a table this run created is dropped.
  if (tableCreated) {
    await runSql(`drop table if exists public.${TABLE}`).catch(() => {});
  }

  demo?.stop();
});

beforeEach(async () => {
  await resetTable();
});

afterEach(async () => {
  await context?.close();
});

describe("editing multi-line text", () => {
  it("keeps both line breaks when only the last word changes", async () => {
    await openTable();
    await openEditor(0);
    await screenshot("multi-line-editor");

    await moveCaretToEnd();
    for (let index = 0; index < "three".length; index += 1) {
      await page.keyboard.press("Backspace");
    }
    await page.keyboard.type("3");
    await pressAndSettle("Enter");

    expect(await editor().count()).toBe(0);
    expect(await stagedCellCount()).toBe(1);
    await saveStagedRows("Save 1 row");

    await expectStoredBody(1, "Line one\nLine two\nLine 3");
  });

  it("keeps Windows (CRLF) line breaks as they are", async () => {
    await openTable();
    await openEditor(1);

    await moveCaretToEnd();
    for (let index = 0; index < "Gamma".length; index += 1) {
      await page.keyboard.press("Backspace");
    }
    await page.keyboard.type("Delta");
    await pressAndSettle("Enter");
    await saveStagedRows("Save 1 row");

    await expectStoredBody(2, "Alpha\r\nBeta\r\nDelta");
  });

  it("shows the value exactly, and stages nothing when it is not changed", async () => {
    await openTable();

    for (const { body, id } of ROWS) {
      await openEditor(id - 1);
      // The browser reports line breaks in a textarea as LF.
      await expect(field().inputValue()).resolves.toBe(
        body.replaceAll("\r\n", "\n"),
      );
      await pressAndSettle("Enter");
      expect(await editor().count()).toBe(0);
    }

    // Tab out of an unchanged multi-line value stages nothing either.
    await openEditor(1);
    await pressAndSettle("Tab");
    await pressAndSettle("Escape");

    expect(await stagedCellCount()).toBe(0);
  });

  it("adds a line with Shift+Enter and saves with Enter", async () => {
    await openTable();
    await openEditor(0);

    await moveCaretToEnd();
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Line four");
    await page.waitForTimeout(200);

    // Shift+Enter adds a line and leaves the editor open.
    expect(await editor().count()).toBe(1);
    await expect(field().inputValue()).resolves.toBe(
      `${THREE_LINES}\nLine four`,
    );

    await pressAndSettle("Enter");
    expect(await editor().count()).toBe(0);
    await saveStagedRows("Save 1 row");

    await expectStoredBody(1, `${THREE_LINES}\nLine four`);
  });

  it("keeps every fast-typed character when a click outside saves", async () => {
    // The multi-line box reads typing from its own input listener; a save
    // straight after fast typing must still see every character.
    await openTable();
    await openEditor(0);
    await moveCaretToEnd();
    await page.keyboard.type("0123456789abcdefghijklmnopqrst");
    await cell(2, "id").click();
    await page.waitForTimeout(300);

    expect(await stagedCellCount()).toBe(1);
    await saveStagedRows("Save 1 row");
    await expectStoredBody(1, `${THREE_LINES}0123456789abcdefghijklmnopqrst`);
  });

  it("cancels with Escape", async () => {
    await openTable();
    await openEditor(0);

    await moveCaretToEnd();
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Not kept");
    await pressAndSettle("Escape");

    expect(await editor().count()).toBe(0);
    expect(await stagedCellCount()).toBe(0);
    await expect(storedBody(1)).resolves.toBe(THREE_LINES);
  });

  it("still saves single-line text with Enter", async () => {
    await openTable();
    await openEditor(2);

    // Single-line text opens fully selected, as before, so typing replaces it.
    await page.keyboard.type("Still one line");
    await pressAndSettle("Enter");
    await saveStagedRows("Save 1 row");

    await expectStoredBody(3, "Still one line");
  });

  it("opens multi-line text with the caret at the end, and single-line text selected", async () => {
    await openTable();
    const selection = () =>
      field().evaluate((element: HTMLTextAreaElement) => [
        element.selectionStart,
        element.selectionEnd,
        element.value.length,
      ]);

    // A stray keystroke must not replace a whole multi-line note.
    await openEditor(0);
    await page.waitForTimeout(100);
    await expect(selection()).resolves.toEqual([
      THREE_LINES.length,
      THREE_LINES.length,
      THREE_LINES.length,
    ]);
    await pressAndSettle("Escape");

    // Single-line text keeps the old behaviour: the whole value is selected.
    await openEditor(2);
    await page.waitForTimeout(100);
    await expect(selection()).resolves.toEqual([
      0,
      SINGLE_LINE.length,
      SINGLE_LINE.length,
    ]);
    await pressAndSettle("Escape");
  });

  it("keeps a long editor inside a short window", async () => {
    await runSql(`update public.${TABLE} set body = ${sqlText(LONG_TEXT)}`);

    for (const height of [420, 520]) {
      await openTable({ height, width: 1440 });

      for (const { id } of ROWS) {
        await openEditor(id - 1);
        await page.waitForTimeout(200);

        const box = await editor().boundingBox();

        expect(box).not.toBeNull();
        expect([height, id, Math.round(box!.y)]).toEqual([
          height,
          id,
          expect.toSatisfy((top: number) => top >= 0),
        ]);
        expect(box!.y + box!.height).toBeLessThanOrEqual(height);
        // The rest of the text scrolls inside the smaller box.
        await expect(
          field().evaluate(
            (element) => element.scrollHeight > element.clientHeight,
          ),
        ).resolves.toBe(true);
        await pressAndSettle("Escape");
      }

      await context.close();
    }
  });

  it("shows long text in a box that grows, then scrolls", async () => {
    await openTable();

    await openEditor(2);
    const singleLineHeight = await field().evaluate(
      (element) => element.clientHeight,
    );
    await pressAndSettle("Escape");

    await openEditor(3);
    await screenshot("long-text-editor");
    const box = await field().evaluate((element) => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      tagName: element.tagName,
    }));

    expect(box.tagName).toBe("TEXTAREA");
    // Several lines tall, unlike the single-line value...
    expect(box.clientHeight).toBeGreaterThan(singleLineHeight * 4);
    // ...but capped, with the rest reachable by scrolling.
    expect(box.clientHeight).toBeLessThanOrEqual(400);
    expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
    await pressAndSettle("Escape");
  });

  it("opens the editor with the typed character and the caret after it", async () => {
    await openTable();
    await cell(0, "body").click();
    await page.waitForTimeout(400);

    await page.keyboard.type("Ne");
    await field().waitFor();
    await page.keyboard.type("w");

    await expect(field().evaluate((element) => element.tagName)).resolves.toBe(
      "TEXTAREA",
    );
    await expect(field().inputValue()).resolves.toBe("New");
    await pressAndSettle("Escape");
    expect(await stagedCellCount()).toBe(0);
  });

  it("saves and moves with Tab and Shift+Tab, keeping the line breaks", async () => {
    await openTable();
    await openEditor(0);

    await moveCaretToEnd();
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Line four");
    await pressAndSettle("Tab");

    // Tab staged the edit and opened the next column (code) in this row.
    expect(await stagedCellCount()).toBe(1);
    await expect(
      page
        .locator('td[aria-expanded="true"]')
        .getAttribute("data-grid-column-id"),
    ).resolves.toBe("code");

    await pressAndSettle("Shift+Tab");
    await expect(
      page
        .locator('td[aria-expanded="true"]')
        .getAttribute("data-grid-column-id"),
    ).resolves.toBe("body");
    await expect(field().inputValue()).resolves.toBe(
      `${THREE_LINES}\nLine four`,
    );

    await pressAndSettle("Escape");
    await saveStagedRows("Save 1 row");
    await expectStoredBody(1, `${THREE_LINES}\nLine four`);
  });

  it("keeps line breaks typed into the insert row", async () => {
    await openTable();

    await page.getByRole("button", { name: /Insert row/ }).click();
    await page.keyboard.type("9");
    await field().waitFor();
    await pressAndSettle("Tab");

    await page.keyboard.type("First");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Second");
    await pressAndSettle("Enter");

    await saveStagedRows("Save 1 row");
    await expectStoredBody(9, "First\nSecond");
  });

  it("keeps non-text columns such as uuid in a single-line input", async () => {
    await openTable();
    await openEditor(0, "code");

    await expect(field().evaluate((element) => element.tagName)).resolves.toBe(
      "INPUT",
    );
    await pressAndSettle("Escape");
  });

  it("does not save on the Enter that confirms an IME composition", async () => {
    await openTable();
    await openEditor(2);
    await moveCaretToEnd();

    // Compose Japanese text the way an input method does: the text is
    // provisional until Enter confirms it. Chrome reports that Enter with
    // keyCode 229 while the composition is still active.
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      selectionEnd: 3,
      selectionStart: 3,
      text: "にほん",
    });
    // Escape during a composition belongs to the input method and must
    // not cancel the edit.
    await cdp.send("Input.dispatchKeyEvent", {
      code: "Escape",
      key: "Escape",
      nativeVirtualKeyCode: 229,
      type: "rawKeyDown",
      windowsVirtualKeyCode: 229,
    });
    await page.waitForTimeout(200);
    expect(await editor().count()).toBe(1);

    await cdp.send("Input.dispatchKeyEvent", {
      code: "Enter",
      key: "Enter",
      nativeVirtualKeyCode: 229,
      type: "rawKeyDown",
      windowsVirtualKeyCode: 229,
    });
    await cdp.send("Input.insertText", { text: "日本" });
    await cdp.send("Input.dispatchKeyEvent", {
      code: "Enter",
      key: "Enter",
      type: "keyUp",
      windowsVirtualKeyCode: 13,
    });
    await page.waitForTimeout(300);

    expect(await editor().count()).toBe(1);
    expect(await stagedCellCount()).toBe(0);
    await expect(field().inputValue()).resolves.toBe(`${SINGLE_LINE}日本`);

    // The next Enter, outside a composition, saves as usual.
    await pressAndSettle("Enter");
    await saveStagedRows("Save 1 row");
    await expectStoredBody(3, `${SINGLE_LINE}日本`);
  });

  it("saves on an Enter reported with keyCode 229 outside a composition", async () => {
    // Some Android soft keyboards report keyCode 229 for every key. With no
    // composition under way, their Enter must still save.
    await openTable();
    await openEditor(2);
    await moveCaretToEnd();
    await page.keyboard.type("!");

    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchKeyEvent", {
      code: "Enter",
      key: "Enter",
      nativeVirtualKeyCode: 229,
      type: "rawKeyDown",
      windowsVirtualKeyCode: 229,
    });
    await cdp.send("Input.dispatchKeyEvent", {
      code: "Enter",
      key: "Enter",
      type: "keyUp",
      windowsVirtualKeyCode: 13,
    });
    await page.waitForTimeout(300);

    expect(await editor().count()).toBe(0);
    expect(await stagedCellCount()).toBe(1);
    await saveStagedRows("Save 1 row");
    await expectStoredBody(3, `${SINGLE_LINE}!`);
  });

  /** Types Japanese through an input method, ends the composition, then sends Enter with keyCode 229. */
  async function composeThenEnter229() {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      selectionEnd: 3,
      selectionStart: 3,
      text: "にほん",
    });
    await cdp.send("Input.insertText", { text: "日本" });
    await cdp.send("Input.dispatchKeyEvent", {
      code: "Enter",
      key: "Enter",
      nativeVirtualKeyCode: 229,
      type: "rawKeyDown",
      windowsVirtualKeyCode: 229,
    });
    await cdp.send("Input.dispatchKeyEvent", {
      code: "Enter",
      key: "Enter",
      type: "keyUp",
      windowsVirtualKeyCode: 13,
    });
    await page.waitForTimeout(300);
  }

  it("in Safari, does not save on the keyCode 229 Enter that comes just after a composition ends", async () => {
    // Safari's order: the composition ends first, then the Enter that
    // confirmed it arrives with keyCode 229 and isComposing false. Chromium
    // stands in for Safari here by reporting Apple as its vendor.
    await openTable();
    await page.evaluate(() => {
      Object.defineProperty(Navigator.prototype, "vendor", {
        configurable: true,
        get: () => "Apple Computer, Inc.",
      });
    });
    await openEditor(2);
    await moveCaretToEnd();
    await composeThenEnter229();

    expect(await editor().count()).toBe(1);
    expect(await stagedCellCount()).toBe(0);
    await expect(field().inputValue()).resolves.toBe(`${SINGLE_LINE}日本`);

    await pressAndSettle("Enter");
    await saveStagedRows("Save 1 row");
    await expectStoredBody(3, `${SINGLE_LINE}日本`);
  });

  it("outside Safari, saves on a keyCode 229 Enter that comes just after a composition ends", async () => {
    // An Android keyboard ends the composition of the word being typed, then
    // sends Enter, which some report with keyCode 229. That Enter saves.
    await openTable();
    await openEditor(2);
    await moveCaretToEnd();
    await composeThenEnter229();

    expect(await editor().count()).toBe(0);
    await saveStagedRows("Save 1 row");
    await expectStoredBody(3, `${SINGLE_LINE}日本`);
  });

  it("types into a 300 KB value without restyling its whole text on each keystroke", async () => {
    // 5,000 CRLF lines. React rewrites a textarea's whole text whenever it
    // touches the element, which cost about 16 ms of style work per
    // keystroke here; typing should cost next to none.
    await runSql(
      `insert into public.${TABLE} (id, body) values (6, (select string_agg('Line ' || lpad(g::text, 5, '0') || ' of a long multi-line note, with plenty of text.', chr(13) || chr(10)) from generate_series(1, 5000) g))`,
    );
    await openTable();
    await openEditor(5);
    await page.waitForTimeout(500);
    await moveCaretToEnd();

    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    const styleMs = async () => {
      const { metrics } = await cdp.send("Performance.getMetrics");

      return (
        (metrics.find((metric) => metric.name === "RecalcStyleDuration")
          ?.value ?? 0) * 1000
      );
    };
    const keystrokes = 20;
    const before = await styleMs();

    for (let key = 0; key < keystrokes; key += 1) {
      await page.keyboard.press("q");
      await page.waitForTimeout(50);
    }

    await page.waitForTimeout(300);
    const perKeystroke = ((await styleMs()) - before) / keystrokes;
    console.info(
      `style recalculation per keystroke: ${perKeystroke.toFixed(2)} ms`,
    );
    expect(perKeystroke).toBeLessThan(4);

    // The edit still saves with every CRLF kept.
    await pressAndSettle("Enter");
    await saveStagedRows("Save 1 row");
    const [row] = await runSql<{ crlf: number; lf: number; tail: string }>(
      `select (length(body) - length(replace(body, chr(13) || chr(10), ''))) / 2 as crlf, length(body) - length(replace(body, chr(10), '')) as lf, right(body, 25) as tail from public.${TABLE} where id = 6`,
    );
    expect(row).toEqual({
      crlf: 4999,
      lf: 4999,
      tail: `text.${"q".repeat(keystrokes)}`,
    });
  }, 60_000);
});
