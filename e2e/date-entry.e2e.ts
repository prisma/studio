/**
 * Real-browser checks that typed dates and timestamps are saved exactly as
 * typed, and that Studio never guesses what an ambiguous value means
 * (PRS-1212).
 *
 * The demo's server runs in Africa/Johannesburg and the browser in
 * Europe/Berlin, so a value that went through either timezone would come back
 * shifted. The ambiguity checks run with both an en-GB and an en-US browser
 * locale: neither one decides what 04/03/2026 means. Every test reads the
 * stored value back with SQL (`::text`), not from the grid.
 *
 * The tests use their own table, which they create and drop.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there;
 * start that demo with `TZ=Africa/Johannesburg`.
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

const TABLE = `e2e_date_entry_${process.pid}`;
const BROWSER_TIMEZONE = "Europe/Berlin";

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext;
let page: Page;

/** Runs one SQL statement through the demo's own query endpoint. */
async function runSql<Row = Record<string, string>>(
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

async function readStored(id = 1) {
  const [row] = await runSql<{
    day: string | null;
    starts_at: string | null;
    starts_at_tz_utc: string | null;
  }>(
    `select day::text as day, starts_at::text as starts_at,
       to_char(starts_at_tz at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as starts_at_tz_utc
     from public.${TABLE} where id = ${id}`,
  );

  return row;
}

const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
/** A cell of a new, not yet saved row; those have no stored row index. */
const draftCell = (column: string): Locator =>
  page
    .locator(
      `td[data-grid-visual-row-index][data-grid-column-id="${column}"]:not([data-grid-row-index])`,
    )
    .first();
const editor = () => page.locator('[data-studio-cell-editor="true"]');
const editorInput = () => editor().locator('input[type="text"]').first();
const stagedCellCount = () => page.locator("td.ps-staged-cell").count();

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo({ TZ: "Africa/Johannesburg" });
    baseUrl = demo.url;
  }

  browser = await chromium.launch();
  await runSql(
    `create table public.${TABLE} (
       id serial primary key,
       day date,
       starts_at timestamp,
       starts_at_tz timestamptz
     )`,
  );
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await runSql(`drop table if exists public.${TABLE}`).catch(() => undefined);
  await browser?.close();

  demo?.stop();
});

beforeEach(async () => {
  await runSql(`truncate public.${TABLE} restart identity`);
  await runSql(
    `insert into public.${TABLE} (day, starts_at, starts_at_tz)
     values ('2000-01-01', '2000-01-01 00:00:00', '2000-01-01 00:00:00+00')`,
  );
});

afterEach(async () => {
  await context?.close();
});

async function openTable(locale: string) {
  context = await browser.newContext({
    locale,
    timezoneId: BROWSER_TIMEZONE,
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
  await page.goto(`${baseUrl}/#table=${TABLE}&schema=public&view=table`);
  await cell(0, "day").waitFor();
}

/** Opens a cell's editor and replaces its text with real keystrokes. */
async function typeIntoCell(row: number, column: string, text: string) {
  await typeIntoLocator(cell(row, column), text);
}

async function typeIntoLocator(target: Locator, text: string) {
  await target.dblclick();
  await editorInput().waitFor();
  await editorInput().selectText();
  await page.keyboard.type(text);
}

async function saveAndConfirm(saveLabel = "Save 1 row") {
  await page.getByRole("button", { exact: true, name: saveLabel }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "yes, write to db" }).click();
  await dialog.waitFor({ state: "hidden" });
}

async function waitForStored<T>(read: () => Promise<T>, expected: T) {
  await expect.poll(read, { interval: 200, timeout: 10_000 }).toEqual(expected);
}

describe.each(["en-GB", "en-US"])("typed dates with a %s browser", (locale) => {
  it("blocks 04/03/2026 and shows both ISO spellings instead of guessing", async () => {
    await openTable(locale);
    await typeIntoCell(0, "day", "04/03/2026");

    await expect
      .poll(() => editor().getByRole("alert").textContent())
      .toBe(
        "Day or month first? Write 2026-03-04 for 4 March or 2026-04-03 for 3 April.",
      );

    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);

    expect(await editor().isVisible()).toBe(true);
    expect(await stagedCellCount()).toBe(0);
  });

  it("blocks 30 February with a plain reason", async () => {
    await openTable(locale);
    await typeIntoCell(0, "day", "2026-02-30");

    await expect
      .poll(() => editor().getByRole("alert").textContent())
      .toBe("February 2026 has 28 days.");

    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);

    expect(await stagedCellCount()).toBe(0);
  });
});

