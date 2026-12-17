/**
 * Real-browser checks of the SQL editor's autocomplete list: every suggestion
 * shows a lucide icon for its kind, the kind in words, and a column's type.
 *
 * CodeMirror's SQL support used to label suggestions with letter glyphs drawn
 * by CSS, and gave tables and SQL types the same `𝑡`, so `incidents` (a
 * table) and `decimal` (a type) looked alike.
 *
 * This runs against the Postgres demo and the SQLite demo, starting each on a
 * free port. Set STUDIO_E2E_URL and STUDIO_SQLITE_E2E_URL to run against demos
 * that are already running instead, for example ones built from `main`.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

type Scheme = "dark" | "light";

interface Suggestion {
  detail?: string;
  kind: string;
  label: string;
  words: string;
}

interface Scenario {
  name: string;
  suggestions: Suggestion[];
  text: string;
}

const DATABASES: {
  envUrl: string | undefined;
  name: string;
  scenarios: Scenario[];
  script: string;
  table: string;
}[] = [
  {
    envUrl: process.env.STUDIO_E2E_URL,
    name: "Postgres",
    scenarios: [
      {
        name: "keywords and SQL types",
        suggestions: [
          { kind: "keyword", label: "default", words: "Keyword" },
          { kind: "sql-type", label: "decimal", words: "SQL type" },
        ],
        text: "de",
      },
      {
        name: "tables",
        suggestions: [{ kind: "table", label: "incidents", words: "Table" }],
        text: "select * from inc",
      },
      {
        name: "schemas",
        suggestions: [{ kind: "schema", label: "public", words: "Schema" }],
        text: "select * from publ",
      },
      {
        name: "columns",
        suggestions: [
          {
            detail: "integer",
            kind: "column",
            label: "severity",
            words: "Column",
          },
          {
            detail: "timestamptz",
            kind: "column",
            label: "created_at",
            words: "Column",
          },
        ],
        text: "select incidents.",
      },
      {
        name: "aliases",
        suggestions: [
          { kind: "alias", label: "inc", words: "Alias" },
          { kind: "table", label: "incidents", words: "Table" },
        ],
        text: "select * from incidents inc where in",
      },
    ],
    script: "demo:ppg",
    table: "incidents",
  },
  {
    envUrl: process.env.STUDIO_SQLITE_E2E_URL,
    name: "SQLite",
    scenarios: [
      {
        name: "keywords and SQL types",
        suggestions: [
          { kind: "keyword", label: "default", words: "Keyword" },
          { kind: "sql-type", label: "decimal", words: "SQL type" },
        ],
        text: "de",
      },
      {
        name: "tables",
        suggestions: [{ kind: "table", label: "column_types", words: "Table" }],
        text: "select * from column_t",
      },
      {
        name: "schemas",
        suggestions: [{ kind: "schema", label: "main", words: "Schema" }],
        text: "select * from mai",
      },
      {
        name: "columns",
        suggestions: [
          {
            detail: "integer",
            kind: "column",
            label: "quantity",
            words: "Column",
          },
        ],
        text: "select column_types.",
      },
    ],
    script: "demo:sqlite",
    table: "column_types",
  },
];

const SCHEMES: Scheme[] = ["light", "dark"];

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

async function openSqlView(
  url: string,
  scheme: Scheme,
  width = 1440,
): Promise<Page> {
  // A new context has empty localStorage, so there is no saved SQL draft.
  const context = await browser.newContext({
    colorScheme: scheme,
    viewport: { height: 900, width },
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
    .toBe(scheme === "dark");

  return nextPage;
}

async function typeInEmptyEditor(sqlPage: Page, text: string) {
  await sqlPage.keyboard.press("Escape");
  await sqlPage.locator(".cm-content").click({ force: true });
  await sqlPage.keyboard.press("ControlOrMeta+a");
  await sqlPage.keyboard.press("Backspace");
  await sqlPage.keyboard.type(text, { delay: 20 });
  await sqlPage.locator(".cm-tooltip-autocomplete").waitFor();
}

// CodeMirror marks a list that no longer matches the typed text as disabled
// until the new one is ready.
const LIVE_LIST_ITEMS =
  ".cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled) li";

/** What the list shows for the suggestion labelled `label`. */
function readSuggestion(sqlPage: Page, label: string) {
  return sqlPage.evaluate(
    ({ LIVE_LIST_ITEMS, wanted }) => {
      const items = [...document.querySelectorAll(LIVE_LIST_ITEMS)].filter(
        (item) =>
          item.querySelector(".cm-completionLabel")?.textContent === wanted &&
          // `public` is also a keyword; read the database object.
          item
            .querySelector(".cm-studioCompletionIcon")
            ?.getAttribute("data-completion-kind") !== "keyword",
      );
      const item =
        items[0] ??
        [...document.querySelectorAll(LIVE_LIST_ITEMS)].find(
          (candidate) =>
            candidate.querySelector(".cm-completionLabel")?.textContent ===
            wanted,
        );

      if (!item) {
        return null;
      }

      const icon = item.querySelector(".cm-studioCompletionIcon");
      const svg = icon?.querySelector("svg");

      return {
        detail: item.querySelector(".cm-completionDetail")?.textContent,
        drawing: svg?.innerHTML ?? null,
        hasLetterGlyph: item.querySelector(".cm-completionIcon") !== null,
        iconColor: icon ? getComputedStyle(icon).color : null,
        iconHeight: svg?.getBoundingClientRect().height ?? 0,
        kind: icon?.getAttribute("data-completion-kind") ?? null,
        words: item.querySelector(".cm-studioCompletionKind")?.textContent,
      };
    },
    { LIVE_LIST_ITEMS, wanted: label },
  );
}

