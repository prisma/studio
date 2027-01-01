import { existsSync } from "node:fs";

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { summarizeSamples } from "../core/stats";
import type { AppDriver, TargetSession } from "../targets/types";
import { applyBudgets, getBudgetResult } from "./budgets";
import { UI_DATASETS } from "./datasets";
import { toMetrics } from "./report";
import type { RunValues, ScenarioContext } from "./scenario";
import { createScenarios, TYPED_TEXT } from "./scenarios";
import { LONG_TASK_THRESHOLD_MS } from "./stats";

// Needs Playwright's Chromium (`pnpm exec playwright install chromium`).
const canRun = existsSync(chromium.executablePath());

const ORIGIN = "http://scenario.test";
const SLOW_IMAGE_MS = 2_000;
const LAYOUT_MS = 300;

const BUSY = `
  function busy(ms) {
    const end = performance.now() + ms;
    while (performance.now() < end) {}
  }
`;
// Rows and sidebar links are painted at once, but the page's load event
// waits for a slow image, as it can wait for fonts or late assets.
const STUDIO_PAGE = `
  <nav data-testid="studio-navigation">
    <a href="#view=table&table=one">one</a>
    <a id="schema" href="#view=schema">schema</a>
  </nav>
  <table><tr>
    <td data-grid-row-index="0" data-grid-column-id="email">first row</td>
  </tr></table>
  <img src="${ORIGIN}/slow.png">
  <script>
    ${BUSY}
    document.getElementById("schema").addEventListener("click", (event) => {
      event.preventDefault();
      // As the schema visualizer does: nodes are rendered hidden, then laid
      // out in a long task and shown.
      const node = document.createElement("div");
      node.className = "react-flow__node";
      node.style.visibility = "hidden";
      node.textContent = "table";
      document.body.append(node);
      // Late enough that the wait for the first node sees it before the
      // layout starts, and early enough that the page can't settle first
      // (that takes 10 quiet frames, at least 167 ms).
      setTimeout(() => {
        busy(${LAYOUT_MS});
        node.style.visibility = "visible";
      }, 100);
    });
  </script>`;

const driver = {
  firstRowOf: () => 'td[data-grid-row-index="0"]',
  async gotoDatabase(page: Page) {
    await page.goto(`${ORIGIN}/`);
  },
  async gotoTable(page: Page) {
    await page.goto(`${ORIGIN}/`);
  },
  probeSelectors: {
    firstRow: 'td[data-grid-row-index="0"]',
    schemaNode: ".react-flow__node",
    sidebarTable: '[data-testid="studio-navigation"] a[href*="view=table"]',
  },
  schemaLink: (page: Page) => page.locator("#schema"),
  schemaNodes: (page: Page) => page.locator(".react-flow__node"),
  sidebarTables: (page: Page) =>
    page.locator('[data-testid="studio-navigation"] a[href*="view=table"]'),
} as unknown as AppDriver;

let browser: Browser;

const session: TargetSession = {
  driver,
  async newContext(target) {
    const context = await target.newContext();

    await context.route(`${ORIGIN}/`, (route) =>
      route.fulfill({ body: STUDIO_PAGE, contentType: "text/html" }),
    );
    await context.route(`${ORIGIN}/slow.png`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, SLOW_IMAGE_MS));
      await route.fulfill({ body: "", contentType: "image/png" });
    });
    return context;
  },
  stop: () => Promise.resolve(),
};

async function runScenario(id: string): Promise<RunValues> {
  const scenario = createScenarios().find((item) => item.id === id)!;
  const context: ScenarioContext = {
    browser,
    datasets: UI_DATASETS,
    driver,
    log: () => undefined,
    session,
  };

  return await scenario.run(context);
}

