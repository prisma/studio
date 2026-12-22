import { existsSync } from "node:fs";

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { AppDriver, TableRef, TargetSession } from "../targets/types";
import { UI_DATASETS } from "./datasets";
import type { RunValues, ScenarioContext } from "./scenario";
import { createScenarios } from "./scenarios";

// Needs Playwright's Chromium (`pnpm exec playwright install chromium`).
const canRun = existsSync(chromium.executablePath());

const ORIGIN = "http://sidebar-open.test";
const QUERY_MS = 400;
/** A task right after the frame that shows rows, as React effects run. */
const FOLLOW_UP_MS = 300;
/** Work on every pointer move, as a grid's hover highlight does. */
const HOVER_MS = 15;

interface PageOptions {
  /** Shows a table's rows from memory after the first visit. */
  cachesRows: boolean;
  /** Moves the previous table's rows to a hidden table instead of removing them. */
  keepsHiddenRows?: boolean;
  /** Fetches every table's rows when the page loads. */
  prefetches?: boolean;
  /** Fetches a cached table's rows again when it is opened. */
  refetches?: boolean | "then cancels";
  /** Holds every table's first row in a hidden table from page load. */
  rendersAhead?: boolean;
}

/**
 * A stand-in for Studio with the tables the sidebar scenarios open. A
 * table's rows come from a slow request the first time and, when the page
 * caches, from memory after that: a click on a cached table shows its rows
 * before the click returns. The page reports every pointer move and press,
 * and where it landed.
 */
function studioPage(options: PageOptions): string {
  const markers = Object.fromEntries(
    [UI_DATASETS.big, UI_DATASETS.wide, UI_DATASETS.largeValues].map(
      (table) => [table.table, table.markerColumn],
    ),
  );

  return `
  <style>
    body { margin: 0; }
    nav { position: absolute; left: 0; top: 0; width: 150px; }
    nav a { display: block; padding: 8px; }
    #grid { position: absolute; left: 300px; top: 0; }
    #stash { display: none; }
    td { padding: 8px; width: 120px; }
  </style>
  <nav data-testid="studio-navigation">
    ${Object.keys(markers)
      .map(
        (table) =>
          `<a title="${table}" href="#view=table&table=${table}">${table}</a>`,
      )
      .join("")}
  </nav>
  <table id="grid"></table>
  <table id="stash"></table>
  <script>
    const markers = ${JSON.stringify(markers)};
    const options = ${JSON.stringify(options)};
    const cache = new Map();
    const grid = document.getElementById("grid");
    const stash = document.getElementById("stash");
    let shown = null;
    let pressedAt = 0;
    addEventListener("pointerdown", (event) => {
      pressedAt = event.timeStamp;
    }, { capture: true });
    const busy = (ms) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {}
    };
    const afterPaint = (callback) =>
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = callback;
        channel.port2.postMessage(undefined);
      });
    const render = (table, rows) => {
      grid.innerHTML = rows
        .map(
          (row, index) =>
            "<tr>" +
            [markers[table], "other"]
              .map(
                (column) =>
                  '<td data-grid-row-index="' + index +
                  '" data-grid-column-id="' + column + '">' + row + "</td>",
              )
              .join("") +
            "</tr>",
        )
        .join("");
      afterPaint(() => {
        window.reportFollowUp(performance.now() - pressedAt);
        busy(${FOLLOW_UP_MS});
      });
    };
    const load = async (table) => {
      const response = await fetch("/rows?table=" + table);
      const rows = await response.json();
      cache.set(table, rows);
      return rows;
    };
    const show = async (table) => {
      shown = table;
      if (options.keepsHiddenRows) {
        stash.append(...grid.querySelectorAll("tr"));
      } else {
        grid.innerHTML = "";
      }
      if (options.cachesRows && cache.has(table)) {
        render(table, cache.get(table));
        if (options.refetches === "then cancels") {
          fetch("/rows", { signal: AbortSignal.timeout(20) }).catch(() => {});
        } else if (options.refetches) {
          load(table);
        }
        return;
      }
      const rows = await load(table);
      if (shown === table) {
        render(table, rows);
      }
    };
    for (const link of document.querySelectorAll("nav a")) {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        history.pushState(null, "", link.getAttribute("href"));
        show(link.title);
      });
    }
    show(new URLSearchParams(location.hash.slice(1)).get("table"));
    if (options.prefetches) {
      for (const table of Object.keys(markers)) {
        load(table);
      }
    }

    if (options.rendersAhead) {
      stash.innerHTML = Object.values(markers)
        .map(
          (column) =>
            '<tr><td data-grid-row-index="0" data-grid-column-id="' +
            column + '">ahead</td></tr>',
        )
        .join("");
    }

    const where = (target) =>
      target.closest("nav") ? "sidebar" : target.closest("table") ? "grid" : "page";
    window.addEventListener("pointermove", () => busy(${HOVER_MS}), { capture: true });
    for (const type of ["pointermove", "pointerdown"]) {
      window.addEventListener(type, (event) => {
        window.reportPointer(type, where(event.target));
      }, { capture: true });
    }
  </script>`;
}