describe("the date editor while typing", () => {
  async function editorSize() {
    const box = await editor().boundingBox();

    return (
      box && { height: Math.round(box.height), width: Math.round(box.width) }
    );
  }

  /** Whether the reading slot's text is cut off. */
  async function isReadingClipped() {
    return await editor()
      .getByTestId("date-input-reading")
      .evaluate((slot) =>
        [...slot.children].some(
          (child) => child.scrollHeight > child.clientHeight + 1,
        ),
      );
  }

  it("shows no error while a valid date is typed key by key, and never resizes", async () => {
    await openTable("en-GB");
    await cell(0, "day").dblclick();
    await editorInput().waitFor();
    const openedSize = await editorSize();
    await editorInput().selectText();

    for (const key of "2026-03-04") {
      await page.keyboard.type(key);
      await page.waitForTimeout(80);

      expect(await editor().getByRole("alert").count()).toBe(0);
      expect(await editorSize()).toEqual(openedSize);
    }

    await expect
      .poll(() => editor().getByTestId("date-input-preview").textContent())
      .toBe("Wednesday 4 March 2026");
    expect(await editorSize()).toEqual(openedSize);
  });

  it("shows the reason after a pause without resizing the editor or cutting the text off", async () => {
    await openTable("en-GB");

    for (const [column, text] of [
      ["day", "04/03/2026"],
      ["starts_at_tz", "2026-07-15 10:00"],
      ["starts_at_tz", "2026-10-25 02:30"],
    ] as const) {
      await cell(0, column).dblclick();
      await editorInput().waitFor();
      const openedSize = await editorSize();
      await editorInput().selectText();
      await page.keyboard.type(text);

      // Not straight away: only once typing pauses.
      expect(await editor().getByRole("alert").count()).toBe(0);
      await editor().getByRole("alert").waitFor();

      expect(await editorSize()).toEqual(openedSize);
      expect(await isReadingClipped()).toBe(false);

      await page.keyboard.press("Escape");
      await editor().waitFor({ state: "hidden" });
    }
  });
});

describe("saving typed dates and timestamps", () => {
  it("shows an ISO date in words and stores it as typed", async () => {
    await openTable("en-GB");
    await typeIntoCell(0, "day", "2026-03-04");

    await expect
      .poll(() => editor().getByTestId("date-input-preview").textContent())
      .toBe("Wednesday 4 March 2026");

    await page.keyboard.press("Enter");
    await saveAndConfirm();

    await waitForStored(async () => (await readStored())?.day, "2026-03-04");
  });

  it("stores a summer-time timestamp without shifting it by any timezone", async () => {
    await openTable("en-GB");
    await typeIntoCell(0, "starts_at", "2026-07-15 10:00:00");

    await expect
      .poll(() => editor().getByTestId("date-input-preview").textContent())
      .toBe("Wednesday 15 July 2026, 10:00 (no timezone)");

    await page.keyboard.press("Enter");
    await saveAndConfirm();

    await waitForStored(
      async () => (await readStored())?.starts_at,
      "2026-07-15 10:00:00",
    );
  });

  it("asks for a timezone on a timestamptz, then stores the moment typed", async () => {
    await openTable("en-GB");
    await typeIntoCell(0, "starts_at_tz", "2026-07-15 10:00");

    await expect
      .poll(() => editor().getByRole("alert").textContent())
      .toBe(
        "Add a timezone: 2026-07-15 10:00+02:00 (yours) or 2026-07-15 10:00Z (UTC).",
      );

    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    expect(await stagedCellCount()).toBe(0);

    await page.keyboard.type("+02:00");
    await expect
      .poll(() => editor().getByTestId("date-input-preview").textContent())
      .toBe("Wednesday 15 July 2026, 10:00 at UTC+02:00 (08:00 UTC)");

    await page.keyboard.press("Enter");
    await saveAndConfirm();

    await waitForStored(
      async () => (await readStored())?.starts_at_tz_utc,
      "2026-07-15 08:00:00",
    );
  });

  it("inserts a new row with its typed date and timestamp unchanged", async () => {
    await openTable("en-GB");
    await page.getByRole("button", { name: /Insert row/ }).click();
    await draftCell("day").waitFor();

    await typeIntoLocator(draftCell("day"), "2026-03-04");
    await page.keyboard.press("Enter");
    await typeIntoLocator(draftCell("starts_at"), "2026-07-15 10:00:00");
    await page.keyboard.press("Enter");
    await saveAndConfirm();

    await waitForStored(
      async () => {
        const row = await readStored(2);

        return row && { day: row.day, starts_at: row.starts_at };
      },
      { day: "2026-03-04", starts_at: "2026-07-15 10:00:00" },
    );
  });
});