describe.skipIf(!canRun)("loading scenarios in Chromium", () => {
  beforeAll(async () => {
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("times the cold open to the frame the first rows were painted in, not to after the page's load event", async () => {
    const values = await runScenario("open.cold");

    expect(values[""]).toBeLessThan(SLOW_IMAGE_MS / 2);
  });

  it("times the sidebar to the frame its first table link was painted in, not to after the page's load event", async () => {
    const values = await runScenario("sidebar.many-tables");

    expect(values[""]).toBeLessThan(SLOW_IMAGE_MS / 2);
    expect(values["table-links"]).toBe(1);
  });

  it("times the schema visualizer until its nodes are laid out and the page is quiet, not to the first hidden node", async () => {
    const values = await runScenario("schema.many-tables");

    expect(values[""]).toBeGreaterThanOrEqual(LAYOUT_MS);
    expect(values["max-long-task"]).toBeGreaterThanOrEqual(LAYOUT_MS - 20);
  });
});

const SLOW_KEY_MS = 120;

/** A table with a search box whose keydown handler runs `onKeyDown`. */
function searchPage(onKeyDown: string): string {
  return `
  <table><tr><td>row</td></tr></table>
  <button id="open">Search</button>
  <input id="search" style="display: none">
  <script>
    ${BUSY}
    const input = document.getElementById("search");
    document.getElementById("open").addEventListener("click", () => {
      input.style.display = "";
      input.focus();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        input.style.display = "none";
        return;
      }
      ${onKeyDown}
    });
  </script>`;
}

function searchContext(html: string): ScenarioContext {
  const searchDriver = {
    cell: (page: Page) => page.locator("td").first(),
    async gotoTable(page: Page) {
      await page.goto(`${ORIGIN}/search`);
    },
    probeSelectors: driver.probeSelectors,
    searchControl: (page: Page) => page.locator("#open"),
    searchInput: (page: Page) => page.locator("#search"),
    setRowsPerPage: () => Promise.resolve(),
    waitForRows: () => Promise.resolve(),
  } as unknown as AppDriver;

  return {
    browser,
    datasets: UI_DATASETS,
    driver: searchDriver,
    log: () => undefined,
    session: {
      driver: searchDriver,
      async newContext(target) {
        const context = await target.newContext();

        await context.route(`${ORIGIN}/search`, (route) =>
          route.fulfill({ body: html, contentType: "text/html" }),
        );
        return context;
      },
      stop: () => Promise.resolve(),
    },
  };
}

describe.skipIf(!canRun)("typing scenarios in Chromium", () => {
  const search = () =>
    createScenarios().find((item) => item.id === "type.search.r500")!;

  beforeAll(async () => {
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  // One scenario run per test: the keys are paced, so a run takes about 2.4 s
  // however fast the machine is, and two of them left almost nothing of the
  // 5 s a test gets.
  it("times each typed key from its keydown to the next paint, without the 150 ms the scenario leaves between keys", async () => {
    const values = await search().run(searchContext(searchPage("")));
    const keys = values[""] as number[];

    expect(keys).toHaveLength(TYPED_TEXT.length);
    expect(summarizeSamples(keys).median).toBeLessThan(SLOW_KEY_MS);
  });

  it("shows a 120 ms key handler in every typed key, over the 50 ms target", async () => {
    const values = await search().run(
      searchContext(searchPage(`busy(${SLOW_KEY_MS});`)),
    );
    const keys = values[""] as number[];
    const [metric] = applyBudgets(toMetrics(search(), [values], "wide71"));

    expect(keys).toHaveLength(TYPED_TEXT.length);
    expect(Math.min(...keys)).toBeGreaterThanOrEqual(SLOW_KEY_MS);
    expect(getBudgetResult(metric!)?.target).toBe(50);
    expect(getBudgetResult(metric!)?.tier).not.toBe("meets-target");
  });

  it("leaves 150 ms between keys, so work deferred until typing pauses for 100 ms, as the SQL editor's autocomplete is, runs between keys inside the window", async () => {
    const autocomplete = searchPage(
      `clearTimeout(window.later); window.later = setTimeout(() => busy(${SLOW_KEY_MS}), 100);`,
    );
    const values = await search().run(searchContext(autocomplete));

    // More than one run: pausing only after the last key would give one.
    expect(values.tbt).toBeGreaterThanOrEqual(
      2 * (SLOW_KEY_MS - LONG_TASK_THRESHOLD_MS),
    );
    expect(values["max-long-task"]).toBeGreaterThanOrEqual(SLOW_KEY_MS);
  });

  it("fails the run when a typed key doesn't reach the search box", async () => {
    const dropsDigits = searchPage(
      "if (/[0-9]/.test(event.key)) event.preventDefault();",
    );

    await expect(search().run(searchContext(dropsDigits))).rejects.toThrow(
      `the search box holds "${TYPED_TEXT}"`,
    );
  });
});