const driver = {
  cell: (page: Page, rowIndex: number, columnIndex: number) =>
    page.locator(`td[data-grid-row-index="${rowIndex}"]`).nth(columnIndex),
  firstRowOf: (table: TableRef) =>
    `td[data-grid-row-index="0"][data-grid-column-id="${table.markerColumn}"]`,
  async gotoTable(page: Page, table: TableRef) {
    await page.goto(`${ORIGIN}/#view=table&table=${table.table}`);
  },
  probeSelectors: {
    firstRow: 'td[data-grid-row-index="0"]',
    schemaNode: ".react-flow__node",
    sidebarTable: '[data-testid="studio-navigation"] a[href*="view=table"]',
  },
  setRowsPerPage: () => Promise.resolve(),
  sidebarTable: (page: Page, table: TableRef) =>
    page.locator(`[data-testid="studio-navigation"] a[title="${table.table}"]`),
  waitForRows: () => Promise.resolve(),
} as unknown as AppDriver;

interface PointerEvent {
  type: "pointerdown" | "pointermove";
  over: "grid" | "page" | "sidebar";
}

let browser: Browser;
let pointer: PointerEvent[] = [];
/** When the last follow-up task started, in ms after the press before it. */
let followUpAt = 0;

function sessionFor(options: PageOptions): TargetSession {
  return {
    driver,
    async newContext(target) {
      const context = await target.newContext({
        viewport: { height: 900, width: 1440 },
      });

      await context.exposeFunction(
        "reportPointer",
        (type: PointerEvent["type"], over: PointerEvent["over"]) => {
          pointer.push({ over, type });
        },
      );
      await context.exposeFunction("reportFollowUp", (sincePress: number) => {
        followUpAt = sincePress;
      });
      await context.route(
        (url) => url.pathname === "/",
        (route) =>
          route.fulfill({
            body: studioPage(options),
            contentType: "text/html",
          }),
      );
      await context.route(
        (url) => url.pathname === "/rows",
        async (route) => {
          await new Promise((resolve) => setTimeout(resolve, QUERY_MS));
          await route.fulfill({
            // A page of 25 rows, the smallest the scenarios wait for.
            body: JSON.stringify(Array.from({ length: 25 }, (_, row) => row)),
            contentType: "application/json",
          });
        },
      );
      return context;
    },
    stop: () => Promise.resolve(),
  };
}

async function runScenario(
  id: string,
  options: PageOptions = { cachesRows: true },
): Promise<RunValues> {
  const scenario = createScenarios().find((item) => item.id === id);

  if (!scenario) {
    throw new Error(`No scenario ${id}`);
  }

  const context: ScenarioContext = {
    browser,
    datasets: UI_DATASETS,
    driver,
    log: () => undefined,
    session: sessionFor(options),
  };

  return await scenario.run(context);
}

/** Pointer events since the press before the last one, up to the last. */
function lastApproach(): PointerEvent[] {
  const presses = pointer
    .map((event, index) => (event.type === "pointerdown" ? index : -1))
    .filter((index) => index >= 0);

  return pointer.slice((presses.at(-2) ?? -1) + 1, presses.at(-1)! + 1);
}

