/**
 * Real-browser check of the icons in the SQL editor's autocomplete list
 * (PRS-1506).
 *
 * CodeMirror's stock theme draws SQL keyword completions with a key glyph,
 * which reads as "primary key" everywhere else in Studio. Keyword completions
 * must show the keyword icon instead, while tables and columns keep the icons
 * CodeMirror gives them.
 *
 * This runs against the Postgres demo and the SQLite demo, starting each on a
 * free port, in light and dark mode. Set STUDIO_E2E_URL and
 * STUDIO_SQLITE_E2E_URL to run against demos that are already running
 * instead, for example ones built from `main`.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

const KEY_ICON = "🔑";
const KEYWORD_ICON = '"𝑘"';
// CodeMirror's own icons for tables ("type") and columns ("property").
const TABLE_ICON = '"𝑡"';
const COLUMN_ICON = '"□"';

const DATABASES: Array<{
  column: string;
  envUrl: string | undefined;
  name: string;
  script: string;
  table: string;
}> = [
  {
    column: "id",
    envUrl: process.env.STUDIO_E2E_URL,
    name: "Postgres",
    script: "demo:ppg",
    table: "organizations",
  },
  {
    column: "id",
    envUrl: process.env.STUDIO_SQLITE_E2E_URL,
    name: "SQLite",
    script: "demo:sqlite",
    table: "column_types",
  },
];

interface CompletionOption {
  icon: string;
  label: string;
  type: string;
}

let browser: Browser;
let page: Page | undefined;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});

afterAll(async () => {
  await browser?.close();
});

async function openFreshSqlView(
  url: string,
  colorScheme: "dark" | "light",
): Promise<Page> {
  // A new context has empty localStorage, so there is no saved SQL draft.
  const context = await browser.newContext({
    colorScheme,
    viewport: { height: 900, width: 1440 },
  });
  const nextPage = await context.newPage();
  page = nextPage;
  await nextPage.goto(`${url}/#view=sql`);
  await nextPage.locator(".cm-content").waitFor();
  await expect
    .poll(() =>
      nextPage
        .getByTestId("studio-root")
        .evaluate((root) => root.classList.contains("dark")),
    )
    .toBe(colorScheme === "dark");
  return nextPage;
}

/** Reads the options of the open, up-to-date completion list. */
async function readCompletions(sqlPage: Page): Promise<CompletionOption[]> {
  // While a new query is pending, CodeMirror keeps the previous list open and
  // marks it disabled, so a disabled list may belong to text already replaced.
  return await sqlPage.evaluate(() =>
    [
      ...document.querySelectorAll(
        ".cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled) li",
      ),
    ].map((option) => {
      const icon = option.querySelector(".cm-completionIcon");
      const type =
        [...(icon?.classList ?? [])]
          .find((name) => name.startsWith("cm-completionIcon-"))
          ?.slice("cm-completionIcon-".length) ?? "";

      return {
        icon: icon ? getComputedStyle(icon, "::after").content : "",
        label: option.querySelector(".cm-completionLabel")?.textContent ?? "",
        type,
      };
    }),
  );
}

/**
 * Replaces the editor text with `text`, typed, and reads the completions once
 * the list offers `expected` (label and kind), so a list left over from
 * earlier text is never read.
 */
async function completionsFor(
  sqlPage: Page,
  text: string,
  expected: Pick<CompletionOption, "label" | "type">,
): Promise<CompletionOption[]> {
  await sqlPage.locator(".cm-content").click();
  await sqlPage.keyboard.press("Escape");
  await sqlPage.keyboard.press("ControlOrMeta+a");
  await sqlPage.keyboard.press("Backspace");
  await sqlPage.keyboard.type(text);

  let options: CompletionOption[] = [];
  await expect
    .poll(async () => {
      options = await readCompletions(sqlPage);
      return options.some(
        (option) =>
          option.label === expected.label && option.type === expected.type,
      );
    })
    .toBe(true);
  return options;
}

describe.each(DATABASES)("SQL completion icons on $name", (database) => {
  let demo: RunningDemo | undefined;
  let url = database.envUrl ?? "";

  beforeAll(async () => {
    if (!url) {
      demo = await startDemo({}, { script: database.script });
      url = demo.url;
    }
  }, DEMO_START_TIMEOUT_MS + 30_000);

  afterAll(() => {
    demo?.stop();
  });

  describe.each(["light", "dark"] as const)("in %s mode", (colorScheme) => {
    it("shows keyword completions with the keyword icon, not the key", async () => {
      const sqlPage = await openFreshSqlView(url, colorScheme);
      const options = await completionsFor(sqlPage, "de", {
        label: "default",
        type: "keyword",
      });
      const keywords = options.filter((option) => option.type === "keyword");

      expect(
        options.filter((option) => option.icon.includes(KEY_ICON)),
      ).toEqual([]);
      for (const keyword of keywords) {
        expect(keyword).toEqual({ ...keyword, icon: KEYWORD_ICON });
      }
    });

    it("keeps the table and column icons", async () => {
      const sqlPage = await openFreshSqlView(url, colorScheme);

      const tables = await completionsFor(
        sqlPage,
        `select * from ${database.table.slice(0, 4)}`,
        { label: database.table, type: "type" },
      );
      expect(tables.find((option) => option.label === database.table)).toEqual({
        icon: TABLE_ICON,
        label: database.table,
        type: "type",
      });

      // `id` is the primary key; in the list it is a column like any other.
      const columns = await completionsFor(
        sqlPage,
        `select ${database.table}.`,
        { label: database.column, type: "property" },
      );
      expect(
        columns.find((option) => option.label === database.column),
      ).toEqual({
        icon: COLUMN_ICON,
        label: database.column,
        type: "property",
      });
      expect(
        columns.filter((option) => option.icon.includes(KEY_ICON)),
      ).toEqual([]);
    });
  });
});