describe.each(DATABASES)("SQL autocomplete on $name", (database) => {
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

  describe.each(SCHEMES)("in %s mode", (scheme) => {
    it.each(database.scenarios)(
      "marks $name with an icon and words",
      async (scenario) => {
        const sqlPage = await openSqlView(url, scheme);
        await typeInEmptyEditor(sqlPage, scenario.text);
        const mutedForeground = await sqlPage
          .getByTestId("studio-root")
          .evaluate((root) => {
            const probe = document.createElement("span");
            probe.style.color = "var(--muted-foreground)";
            root.appendChild(probe);
            const color = getComputedStyle(probe).color;
            probe.remove();
            return color;
          });

        for (const expected of scenario.suggestions) {
          // The list can still be catching up with the last keystroke.
          await expect
            .poll(() => readSuggestion(sqlPage, expected.label), {
              message: expected.label,
            })
            .toMatchObject({
              hasLetterGlyph: false,
              iconColor: mutedForeground,
              kind: expected.kind,
              words: expected.words,
              ...(expected.detail ? { detail: expected.detail } : {}),
            });
          const shown = await readSuggestion(sqlPage, expected.label);

          expect(shown?.drawing, expected.label).toBeTruthy();
          expect(shown?.iconHeight, expected.label).toBe(14);
        }
      },
      60_000,
    );

    it("draws a table and a SQL type with different icons", async () => {
      const sqlPage = await openSqlView(url, scheme);
      await typeInEmptyEditor(sqlPage, "de");
      await expect
        .poll(() => readSuggestion(sqlPage, "decimal"))
        .toMatchObject({ kind: "sql-type" });
      const sqlType = await readSuggestion(sqlPage, "decimal");
      await typeInEmptyEditor(
        sqlPage,
        `select * from ${database.table.slice(0, 4)}`,
      );
      await expect
        .poll(() => readSuggestion(sqlPage, database.table))
        .toMatchObject({ kind: "table" });
      const table = await readSuggestion(sqlPage, database.table);

      expect(sqlType?.drawing).toBeTruthy();
      expect(table?.drawing).toBeTruthy();
      expect(table?.drawing).not.toBe(sqlType?.drawing);
    }, 60_000);
  });

  it("still inserts the chosen suggestion with the keyboard", async () => {
    const sqlPage = await openSqlView(url, "light");
    await typeInEmptyEditor(
      sqlPage,
      `select * from ${database.table.slice(0, -2)}`,
    );

    // CodeMirror ignores Enter for a moment after the list changes, so wait
    // until the table is the selected option, as a person would see it.
    await sqlPage
      .locator(
        ".cm-tooltip-autocomplete li[aria-selected] .cm-completionLabel",
        { hasText: database.table },
      )
      .waitFor();
    await sqlPage.waitForTimeout(200);
    await sqlPage.keyboard.press("Enter");

    expect(await sqlPage.locator(".cm-content").innerText()).toBe(
      `select * from ${database.table}`,
    );
  }, 60_000);
});

describe("SQL autocomplete with a long column type", () => {
  // SQLite accepts any declared type, and Postgres enum names run to 63
  // characters, so a column's type can be far wider than its name.
  const LONG_TYPE =
    "order_fulfilment_status_from_the_legacy_warehouse_schema_v2";
  let demo: RunningDemo | undefined;
  let directory = "";

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "studio-long-type-"));
    const file = join(directory, "long-type.db");
    const database = new DatabaseSync(file);
    database.exec(
      `CREATE TABLE shipments (id integer PRIMARY KEY, status ${LONG_TYPE})`,
    );
    database.close();
    demo = await startDemo(
      { STUDIO_SQLITE_DEMO_DB: file },
      { script: "demo:sqlite" },
    );
  }, DEMO_START_TIMEOUT_MS + 30_000);

  afterAll(() => {
    demo?.stop();
    rmSync(directory, { force: true, recursive: true });
  });

  it("keeps the column name and the kind readable in a narrow window", async () => {
    const sqlPage = await openSqlView(demo!.url, "light", 400);
    await typeInEmptyEditor(sqlPage, "select shipments.");
    await expect
      .poll(() => readSuggestion(sqlPage, "status"))
      .toMatchObject({ kind: "column", words: "Column" });

    const row = await sqlPage.evaluate((selector) => {
      const item = [...document.querySelectorAll(selector)].find(
        (candidate) =>
          candidate.querySelector(".cm-completionLabel")?.textContent ===
          "status",
      )!;
      const box = (element: Element | null) => {
        const rect = element!.getBoundingClientRect();
        return {
          clipped: element!.scrollWidth > element!.clientWidth,
          left: rect.left,
          right: rect.right,
        };
      };

      return {
        item: box(item),
        kind: box(item.querySelector(".cm-studioCompletionKind")),
        label: box(item.querySelector(".cm-completionLabel")),
        type: box(item.querySelector(".cm-completionDetail")),
      };
    }, LIVE_LIST_ITEMS);

    expect(row.label.clipped, "column name cut off").toBe(false);
    expect(row.kind.clipped, "kind cut off").toBe(false);
    expect(row.kind.right).toBeLessThanOrEqual(row.item.right);
    expect(row.type.right).toBeLessThanOrEqual(row.kind.left);
  }, 60_000);
});
