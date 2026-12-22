import { existsSync } from "node:fs";

import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { summarizeSamples } from "../core/stats";
import type { AppDriver, TargetSession } from "../targets/types";
import { UI_DATASETS } from "./datasets";
import { frameStats, isSlowFrame } from "./frames";
import { Probe } from "./probe";
import type { RunValues, ScenarioContext } from "./scenario";
import { createScenarios } from "./scenarios";

// These tests assert on frame timing and input pacing in a real browser,
// which a loaded machine can skew, so they stay out of the default
// `pnpm test`: run them with STUDIO_INCLUDE_HEAVY_LOCAL_TESTS=1 and
// Playwright's Chromium (`pnpm exec playwright install chromium`).
const canRun =
  process.env.STUDIO_INCLUDE_HEAVY_LOCAL_TESTS === "1" &&
  existsSync(chromium.executablePath());

const ORIGIN = "http://frames.test";
const JANK_MS = 30;
const BUSY = `
  function busy(ms) {
    const end = performance.now() + ms;
    while (performance.now() < end) {}
  }
`;

interface InputEvent {
  kind: "key" | "wheel";
  repeat: boolean;
  time: number;
}

/**
 * A stand-in for Studio's grid: a scroller whose focus moves one cell per
 * arrow key, with content `width` px wide. Like Studio, it ignores a repeat
 * keydown within 50 ms of its last move. With `jankMs`, every scroll and
 * key press keeps the main thread busy that long, as a slow grid render
 * would. Every input event is reported to the test, which can't read the
 * page once the scenario closes it.
 */
function gridPage(jankMs: number, width = 20_000): string {
  return `
    <div id="grid" style="width: 1200px; height: 800px; overflow: auto">
      <div style="width: ${width}px; height: 20000px">
        <div class="cell" data-grid-row-index="0" style="width: 120px; height: 30px">first row</div>
      </div>
    </div>
    <script>
      function busy(ms) {
        const end = performance.now() + ms;
        while (performance.now() < end) {}
      }
      window.focused = { column: 1, row: 0 };
      let lastMove = -Infinity;
      document.getElementById("grid").addEventListener("scroll", () => {
        busy(${jankMs});
      }, { passive: true });
      addEventListener("wheel", (event) => {
        window.reportInput("wheel", event.timeStamp, false);
      }, { capture: true, passive: true });
      addEventListener("keydown", (event) => {
        window.reportInput("key", event.timeStamp, event.repeat);
        const now = Date.now();
        if (!event.repeat || now - lastMove >= 50) {
          lastMove = now;
          if (event.key === "ArrowDown") window.focused.row += 1;
          if (event.key === "ArrowRight") window.focused.column += 1;
        }
        busy(${jankMs});
      }, { capture: true });
    </script>`;
}

const driver = {
  cell: (page: Page) => page.locator(".cell"),
  firstRowOf: () => '[data-grid-row-index="0"]',
  focusedCell: (page: Page) =>
    page.evaluate(() => {
      const { column, row } = (
        window as unknown as { focused: { column: number; row: number } }
      ).focused;
      return { columnId: `c${column}_text`, rowIndex: row };
    }),
  gotoTable: async (page: Page) => {
    await page.goto(`${ORIGIN}/`);
  },
  gridScroller: (page: Page) => page.locator("#grid"),
  probeSelectors: {
    firstRow: '[data-grid-row-index="0"]',
    schemaNode: ".react-flow__node",
    sidebarTable: "nav a",
  },
  setRowsPerPage: () => Promise.resolve(),
  waitForRows: () => Promise.resolve(),
} as unknown as AppDriver;

let browser: Browser;
const contexts: BrowserContext[] = [];

async function openPage(html: string): Promise<{ page: Page; probe: Probe }> {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();

  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ body: html, contentType: "text/html" }),
  );
  const probe = await Probe.attach(page, driver.probeSelectors);
  await page.goto(`${ORIGIN}/`);

  return { page, probe };
}

