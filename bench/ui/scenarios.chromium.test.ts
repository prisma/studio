import { existsSync } from "node:fs";

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AppDriver, TargetSession } from "../targets/types";
import { UI_DATASETS } from "./datasets";
import type { RunValues, ScenarioContext } from "./scenario";
import { createScenarios } from "./scenarios";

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
