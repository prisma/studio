/**
 * Real-browser check of where the SQL editor marks a lint error (PRS-1759).
 *
 * Each query is typed into a fresh SQL tab. Once the linter has answered, the
 * test reads the error marker from the DOM and writes its line with the marked
 * part between « and ». `«»` with nothing between is the point marker that
 * CodeMirror draws for a zero-width diagnostic.
 *
 * - End of input ("syntax error at end of input" on Postgres, "incomplete
 *   input" on SQLite) is a point right after the last character of the
 *   statement, not an underline on that character or on the first one.
 * - On Postgres, an emoji before the error does not move the underline left.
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

// The linter waits 500 ms after the last change, then asks the database.
const LINT_SETTLE_MS = 2_500;
const LINT_TIMEOUT_MS = 15_000;

const MARKER_SELECTOR = ".cm-lintRange-error, .cm-lintPoint-error";

interface LintCase {
  /** The line that holds the marker, with the marked part in « ». */
  marked: RegExp | string;
  /** The query, one string per line. */
  lines: string[];
  /** 1-based line of the marker. */
  markerLine: number;
  name: string;
}

function endOfInputCases(table: string): LintCase[] {
  return [
    {
      lines: ["select * from "],
      marked: "select * from«» ",
      markerLine: 1,
      name: "end of input after FROM",
    },
    {
      lines: [`select * from ${table} where`],
      marked: `select * from ${table} where«»`,
      markerLine: 1,
      name: "end of input after WHERE",
    },
  ];
}

const DATABASES: Array<{
  cases: LintCase[];
  envUrl: string | undefined;
  name: string;
  script: string;
}> = [
  {
    cases: [
      ...endOfInputCases("organizations"),
      {
        lines: ["select '😀😀' as x, nope from organizations"],
        marked: "select '😀😀' as x, «nope» from organizations",
        markerLine: 1,
        name: "an unknown column after two emoji",
      },
      {
        lines: ["select '😀🎉' as x,", "nope", "from organizations"],
        marked: /^\s*«nope»$/,
        markerLine: 2,
        name: "an unknown column after an emoji on an earlier line",
      },
      {
        lines: ["select 'é日本語' as x, nope from organizations"],
        marked: "select 'é日本語' as x, «nope» from organizations",
        markerLine: 1,
        name: "an unknown column after é and 日本語",
      },
      {
        lines: ["select 1;", "select nope from organizations"],
        marked: "select «nope» from organizations",
        markerLine: 2,
        name: "an unknown column in the second statement",
      },
    ],
    envUrl: process.env.STUDIO_E2E_URL,
    name: "Postgres",
    script: "demo:ppg",
  },
  {
    cases: [
      ...endOfInputCases("column_types"),
      {
        lines: ["select '😀😀' as x, nope from column_types"],
        marked: "select '😀😀' as x, «nope» from column_types",
        markerLine: 1,
        name: "an unknown column after two emoji",
      },
    ],
    envUrl: process.env.STUDIO_SQLITE_E2E_URL,
    name: "SQLite",
    script: "demo:sqlite",
  },
];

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
  return nextPage;
}

async function typeQuery(sqlPage: Page, lines: string[]): Promise<void> {
  for (const [index, line] of lines.entries()) {
    if (index > 0) {
      // Close any completion list first, so Enter adds a line instead of
      // accepting a suggestion.
      await sqlPage.keyboard.press("Escape");
      await sqlPage.keyboard.press("Enter");
    }

    await sqlPage.keyboard.type(line);
  }
}

/** Reads the error marker's line from the DOM, with the marked part in « ». */
async function readMarker(sqlPage: Page) {
  return await sqlPage.evaluate((selector) => {
    const markers = [...document.querySelectorAll(selector)];
    const first = markers[0];
    const last = markers.at(-1);
    const line = first?.closest(".cm-line");

    if (!first || !last || !line) {
      return null;
    }

    const lines = [...document.querySelectorAll(".cm-content .cm-line")];
    const before = document.createRange();
    before.setStart(line, 0);
    before.setEndBefore(first);
    const inside = document.createRange();
    inside.setStartBefore(first);
    inside.setEndAfter(last);
    const after = document.createRange();
    after.setStartAfter(last);
    after.setEnd(line, line.childNodes.length);

    return {
      count: markers.length,
      isPoint: first.classList.contains("cm-lintPoint"),
      line: lines.indexOf(line) + 1,
      marked: `${before.toString()}«${inside.toString()}»${after.toString()}`,
    };
  }, MARKER_SELECTOR);
}

describe.each(DATABASES)("SQL lint markers on $name", (database) => {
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
    it.each(database.cases)(
      "marks $name",
      async ({ lines, marked, markerLine }) => {
        const sqlPage = await openFreshSqlView(url, colorScheme);

        await typeQuery(sqlPage, lines);
        await sqlPage.waitForTimeout(LINT_SETTLE_MS);
        await sqlPage
          .locator(MARKER_SELECTOR)
          .first()
          // A point marker is an empty span with the triangle drawn by its
          // ::after, so Playwright never counts it as visible.
          .waitFor({ state: "attached", timeout: LINT_TIMEOUT_MS });

        const marker = await readMarker(sqlPage);
        const isPoint =
          typeof marked === "string"
            ? marked.includes("«»")
            : marked.source.includes("«»");

        expect(marker).not.toBeNull();
        expect(marker!.line).toBe(markerLine);
        expect(marker!.isPoint).toBe(isPoint);

        if (typeof marked === "string") {
          expect(marker!.marked).toBe(marked);
        } else {
          expect(marker!.marked).toMatch(marked);
        }

        // The marker is drawn: an underline, or the point's triangle.
        const drawn = await sqlPage
          .locator(MARKER_SELECTOR)
          .first()
          .evaluate((element) => {
            const style = element.classList.contains("cm-lintPoint")
              ? getComputedStyle(element, "::after")
              : getComputedStyle(element);
            return element.classList.contains("cm-lintPoint")
              ? style.borderBottomWidth !== "0px" &&
                  style.borderBottomColor !== "rgba(0, 0, 0, 0)"
              : style.backgroundImage !== "none";
          });
        expect(drawn).toBe(true);
      },
      LINT_TIMEOUT_MS + 30_000,
    );
  });
});