async function runScenario(
  id: string,
  html: string,
): Promise<{ inputs: InputEvent[]; values: RunValues }> {
  const inputs: InputEvent[] = [];
  const session: TargetSession = {
    driver,
    async newContext(target) {
      const context = await target.newContext({
        viewport: { height: 900, width: 1440 },
      });

      await context.exposeFunction(
        "reportInput",
        (kind: InputEvent["kind"], time: number, repeat: boolean) => {
          inputs.push({ kind, repeat, time });
        },
      );
      await context.route(`${ORIGIN}/`, (route) =>
        route.fulfill({ body: html, contentType: "text/html" }),
      );
      return context;
    },
    stop: () => Promise.resolve(),
  };
  const scenario = createScenarios().find((item) => item.id === id)!;
  const context: ScenarioContext = {
    browser,
    datasets: UI_DATASETS,
    driver,
    log: () => undefined,
    session,
  };

  return { inputs, values: await scenario.run(context) };
}

/**
 * The share of slow frames, in percent, an idle page stays under: 20, but
 * on a display under about 57 Hz (50 Hz, say) no refresh fits 16.7 ms and
 * its allowance, so every frame is slow.
 */
function idleSlowLimit(refreshIntervalMs: number): number {
  return isSlowFrame(refreshIntervalMs, refreshIntervalMs) ? Infinity : 20;
}

function medianGap(inputs: InputEvent[]): number {
  const times = inputs.map((input) => input.time);

  return summarizeSamples(
    times.slice(1).map((time, index) => time - times[index]!),
  ).median;
}

