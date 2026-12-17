import { existsSync } from "node:fs";

import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { summarizeSamples } from "../core/stats";
import { applyBudgets, getBudgetResult } from "./budgets";
import { Probe, type ProbeSelectors } from "./probe";
import { pointAndClick } from "./scenario";

// Needs Playwright's Chromium (`pnpm exec playwright install chromium`).
const canRun = existsSync(chromium.executablePath());

const ORIGIN = "http://probe.test";
const SELECTORS: ProbeSelectors = {
  firstRow: "#row",
  schemaNode: "#node",
  sidebarTable: "#link",
};
const BUSY = `
  function busy(ms) {
    const end = performance.now() + ms;
    while (performance.now() < end) {}
  }
`;

let browser: Browser;
const contexts: BrowserContext[] = [];

async function openPage(
  html: string,
  options: { beforeProbe?: (page: Page) => Promise<void> } = {},
): Promise<{ page: Page; probe: Probe }> {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();

  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ body: html, contentType: "text/html" }),
  );
  await options.beforeProbe?.(page);
  const probe = await Probe.attach(page, SELECTORS);
  await page.goto(`${ORIGIN}/`);

  return { page, probe };
}

describe.skipIf(!canRun)("Probe in Chromium", () => {
  beforeAll(async () => {
    browser = await chromium.launch();
  });

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map((context) => context.close()));
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("measures a 120 ms task in a click handler as a long task over budget, and a quick click as none", async () => {
    const { page, probe } = await openPage(`
      <button id="slow">slow</button> <button id="quick">quick</button>
      <script>
        ${BUSY}
        document.getElementById("slow").addEventListener("mousedown", () => busy(120));
      </script>`);

    await probe.settle();
    await probe.begin();
    await pointAndClick(page, page.locator("#slow"));
    await probe.settle();
    const slow = await probe.end();

    await probe.begin();
    await pointAndClick(page, page.locator("#quick"));
    await probe.settle();
    const quick = await probe.end();

    expect(slow.maxLongTaskMs).toBeGreaterThanOrEqual(110);
    expect(slow.totalBlockingTimeMs).toBeGreaterThanOrEqual(60);
    expect(slow.interactions).toHaveLength(1);
    expect(slow.interactions[0]!.type).toBe("click");
    expect(slow.interactions[0]!.latencyMs).toBeGreaterThanOrEqual(120);
    expect(quick.maxLongTaskMs).toBe(0);
    expect(quick.totalBlockingTimeMs).toBe(0);

    const [flagged, clean] = applyBudgets(
      [slow, quick].map((result) => ({
        id: "ui.grid.row-click.r25.max-long-task",
        kind: "timing" as const,
        samples: [result.maxLongTaskMs],
        scenario: "grid.row-click.r25",
        unit: "ms" as const,
        ...summarizeSamples([result.maxLongTaskMs]),
      })),
    );
    expect(getBudgetResult(flagged!)?.over).toBe(true);
    expect(getBudgetResult(clean!)?.over).toBe(false);
  });

  it("refuses to report long tasks when the browser can't observe them, instead of reporting none", async () => {
    const { probe } = await openPage("<p>no long tasks here</p>", {
      async beforeProbe(page) {
        await page.addInitScript(() => {
          const observe = Reflect.get(
            PerformanceObserver.prototype,
            "observe",
          ) as (
            this: PerformanceObserver,
            options?: PerformanceObserverInit,
          ) => void;
          PerformanceObserver.prototype.observe = function (options) {
            if (options?.type === "longtask") {
              throw new TypeError("longtask is not supported");
            }
            observe.call(this, options);
          };
        });
      },
    });

    await probe.begin();
    await expect(probe.end()).rejects.toThrow(/Long Tasks API/);
  });

  it("fails instead of hanging when the page stops painting frames", async () => {
    const { probe } = await openPage("<p>frozen</p>", {
      async beforeProbe(page) {
        await page.addInitScript(() => {
          window.requestAnimationFrame = () => 0;
        });
      },
    });

    await expect(probe.settle({ timeoutMs: 1_000 })).rejects.toThrow(
      /did not settle/,
    );
    await expect(probe.waitForSelector("#never", 1_000)).rejects.toThrow(
      /did not appear/,
    );
  }, 20_000);

  it("settles at the first frame painted after the page's last long task", async () => {
    const { page, probe } = await openPage(`
      <button id="open">open</button>
      <script>
        ${BUSY}
        document.getElementById("open").addEventListener("click", () => {
          const node = document.createElement("div");
          node.id = "node";
          node.textContent = "placed";
          document.body.append(node);
          // Lay the node out after it is first painted, as the schema
          // visualizer does.
          setTimeout(() => {
            busy(150);
            node.textContent = "laid out";
            window.laidOutAt = performance.now();
          }, 30);
        });
      </script>`);

    await probe.settle();
    await probe.begin();
    await pointAndClick(page, page.locator("#open"));
    const nodeAt = await probe.waitForSelector("#node");
    const settledAt = await probe.settle();
    const laidOutAt = await page.evaluate(
      () => (window as unknown as { laidOutAt: number }).laidOutAt,
    );

    expect(laidOutAt).toBeGreaterThan(nodeAt);
    expect(settledAt).toBeGreaterThanOrEqual(laidOutAt);
    expect(settledAt - laidOutAt).toBeLessThan(50);
  });

  it("marks the frame an element first appeared in, even when it was there before the page finished loading", async () => {
    const { page, probe } = await openPage(
      `
      <div id="row">first row</div>
      <img src="${ORIGIN}/slow.png">`,
      {
        async beforeProbe(page) {
          await page.route(`${ORIGIN}/slow.png`, async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 600));
            await route.fulfill({ body: "", contentType: "image/png" });
          });
        },
      },
    );

    // `goto` returned at the load event, after the slow image.
    const seenAfterLoad = await probe.waitForSelector("#row");
    const { marks } = await probe.end();

    expect(seenAfterLoad).toBeGreaterThan(500);
    expect(marks.firstRow).toBeLessThan(300);
    expect(page.url()).toBe(`${ORIGIN}/`);
  });
});
