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

async function openSqlView(url: string, scheme: Scheme): Promise<Page> {
  // A new context has empty localStorage, so there is no saved SQL draft.
  const context = await browser.newContext({
    colorScheme: scheme,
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

/** What the list shows for the suggestion labelled `label`. */
function readSuggestion(sqlPage: Page, label: string) {
  return sqlPage.evaluate((wanted) => {
    const items = [
      ...document.querySelectorAll(".cm-tooltip-autocomplete li"),
    ].filter(
      (item) =>
        item.querySelector(".cm-completionLabel")?.textContent === wanted &&
        // `public` is also a keyword; read the database object.
        item
          .querySelector(".cm-studioCompletionIcon")
          ?.getAttribute("data-completion-kind") !== "keyword",
    );
    const item =
      items[0] ??
      [...document.querySelectorAll(".cm-tooltip-autocomplete li")].find(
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
  }, label);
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
          const shown = await readSuggestion(sqlPage, expected.label);

          expect(shown, expected.label).not.toBeNull();
          expect(shown, expected.label).toMatchObject({
            hasLetterGlyph: false,
            iconColor: mutedForeground,
            kind: expected.kind,
            words: expected.words,
          });
          expect(shown?.drawing, expected.label).toBeTruthy();
          expect(shown?.iconHeight, expected.label).toBe(14);

          if (expected.detail) {
            expect(shown?.detail, expected.label).toBe(expected.detail);
          }
        }
      },
      60_000,
    );

    it("draws a table and a SQL type with different icons", async () => {
      const sqlPage = await openSqlView(url, scheme);
      await typeInEmptyEditor(sqlPage, "de");
      const sqlType = await readSuggestion(sqlPage, "decimal");
      await typeInEmptyEditor(
        sqlPage,
        `select * from ${database.table.slice(0, 4)}`,
      );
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