describe.skipIf(!canRun)("frames in Chromium", () => {
  beforeAll(async () => {
    browser = await chromium.launch();
  });

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map((context) => context.close()));
  });

  afterAll(async () => {
    await browser?.close();
  });

  // The task must outlast two refreshes at 60 Hz (33.3 ms), or some frames
  // there still take only one: with 30 ms, every fifth. At any refresh rate,
  // 35 ms is enough to make every frame slow.
  it("records frame durations only when asked, and a 40 ms task in every frame makes most of them slow", async () => {
    const { page, probe } = await openPage(`
      <script>
        ${BUSY}
        window.janky = false;
        requestAnimationFrame(function frame() {
          if (window.janky) busy(40);
          requestAnimationFrame(frame);
        });
      </script>`);
    await probe.settle();
    const refreshIntervalMs = await probe.measureRefreshInterval();

    await probe.begin();
    await page.waitForTimeout(300);
    const unasked = await probe.end();

    await probe.begin({ frames: true });
    await page.waitForTimeout(500);
    await probe.stopFrames();
    const smooth = await probe.end();

    await page.evaluate(() => {
      (window as unknown as { janky: boolean }).janky = true;
    });
    await probe.begin({ frames: true });
    await page.waitForTimeout(500);
    await probe.stopFrames();
    const janky = await probe.end();

    expect(unasked.frameDurationsMs).toEqual([]);
    expect(smooth.frameDurationsMs.length).toBeGreaterThan(15);
    expect(
      frameStats(smooth.frameDurationsMs, refreshIntervalMs).slowPercent,
    ).toBeLessThan(idleSlowLimit(refreshIntervalMs));
    expect(
      frameStats(janky.frameDurationsMs, refreshIntervalMs).slowPercent,
    ).toBeGreaterThan(80);
  });

  it("records the whole frame that paints the last input, its rendering work included, and no frame after it", async () => {
    const { page, probe } = await openPage(`<script>${BUSY}</script>`);
    await probe.settle();

    await probe.begin({ frames: true });
    await page.waitForTimeout(200);
    // The last input's rendering work: 150 ms in the frame that paints it,
    // which is the frame stopFrames waits for. Queued in the same task, so it
    // can't land in an earlier frame.
    await page.evaluate(() => {
      requestAnimationFrame(() =>
        (window as unknown as { busy: (ms: number) => void }).busy(150),
      );
      return window.__studioBench!.stopFrames();
    });
    const stopped = (await probe.end()).frameDurationsMs;
    await page.waitForTimeout(300);
    const later = (await probe.end()).frameDurationsMs.length;

    expect(stopped.length).toBeGreaterThan(3);
    expect(stopped[stopped.length - 1]).toBeGreaterThan(120);
    expect(later).toBe(stopped.length);
  });

  it("measures the refresh interval as the idle page's frame interval, matching the frames it paints in a second", async () => {
    const { page, probe } = await openPage(`
      <script>
        window.frameCount = 0;
        requestAnimationFrame(function frame() {
          window.frameCount += 1;
          requestAnimationFrame(frame);
        });
      </script>`);
    await probe.settle();

    const refreshIntervalMs = await probe.measureRefreshInterval();
    const counted = () =>
      page.evaluate(
        () => (window as unknown as { frameCount: number }).frameCount,
      );
    const before = await counted();
    await page.waitForTimeout(1_000);
    const framesPerSecond = (await counted()) - before;

    // Within 10 % of the frames the page actually painted in a second.
    expect(1_000 / refreshIntervalMs).toBeGreaterThan(framesPerSecond * 0.9);
    expect(1_000 / refreshIntervalMs).toBeLessThan(framesPerSecond * 1.1);
  });

  it("scrolls with one gesture that Chromium merges while the grid is busy, instead of a queue of wheel scrolls, and reports the dropped frames", async () => {
    const { inputs, values } = await runScenario(
      "grid.scroll-y-continuous.r500",
      gridPage(JANK_MS),
    );
    const wheels = inputs.filter((input) => input.kind === "wheel");
    const refreshIntervalMs = values.refreshIntervalMs as number;

    // On an idle page the gesture sends about one wheel event per frame
    // (about 170 at 72 Hz). With a 30 ms task on every scroll, Chromium
    // merges them: 70 to 80 reach the page.
    expect(wheels.length).toBeLessThan(100);
    // 6,000 px at 2,500 px/s.
    expect(values.gestureMs).toBeGreaterThan(2_300);
    expect(values["slow-frames"]).toBeGreaterThan(50);
    expect(values[""]).toBeGreaterThan(1.5 * refreshIntervalMs);
  }, 30_000);

  it("reports few slow frames when the grid keeps up with continuous scrolling, with about one wheel event per frame", async () => {
    const { inputs, values } = await runScenario(
      "grid.scroll-x-continuous.r500",
      gridPage(0),
    );
    const wheels = inputs.filter((input) => input.kind === "wheel");
    const refreshIntervalMs = values.refreshIntervalMs as number;

    expect(values["slow-frames"]).toBeLessThan(
      idleSlowLimit(refreshIntervalMs),
    );
    expect(medianGap(wheels)).toBeGreaterThan(0.5 * refreshIntervalMs);
    expect(medianGap(wheels)).toBeLessThan(1.5 * refreshIntervalMs);
    expect(values.gestureMs).toBeGreaterThan(2_300);
    expect(values.gestureMs).toBeLessThan(3_500);
  }, 30_000);

  it("records how long the gesture took, so a grid busy enough to slow it down shows a longer gesture", async () => {
    const quiet = await runScenario(
      "grid.scroll-y-continuous.r500",
      gridPage(0),
    );
    // An 800 ms task in every frame while the wheel moves. Chromium paces the
    // gesture itself, so this delays only its end, by about one such frame.
    const busy = await runScenario(
      "grid.scroll-y-continuous.r500",
      `${gridPage(0)}
      <script>
        ${BUSY}
        let lastWheel = -Infinity;
        addEventListener("wheel", () => {
          lastWheel = performance.now();
        }, { capture: true, passive: true });
        requestAnimationFrame(function frame(now) {
          if (now - lastWheel < 100) busy(800);
          requestAnimationFrame(frame);
        });
      </script>`,
    );

    expect(busy.values.gestureMs).toBeGreaterThan(
      (quiet.values.gestureMs as number) + 400,
    );
  }, 45_000);

  it("fails when the grid can't scroll the whole distance", async () => {
    // 1200 px wide with 3000 px of content: it ends at 1800 px, as headless
    // Chromium hides scrollbars.
    await expect(
      runScenario("grid.scroll-x-continuous.r500", gridPage(0, 3_000)),
    ).rejects.toThrow("grid scrolled 6000 px (1800 px)");
  }, 30_000);

  it("holds each arrow key with repeat keydowns on the OS's clock, even while the grid is busy", async () => {
    const { inputs, values } = await runScenario(
      "grid.arrow-keys-held.r500",
      gridPage(JANK_MS),
    );
    const keys = inputs.filter((input) => input.kind === "key");

    // 40 keydowns per key (ArrowDown, then ArrowRight): the press, then 39
    // repeats, 33 ms apart. The scenario checks the page received all 80,
    // and that focus moved down and right, by fewer cells than keydowns
    // because the page ignores fast repeats as Studio does.
    expect(keys).toHaveLength(80);
    expect(keys.filter((key) => key.repeat)).toHaveLength(78);
    expect(medianGap(keys)).toBeGreaterThan(28);
    expect(medianGap(keys)).toBeLessThan(38);
    expect(values["slow-frames"]).toBeGreaterThan(30);
  }, 30_000);
});