describe.skipIf(!canRun)("sidebar open scenarios in Chromium", () => {
  beforeAll(async () => {
    browser = await chromium.launch();
  });

  afterEach(() => {
    pointer = [];
  });

  afterAll(async () => {
    await browser?.close();
  });

  for (const name of ["wide71", "rows5m"]) {
    // Not until the page is quiet: that comes after the follow-up task.
    it(`times the first visit to ${name} to the frame its fetched rows were painted in`, async () => {
      const values = await runScenario(`open.sidebar.${name}.cold`);

      expect(values[""]).toBeGreaterThanOrEqual(QUERY_MS);
      expect(values[""]).toBeLessThan(QUERY_MS + 250);
      expect(values["data-requests"]).toBe(1);
    });

    // The cached rows are painted before the click returns and the
    // follow-up task starts right after that frame, so a wait that began
    // after the click would read at least FOLLOW_UP_MS. Timing from the
    // start of the window instead of the press would add the pointer's
    // travel, at least 8 moves of HOVER_MS.
    it(`times the return to ${name} from the press to the frame its cached rows were painted in, without a request`, async () => {
      const values = await runScenario(`open.sidebar.${name}.warm`);

      expect(values[""]).toBeLessThan(100);
      expect(values["data-requests"]).toBe(0);
    });
  }

  it("fails the warm scenario when the return fetches the rows again, rather than report a cold open as warm", async () => {
    await expect(
      runScenario("open.sidebar.wide71.warm", { cachesRows: false }),
    ).rejects.toThrow(/the return showed cached rows \(1 data requests\)/);
  });

  it("fails the cold scenario when the rows were fetched before the click, rather than report a warm open as cold", async () => {
    await expect(
      runScenario("open.sidebar.rows5m.cold", {
        cachesRows: true,
        prefetches: true,
      }),
    ).rejects.toThrow(/the first visit fetched rows/);
  });

  it("fails when the table's first row is already in the page before the click, rather than time a row that was there", async () => {
    await expect(
      runScenario("open.sidebar.wide71.warm", {
        cachesRows: true,
        keepsHiddenRows: true,
      }),
    ).rejects.toThrow(/wide71's first row is not in the page before the click/);
  });

  // The rows are painted before the click returns, and a follow-up task
  // starts right after that frame: a wait that began after the click would
  // end after that task. Compared with the page's own time, because a busy
  // machine can take long to paint.
  it("times the large values to the frame their rows were painted in, even when that is before the click returns", async () => {
    const values = await runScenario("open.large-values", {
      cachesRows: true,
      prefetches: true,
      refetches: true,
    });

    expect(values[""]).toBeLessThan(followUpAt + FOLLOW_UP_MS);
    expect(values["data-requests"]).toBe(1);
  });

  it("fails when the large values were fetched before the click, rather than report a warm open", async () => {
    await expect(
      runScenario("open.large-values", { cachesRows: true, prefetches: true }),
    ).rejects.toThrow(/the click fetched rows/);
  });

  it.each(["open.large-values", "open.sidebar.rows5m.cold"])(
    "fails %s when the click's only request was cancelled, rather than report cached rows as fetched",
    async (id) => {
      await expect(
        runScenario(id, {
          cachesRows: true,
          prefetches: true,
          refetches: "then cancels",
        }),
      ).rejects.toThrow(/fetched rows/);
    },
  );

  it("fails when the large values' first row is already in the page before the click", async () => {
    await expect(
      runScenario("open.large-values", {
        cachesRows: true,
        rendersAhead: true,
      }),
    ).rejects.toThrow(/the first row is not in the page before the click/);
  });

  it("moves the pointer from the grid to the sidebar link in steps before it clicks", async () => {
    await runScenario("open.sidebar.rows5m.cold");
    const approach = lastApproach();
    const lastOverGrid = approach
      .map((event) => event.over)
      .lastIndexOf("grid");

    expect(approach.at(-1)).toEqual({ over: "sidebar", type: "pointerdown" });
    expect(lastOverGrid).toBeGreaterThanOrEqual(0);
    // A jump would land on the link in one move.
    expect(
      approach
        .slice(lastOverGrid + 1, -1)
        .filter((event) => event.type === "pointermove").length,
    ).toBeGreaterThanOrEqual(2);
  });
});
