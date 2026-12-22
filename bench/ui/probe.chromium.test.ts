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

  it("refuses to report long tasks when the browser ignores the request to observe them, as browsers without the API do", async () => {
    const { probe } = await openPage("<p>no long tasks here</p>", {
      async beforeProbe(page) {
        await page.addInitScript(() => {
          // A browser without the API leaves `longtask` out of the supported
          // types, and observe() only warns (Performance Timeline spec).
          const supported = PerformanceObserver.supportedEntryTypes.filter(
            (type) => type !== "longtask",
          );
          Object.defineProperty(PerformanceObserver, "supportedEntryTypes", {
            get: () => supported,
          });
          const observe = Reflect.get(
            PerformanceObserver.prototype,
            "observe",
          ) as (
            this: PerformanceObserver,
            options?: PerformanceObserverInit,
          ) => void;
          PerformanceObserver.prototype.observe = function (options) {
            if (options?.type !== "longtask") {
              observe.call(this, options);
            }
          };
        });
      },
    });

    await probe.begin();
    await expect(probe.end()).rejects.toThrow(/Long Tasks API/);
  });

  it("counts a wheel step from its own wheel event, not from an earlier one that scrolled nothing", async () => {
    const { page, probe } = await openPage(`
      <div id="scroller" style="width: 300px; height: 200px; overflow: auto">
        <div style="height: 4000px">rows</div>
      </div>
      <script>
        window.wheelTimes = [];
        addEventListener("wheel", (event) => {
          window.wheelTimes.push(event.timeStamp);
        }, { capture: true, passive: true });
      </script>`);
    await page.mouse.move(150, 100, { steps: 5 });
    await probe.settle();

    await probe.begin();
    // Nothing scrolls sideways, so this wheel event causes no scroll.
    await page.mouse.wheel(200, 0);
    await page.waitForTimeout(400);
    await page.mouse.wheel(0, 200);
    await probe.settle({ quietFrames: 2 });
    const result = await probe.end();
    const steps = result.interactions.filter(
      (interaction) => interaction.type === "wheel",
    );

    expect(await page.locator("#scroller").evaluate((el) => el.scrollTop)).toBe(
      200,
    );
    const wheelTimes = await page.evaluate(
      () => (window as unknown as { wheelTimes: number[] }).wheelTimes,
    );

    // Compared with the event's own timestamp, not with a time limit: a busy
    // machine can take over half a second to paint the scroll.
    expect(wheelTimes).toHaveLength(2);
    expect(steps.map((step) => step.start)).toEqual([wheelTimes[1]]);
  });

  it("starts a click in the window at that click, not at a press from before the window that never became one", async () => {
    const { page, probe } = await openPage(`
      <button id="open">open</button>
      <script>
        addEventListener("click", (event) => {
          window.clickedAt = event.timeStamp;
        }, { capture: true });
      </script>`);
    // A right click presses without a click event, and Enter on a focused
    // button clicks it without a press.
    await page.locator("#open").click({ button: "right" });
    await page.locator("#open").focus();
    await probe.settle();

    await probe.begin();
    await page.keyboard.press("Enter");
    await probe.settle();
    const { interactions } = await probe.end();
    const clickedAt = await page.evaluate(
      () => (window as unknown as { clickedAt: number }).clickedAt,
    );

    expect(
      interactions
        .filter((interaction) => interaction.type === "click")
        .map((interaction) => interaction.start),
    ).toEqual([clickedAt]);
  });

  it("counts a data request that failed or was cancelled, so a page that sent one never reads as one that sent none", async () => {
    const { page, probe } = await openPage("<p>idle</p>", {
      async beforeProbe(page) {
        await page.route(`${ORIGIN}/fails`, (route) => route.abort());
        // Never answered: the page cancels it.
        await page.route(`${ORIGIN}/cancelled`, () => undefined);
      },
    });
    await probe.settle();
    const requestsOf = async (send: () => Promise<void>) => {
      await probe.begin();
      await page.evaluate(send);
      await probe.settle();
      const { dataBytes, dataRequests } = await probe.end();

      return { dataBytes, dataRequests };
    };

    expect(
      await requestsOf(() =>
        fetch("/fails").then(
          () => undefined,
          () => undefined,
        ),
      ),
    ).toEqual({ dataBytes: 0, dataRequests: 1 });
    expect(
      await requestsOf(async () => {
        const controller = new AbortController();
        const sent = fetch("/cancelled", { signal: controller.signal });
        setTimeout(() => controller.abort(), 100);
        await sent.catch(() => undefined);
      }),
    ).toEqual({ dataBytes: 0, dataRequests: 1 });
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
    await expect(probe.measureRefreshInterval(40, 1_000)).rejects.toThrow(
      /refresh interval/,
    );
    await expect(
      probe.begin({ frames: true, timeoutMs: 1_000 }),
    ).rejects.toThrow(/did not paint/);
    await expect(probe.stopFrames(1_000)).rejects.toThrow(/did not paint/);
  }, 30_000);

  it("returns from begin() once the window's first frame is recorded, so input sent after it starts in a recorded frame", async () => {
    const { page, probe } = await openPage("<p>idle</p>");
    await probe.settle();
    // Just after a frame, so the next one is a whole refresh away.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve)),
    );

    await probe.begin({ frames: true });
    const recorded = await page.evaluate(
      () => window.__studioBench!.read().frames.length,
    );

    expect(recorded).toBeGreaterThan(0);
  });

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
          // visualizer does: late enough that the wait for the node sees it
          // before the layout starts, and early enough that the page can't
          // settle first (that takes 10 quiet frames, at least 167 ms).
          setTimeout(() => {
            busy(150);
            node.textContent = "laid out";
            window.laidOutAt = performance.now();
          }, 100);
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
    expect(settledAt - laidOutAt).toBeLessThan(250);
  });

  it("marks the frame an element first appeared in, even when it was there before the page finished loading", async () => {
    const { page, probe } = await openPage(
      `
      <div id="row">first row</div>
      <img src="${ORIGIN}/slow.png">`,
      {
        async beforeProbe(page) {
          await page.route(`${ORIGIN}/slow.png`, async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 2_000));
            await route.fulfill({ body: "", contentType: "image/png" });
          });
        },
      },
    );

    // `goto` returned at the load event, after the slow image.
    const seenAfterLoad = await probe.waitForSelector("#row");
    const { marks } = await probe.end();

    expect(seenAfterLoad).toBeGreaterThan(1_900);
    expect(marks.firstRow).toBeLessThan(1_000);
    expect(page.url()).toBe(`${ORIGIN}/`);
  });

  it("marks an element, and resolves a wait for it, in the first frame painted after it appeared", async () => {
    const { probe, page } = await openPage(`
      <script>
        window.frameTimes = [];
        requestAnimationFrame(function frame() {
          window.frameTimes.push(performance.now());
          requestAnimationFrame(frame);
        });
        addEventListener("load", () => {
          setTimeout(() => {
            window.insertedAt = performance.now();
            const row = document.createElement("div");
            row.id = "row";
            document.body.append(row);
          }, 500);
        });
      </script>`);

    const seenAt = await probe.waitForSelector("#row");
    const { marks } = await probe.end();
    const { frameTimes, insertedAt } = await page.evaluate(() => {
      const state = window as unknown as {
        frameTimes: number[];
        insertedAt: number;
      };
      return { frameTimes: state.frameTimes, insertedAt: state.insertedAt };
    });
    const framesBetween = (time: number) =>
      frameTimes.filter((frame) => frame > insertedAt && frame < time).length;

    expect(framesBetween(marks.firstRow!)).toBe(1);
    expect(framesBetween(seenAt)).toBe(1);
  });

  it("stops querying the page once the elements it marks have appeared", async () => {
    const { page, probe } = await openPage(
      `<div id="row">row</div> <a id="link">link</a>`,
      {
        async beforeProbe(page) {
          await page.addInitScript(() => {
            const query = Reflect.get(Document.prototype, "querySelector") as (
              this: Document,
              selector: string,
            ) => Element | null;
            const counted = window as unknown as { queries: number };
            counted.queries = 0;
            Document.prototype.querySelector = function (selector: string) {
              counted.queries += 1;
              return query.call(this, selector);
            };
          });
        },
      },
    );
    const queries = () =>
      page.evaluate(() => (window as unknown as { queries: number }).queries);

    await probe.settle();
    await probe.begin();
    await probe.settle();
    const before = await queries();
    await page.waitForTimeout(500);

    expect(await queries()).toBe(before);
  });
});
