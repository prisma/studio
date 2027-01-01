/**
 * The UI benchmark scenarios. Metric ids are `ui.<scenario id>` for a
 * scenario's main metric and `ui.<scenario id>.<name>` for the others. They
 * are a public contract (see Architecture/benchmark.md): renaming one is a
 * breaking change.
 */
import type { Page } from "playwright";

import type { AppDriver, BundleFile } from "../targets/types";
import { frameStats } from "./frames";
import type { Probe, WindowResult } from "./probe";
import {
  type MetricSpec,
  openTable,
  pointAndClick,
  pointAt,
  type RunValues,
  type Scenario,
  type ScenarioContext,
  scrollGesture,
  sendOnSchedule,
  type UiTable,
  withPage,
} from "./scenario";
import { SCRIPT_START_TRACE_CATEGORIES, scriptStartMsFromTrace } from "./trace";

const ROWS_PER_PAGE = [25, 100, 500] as const;
const KEY_PRESSES_PER_DIRECTION = 8;
const ROW_CLICKS = 6;
const SCROLL_STEPS = 20;
const SCROLL_STEP_PX = 300;
/**
 * Continuous scrolling covers the same 6,000 px as the stepped scroll in one
 * scroll gesture at 2,500 px/s, which takes about 2.4 s.
 */
const CONTINUOUS_SCROLL_PX = SCROLL_STEPS * SCROLL_STEP_PX;
const CONTINUOUS_SCROLL_SPEED = 2_500;
/** Keydowns per held key: the press, then the repeats. */
const HELD_KEY_PRESSES = 40;
/**
 * Key repeat about 30 times a second, Windows' default rate. The initial
 * delay before the first repeat is left out: nothing is drawn in it.
 */
const KEY_REPEAT_INTERVAL_MS = 33;
/** Large data sets can keep the page busy far longer than the default. */
const SLOW_SETTLE = { timeoutMs: 180_000 };
/**
 * What the typing scenarios type, one key at a time. Playwright types with
 * its own US layout, where lowercase letters and digits need no modifier.
 * The first key opens a focused cell's editor, as any printable key but
 * Space does.
 */
export const TYPED_TEXT = "orders42";
/** Rows of `rows_5m` in the SQL result: the table has 50,000 at scale 0.01. */
const SQL_RESULT_ROWS = 1000;

const WINDOW_METRICS: MetricSpec[] = [
  { kind: "timing", name: "max-long-task", unit: "ms" },
  { kind: "timing", name: "tbt", unit: "ms" },
  { kind: "timing", name: "main-thread", unit: "ms" },
  { kind: "deterministic", name: "dom-nodes", unit: "count" },
  { kind: "deterministic", name: "data-requests", unit: "count" },
  { kind: "deterministic", name: "data-bytes", unit: "bytes" },
];

function windowValues(result: WindowResult): RunValues {
  return {
    "data-bytes": result.dataBytes,
    "data-requests": result.dataRequests,
    "dom-nodes": result.domNodes,
    "main-thread": result.mainThreadMs,
    "max-long-task": result.maxLongTaskMs,
    tbt: result.totalBlockingTimeMs,
  };
}

/**
 * `inputDetail` is the run value about the input itself that `slow-frames`
 * records in its details next to the display's refresh interval.
 */
function frameMetrics(inputDetail: string): MetricSpec[] {
  return [
    { kind: "timing", name: "", unit: "ms" },
    { kind: "timing", name: "longest-frame", unit: "ms" },
    {
      details: ["refreshIntervalMs", "refreshHz", inputDetail],
      kind: "timing",
      name: "slow-frames",
      unit: "percent",
    },
    { kind: "timing", name: "max-long-task", unit: "ms" },
    { kind: "timing", name: "tbt", unit: "ms" },
    { kind: "deterministic", name: "dom-nodes", unit: "count" },
  ];
}

/**
 * Records every frame while `sendInput` runs: p95 frame time as the main
 * metric, the longest frame, and the percent of frames slower than 60 fps,
 * with the display's refresh interval measured on the idle page first.
 * `sendInput` resolves with run values about the input itself, such as how
 * long it took.
 */
async function measureFrames(
  probe: Probe,
  sendInput: () => Promise<RunValues>,
): Promise<{ result: WindowResult; values: RunValues }> {
  const refreshIntervalMs = await probe.measureRefreshInterval();

  await probe.begin({ frames: true });
  const inputValues = await sendInput();
  await probe.stopFrames();
  await probe.settle({ quietFrames: 2 });
  const result = await probe.end();
  const stats = frameStats(result.frameDurationsMs, refreshIntervalMs);

  return {
    result,
    values: {
      "": stats.p95Ms,
      "dom-nodes": result.domNodes,
      ...inputValues,
      "longest-frame": stats.longestMs,
      "max-long-task": result.maxLongTaskMs,
      refreshHz: 1000 / refreshIntervalMs,
      refreshIntervalMs,
      "slow-frames": stats.slowPercent,
      tbt: result.totalBlockingTimeMs,
    },
  };
}

function clicks(result: WindowResult) {
  return result.interactions.filter(
    (interaction) => interaction.type === "click",
  );
}

function expectState(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Scenario did not reach the expected state: ${message}`);
  }
}

/** Where the arrow-key scenarios start: `c01_text` in the first row. */
const ARROW_KEYS_START = { column: 1, row: 0 };

/**
 * How far focus moved from `ARROW_KEYS_START` in the 71-column table. The
 * grid renders only the columns near the screen, so a column's position comes
 * from its name instead: the seeder numbers the columns after `id`
 * (`c01_text`, `c02_integer`, …).
 */
async function focusMoves(
  driver: AppDriver,
  page: Page,
): Promise<{ down: number; right: number }> {
  const cell = await driver.focusedCell(page);

  expectState(cell !== null, "a grid cell has focus");

  return {
    down: cell!.rowIndex - ARROW_KEYS_START.row,
    right:
      Number(/^c(\d+)_/.exec(cell!.columnId)?.[1] ?? 0) -
      ARROW_KEYS_START.column,
  };
}

/** A fast typist's pace from key to key, about 80 words a minute. */
const KEY_INTERVAL_MS = 150;

/**
 * Types `TYPED_TEXT` into whatever has focus, one real key press at a time,
 * at most one every `KEY_INTERVAL_MS`, so work deferred until typing pauses
 * for less (the SQL editor's 100 ms autocomplete) runs between keys, as for
 * a person. Returns the window, with one latency per key; it ends before
 * work deferred longer (the SQL draft's 250 ms save, the search's 350 ms
 * query, the SQL lint's 500 ms).
 */
async function typeText(
  page: Page,
  probe: Probe,
): Promise<{ keys: number[]; result: WindowResult }> {
  await probe.begin();
  for (const key of TYPED_TEXT) {
    const nextKeyAt = Date.now() + KEY_INTERVAL_MS;
    await page.keyboard.press(key);
    await probe.settle({ quietFrames: 3 });
    await page.waitForTimeout(Math.max(0, nextKeyAt - Date.now()));
  }
  await probe.settle({ quietFrames: 3 });
  const result = await probe.end();
  const keys = result.interactions
    .filter((interaction) => interaction.type === "key")
    .map((interaction) => interaction.latencyMs);

  expectState(
    keys.length === TYPED_TEXT.length,
    `${TYPED_TEXT.length} key presses were timed (${keys.length})`,
  );

  return { keys, result };
}

const coldOpen: Scenario = {
  dataset: (datasets) => datasets.big.dataset,
  id: "open.cold",
  metrics: [
    { kind: "timing", name: "", unit: "ms" },
    ...WINDOW_METRICS,
    { kind: "deterministic", name: "asset-bytes", unit: "bytes" },
  ],
  async run(context) {
    const { big } = context.datasets;

    return await withPage(context, async (page, probe) => {
      await probe.beginNavigation();
      await context.driver.gotoTable(page, big);
      // `goto` returns at the load event, which can come after the rows are
      // painted: the probe marked the frame they first appeared in.
      await probe.waitForSelector(
        context.driver.firstRowOf(big),
        SLOW_SETTLE.timeoutMs,
      );
      await probe.settle(SLOW_SETTLE);
      const result = await probe.end();
      const firstRowsAt = result.marks.firstRow;

      expectState(firstRowsAt !== undefined, "the first rows were painted");

      return {
        "": firstRowsAt!,
        ...windowValues(result),
        "asset-bytes": result.otherBytes,
      };
    });
  },
  title: "Cold open of the table with millions of rows, to first rows painted",
};

function pageTurn(rowsPerPage: number): Scenario {
  return {
    dataset: (datasets) => datasets.wide.dataset,
    id: `page.next.r${rowsPerPage}`,
    metrics: [
      { kind: "timing", name: "", unit: "ms" },
      { kind: "timing", name: "back", unit: "ms" },
      ...WINDOW_METRICS,
    ],
    async run(context) {
      const { driver } = context;
      const { wide } = context.datasets;

      return await withPage(context, async (page, probe) => {
        await openTable(context, page, probe, wide, rowsPerPage);
        const firstRow = driver.firstRowOf(wide);
        const pageOne = (await page.locator(firstRow).textContent()) ?? "";

        await probe.begin();
        await pointAndClick(page, driver.nextPageControl(page));
        const nextAt = await probe.waitForTextChange(firstRow, pageOne);
        await probe.settle();
        const pageTwo = (await page.locator(firstRow).textContent()) ?? "";
        await pointAndClick(page, driver.previousPageControl(page));
        const backAt = await probe.waitForTextChange(firstRow, pageTwo);
        await probe.settle();
        const result = await probe.end();
        const [next, back] = clicks(result);

        expectState(
          next !== undefined && back !== undefined,
          "both page buttons were clicked",
        );
        expectState(
          (await page.locator(firstRow).textContent()) === pageOne,
          "back on page one",
        );

        return {
          "": nextAt - next!.start,
          back: backAt - back!.start,
          ...windowValues(result),
        };
      });
    },
    title: `Next page and back, ${rowsPerPage} rows per page, 71 columns`,
  };
}

function arrowKeys(rowsPerPage: number): Scenario {
  return {
    dataset: (datasets) => datasets.wide.dataset,
    id: `grid.arrow-keys.r${rowsPerPage}`,
    metrics: [{ kind: "timing", name: "", unit: "ms" }, ...WINDOW_METRICS],
    async run(context) {
      const { driver } = context;

      return await withPage(context, async (page, probe) => {
        await openTable(
          context,
          page,
          probe,
          context.datasets.wide,
          rowsPerPage,
        );
        await pointAndClick(
          page,
          driver.cell(page, ARROW_KEYS_START.row, ARROW_KEYS_START.column),
        );
        // Past the grid's typing-to-edit grace period after a focusing click.
        await page.waitForTimeout(400);
        await probe.settle();

        await probe.begin();
        for (const key of ["ArrowDown", "ArrowRight"]) {
          for (let press = 0; press < KEY_PRESSES_PER_DIRECTION; press++) {
            await page.keyboard.press(key);
            await probe.settle({ quietFrames: 3 });
          }
        }
        const result = await probe.end();
        const { down, right } = await focusMoves(driver, page);

        expectState(
          down === KEY_PRESSES_PER_DIRECTION,
          `focus moved down ${KEY_PRESSES_PER_DIRECTION} rows (${down})`,
        );
        expectState(
          right === KEY_PRESSES_PER_DIRECTION,
          `focus moved right ${KEY_PRESSES_PER_DIRECTION} columns (${right})`,
        );

        return {
          "": result.interactions
            .filter((interaction) => interaction.type === "key")
            .map((interaction) => interaction.latencyMs),
          ...windowValues(result),
        };
      });
    },
    title: `Arrow-key cell moves (input to next paint), ${rowsPerPage} rows per page`,
  };
}

function rowClicks(rowsPerPage: number): Scenario {
  return {
    dataset: (datasets) => datasets.wide.dataset,
    id: `grid.row-click.r${rowsPerPage}`,
    metrics: [{ kind: "timing", name: "", unit: "ms" }, ...WINDOW_METRICS],
    async run(context) {
      const { driver } = context;

      return await withPage(context, async (page, probe) => {
        await openTable(
          context,
          page,
          probe,
          context.datasets.wide,
          rowsPerPage,
        );

        await probe.begin();
        for (let row = 1; row <= ROW_CLICKS; row++) {
          await pointAndClick(page, driver.rowSelector(page, row));
          await probe.settle({ quietFrames: 3 });
        }
        const result = await probe.end();

        // A plain click selects only the clicked row.
        expectState(
          (await driver.selectedRowIndexes(page)).join() === String(ROW_CLICKS),
          `only row ${ROW_CLICKS}, the last one clicked, is selected`,
        );

        return {
          "": clicks(result).map((interaction) => interaction.latencyMs),
          ...windowValues(result),
        };
      });
    },
    title: `Row selection clicks (input to next paint), ${rowsPerPage} rows per page`,
  };
}

function scroll(axis: "X" | "Y"): Scenario {
  const rowsPerPage = 500;

  return {
    dataset: (datasets) => datasets.wide.dataset,
    id: `grid.scroll-${axis.toLowerCase()}.r${rowsPerPage}`,
    metrics: [
      { kind: "timing", name: "", unit: "ms" },
      { kind: "timing", name: "step-latency", unit: "ms" },
      { kind: "timing", name: "max-long-task", unit: "ms" },
      { kind: "timing", name: "tbt", unit: "ms" },
      { kind: "deterministic", name: "dom-nodes", unit: "count" },
    ],
    async run(context) {
      const { driver } = context;

      return await withPage(context, async (page, probe) => {
        await openTable(
          context,
          page,
          probe,
          context.datasets.wide,
          rowsPerPage,
        );
        const scroller = driver.gridScroller(page);
        await pointAt(page, scroller);
        await probe.settle();

        await probe.begin();
        for (let step = 0; step < SCROLL_STEPS; step++) {
          await page.mouse.wheel(
            axis === "X" ? SCROLL_STEP_PX : 0,
            axis === "Y" ? SCROLL_STEP_PX : 0,
          );
          await probe.settle({ quietFrames: 2 });
        }
        const result = await probe.end();
        const scrolled = await scroller.evaluate(
          (element, horizontal) =>
            horizontal ? element.scrollLeft : element.scrollTop,
          axis === "X",
        );

        expectState(
          scrolled >= SCROLL_STEP_PX * (SCROLL_STEPS - 1),
          `grid scrolled ${SCROLL_STEPS} steps (${scrolled} px)`,
        );

        return {
          "": result.mainThreadMs,
          "dom-nodes": result.domNodes,
          "max-long-task": result.maxLongTaskMs,
          "step-latency": result.interactions
            .filter((interaction) => interaction.type === "wheel")
            .map((interaction) => interaction.latencyMs),
          tbt: result.totalBlockingTimeMs,
        };
      });
    },
    title: `${SCROLL_STEPS} ${axis === "X" ? "horizontal" : "vertical"} wheel steps of ${SCROLL_STEP_PX} px, ${rowsPerPage} rows per page (main-thread time)`,
  };
}

function continuousScroll(axis: "X" | "Y"): Scenario {
  const rowsPerPage = 500;

  return {
    dataset: (datasets) => datasets.wide.dataset,
    id: `grid.scroll-${axis.toLowerCase()}-continuous.r${rowsPerPage}`,
    metrics: frameMetrics("gestureMs"),
    async run(context) {
      const { driver } = context;

      return await withPage(context, async (page, probe) => {
        await openTable(
          context,
          page,
          probe,
          context.datasets.wide,
          rowsPerPage,
        );
        const scroller = driver.gridScroller(page);
        await pointAt(page, scroller);
        await probe.settle();

        const position = () =>
          scroller.evaluate(
            (element, horizontal) =>
              horizontal ? element.scrollLeft : element.scrollTop,
            axis === "X",
          );
        const start = await position();
        let scrolled = 0;
        const { values } = await measureFrames(probe, async () => {
          const gestureMs = await scrollGesture(page, scroller, {
            speed: CONTINUOUS_SCROLL_SPEED,
            x: axis === "X" ? CONTINUOUS_SCROLL_PX : 0,
            y: axis === "Y" ? CONTINUOUS_SCROLL_PX : 0,
          });
          // Read as the gesture ends, so a grid that hasn't caught up with
          // it fails the check instead of ending the frames early.
          scrolled = (await position()) - start;

          return { gestureMs };
        });

        // Less 1 px: the end can be fractional, the position rounded.
        expectState(
          scrolled >= CONTINUOUS_SCROLL_PX - 1,
          `grid scrolled ${CONTINUOUS_SCROLL_PX} px (${scrolled} px)`,
        );

        return values;
      });
    },
    title: `Continuous ${axis === "X" ? "horizontal" : "vertical"} scrolling, one ${CONTINUOUS_SCROLL_PX} px scroll gesture at ${CONTINUOUS_SCROLL_SPEED} px/s, ${rowsPerPage} rows per page (p95 frame time)`,
  };
}

function heldArrowKeys(rowsPerPage: number): Scenario {
  return {
    dataset: (datasets) => datasets.wide.dataset,
    id: `grid.arrow-keys-held.r${rowsPerPage}`,
    metrics: frameMetrics("inputLateMs"),
    async run(context) {
      const { driver } = context;

      return await withPage(context, async (page, probe) => {
        await openTable(
          context,
          page,
          probe,
          context.datasets.wide,
          rowsPerPage,
        );
        await pointAndClick(
          page,
          driver.cell(page, ARROW_KEYS_START.row, ARROW_KEYS_START.column),
        );
        // Past the grid's typing-to-edit grace period after a focusing click.
        await page.waitForTimeout(400);
        await probe.settle();

        const { result, values } = await measureFrames(probe, async () => {
          let maxLateMs = 0;

          for (const key of ["ArrowDown", "ArrowRight"]) {
            // Pressing a key that is already down sends a repeat keydown
            // (`repeat: true`), as holding it does.
            const lateMs = await sendOnSchedule(
              HELD_KEY_PRESSES,
              KEY_REPEAT_INTERVAL_MS,
              () => page.keyboard.down(key),
            );
            maxLateMs = Math.max(maxLateMs, lateMs);
            await page.keyboard.up(key);
          }

          return { inputLateMs: maxLateMs };
        });

        const keydowns = result.interactions.filter(
          (interaction) => interaction.type === "key",
        ).length;
        const { down, right } = await focusMoves(driver, page);

        expectState(
          keydowns === 2 * HELD_KEY_PRESSES,
          `the page received ${2 * HELD_KEY_PRESSES} keydowns (${keydowns})`,
        );
        // Studio ignores a repeat within 50 ms of its last move, so a grid
        // that keeps up moves on about every other 33 ms repeat, and one too
        // slow for that on every repeat. The press itself always moves, so
        // two moves show that a repeat did too.
        expectState(
          down >= 2 && down <= HELD_KEY_PRESSES,
          `focus moved down 2 to ${HELD_KEY_PRESSES} rows (${down})`,
        );
        expectState(
          right >= 2 && right <= HELD_KEY_PRESSES,
          `focus moved right 2 to ${HELD_KEY_PRESSES} columns (${right})`,
        );

        return values;
      });
    },
    title: `Held arrow keys, repeating every ${KEY_REPEAT_INTERVAL_MS} ms, down then right, ${rowsPerPage} rows per page (p95 frame time)`,
  };
}

const openLargeValues: Scenario = {
  dataset: (datasets) => datasets.largeValues.dataset,
  id: "open.large-values",
  metrics: [{ kind: "timing", name: "", unit: "ms" }, ...WINDOW_METRICS],
  async run(context) {
    const { driver } = context;
    const { largeValues, wide } = context.datasets;
    const firstRow = driver.firstRowOf(largeValues);

    return await withPage(context, async (page, probe) => {
      await openTable(context, page, probe, wide, 25);
      expectState(
        (await page.locator(firstRow).count()) === 0,
        "the first row is not in the page before the click",
      );

      await probe.begin();
      // Waiting from before the click, as in `sidebarOpen`.
      const painted = probe.waitForSelector(firstRow, SLOW_SETTLE.timeoutMs);
      painted.catch(() => undefined);
      await pointAndClick(page, driver.sidebarTable(page, largeValues));
      const shownAt = await painted;
      await probe.settle(SLOW_SETTLE);
      const result = await probe.end();
      const [click] = clicks(result);

      expectState(click !== undefined, "the sidebar link was clicked");
      expectState(result.dataBytes > 0, "the click fetched rows");

      return { "": shownAt - click!.start, ...windowValues(result) };
    });
  },
  title: "Open a page of large text and JSON values from the sidebar",
};

/**
 * Tables the sidebar scenarios open, by their key in `UiDatasets`. Each
 * switch starts on the other table. `name` is the table's dataset name, as
 * it appears in the scenario id.
 */
const SIDEBAR_OPEN_TABLES = [
  { from: "big", key: "wide", name: "wide71", title: "the 71-column table" },
  {
    from: "wide",
    key: "big",
    name: "rows5m",
    title: "the table with millions of rows",
  },
] as const;

type SidebarOpenTable = (typeof SIDEBAR_OPEN_TABLES)[number];

/** Waits until `table`'s first rows are shown and the page is quiet. */
async function waitUntilShown(
  context: ScenarioContext,
  page: Page,
  probe: Probe,
  table: UiTable,
): Promise<void> {
  await page
    .locator(context.driver.firstRowOf(table))
    .waitFor({ timeout: SLOW_SETTLE.timeoutMs });
  await probe.settle(SLOW_SETTLE);
}

/**
 * Opening a table from the sidebar of a Studio that is already loaded, to
 * the frame its first rows were painted in.
 *
 * Every run starts in a fresh browser context, so Studio's row cache starts
 * empty. `cold` opens the other table first, then clicks this one: its
 * rows have never been fetched. `warm` opens this table first, switches to
 * the other one and comes back: the rows from the first visit are still
 * cached (Studio keeps them for 5 minutes after you leave the table, and
 * never marks them stale; see Architecture/db-state.md). The scenario
 * checks that the cold click fetched rows and that the warm one fetched
 * none.
 */
function sidebarOpen(spec: SidebarOpenTable, cache: "cold" | "warm"): Scenario {
  return {
    dataset: (datasets) => datasets[spec.key].dataset,
    id: `open.sidebar.${spec.name}.${cache}`,
    metrics: [{ kind: "timing", name: "", unit: "ms" }, ...WINDOW_METRICS],
    async run(context) {
      const { driver } = context;
      const table = context.datasets[spec.key];
      const other = context.datasets[spec.from];
      const firstRow = driver.firstRowOf(table);

      return await withPage(context, async (page, probe) => {
        if (cache === "warm") {
          await driver.gotoTable(page, table);
          await waitUntilShown(context, page, probe, table);
          await pointAndClick(page, driver.sidebarTable(page, other));
        } else {
          await driver.gotoTable(page, other);
        }
        await waitUntilShown(context, page, probe, other);

        // The person was working in the grid, so the pointer comes from
        // there and crosses it on the way to the sidebar.
        await pointAt(page, driver.cell(page, 2, 1));
        await probe.settle();
        expectState(
          (await page.locator(firstRow).count()) === 0,
          `${spec.name}'s first row is not in the page before the click`,
        );

        await probe.begin();
        // Waiting from before the click, so rows shown at once are timed
        // from the frame they were painted in, even when that is before the
        // click returns.
        const painted = probe.waitForSelector(firstRow, SLOW_SETTLE.timeoutMs);
        painted.catch(() => undefined);
        await pointAndClick(page, driver.sidebarTable(page, table));
        const shownAt = await painted;
        await probe.settle(SLOW_SETTLE);
        const result = await probe.end();
        const [click] = clicks(result);

        expectState(click !== undefined, "the sidebar link was clicked");
        // Bytes, because a request that failed or was cancelled counts too.
        expectState(
          cache === "cold" ? result.dataBytes > 0 : result.dataRequests === 0,
          cache === "cold"
            ? "the first visit fetched rows"
            : `the return showed cached rows (${result.dataRequests} data requests)`,
        );

        return { "": shownAt - click!.start, ...windowValues(result) };
      });
    },
    title:
      cache === "cold"
        ? `Open ${spec.title} from the sidebar for the first time (cold row cache), to first rows painted`
        : `Return to ${spec.title} from the sidebar (warm row cache), to first rows painted`,
  };
}

const sidebarManyTables: Scenario = {
  dataset: (datasets) => datasets.manyTables.dataset,
  id: "sidebar.many-tables",
  metrics: [
    { kind: "timing", name: "", unit: "ms" },
    ...WINDOW_METRICS,
    { kind: "deterministic", name: "table-links", unit: "count" },
  ],
  async run(context) {
    const { driver } = context;

    return await withPage(context, async (page, probe) => {
      await probe.beginNavigation();
      await driver.gotoDatabase(page, context.datasets.manyTables.database);
      await probe.waitForSelector(
        driver.probeSelectors.sidebarTable,
        SLOW_SETTLE.timeoutMs,
      );
      await probe.settle(SLOW_SETTLE);
      const result = await probe.end();
      const firstLinkAt = result.marks.sidebarTable;

      expectState(
        firstLinkAt !== undefined,
        "the first sidebar table was painted",
      );

      return {
        "": firstLinkAt!,
        ...windowValues(result),
        "table-links": await driver.sidebarTables(page).count(),
      };
    });
  },
  title:
    "Cold open of the database with 1,500 extra tables, to first sidebar table",
};

const schemaManyTables: Scenario = {
  dataset: (datasets) => datasets.manyTables.dataset,
  id: "schema.many-tables",
  metrics: [
    { kind: "timing", name: "", unit: "ms" },
    ...WINDOW_METRICS,
    { kind: "deterministic", name: "nodes", unit: "count" },
  ],
  async run(context) {
    const { driver } = context;

    return await withPage(context, async (page, probe) => {
      await driver.gotoDatabase(page, context.datasets.manyTables.database);
      await probe.waitForSelector(
        driver.probeSelectors.sidebarTable,
        SLOW_SETTLE.timeoutMs,
      );
      await probe.settle(SLOW_SETTLE);

      await probe.begin();
      await pointAndClick(page, driver.schemaLink(page));
      const nodesAt = await probe.waitForSelector(
        driver.probeSelectors.schemaNode,
        SLOW_SETTLE.timeoutMs,
      );
      // The visualizer renders its nodes hidden, then lays them out: wait
      // until the page is quiet after the layout too.
      const settledAt = await probe.settle(SLOW_SETTLE);
      const result = await probe.end();
      const [click] = clicks(result);

      expectState(click !== undefined, "the schema link was clicked");

      return {
        "": Math.max(nodesAt, settledAt) - click!.start,
        ...windowValues(result),
        nodes: await driver.schemaNodes(page).count(),
      };
    });
  },
  title:
    "Open the schema visualizer with 1,500 extra tables, until laid out and quiet",
};

const bundleSizes: Scenario = {
  dataset: () => undefined,
  id: "bundle",
  metrics: [
    { kind: "deterministic", name: "", unit: "bytes" },
    { kind: "deterministic", name: "gzip", unit: "bytes" },
    { kind: "deterministic", name: "brotli", unit: "bytes" },
    { kind: "deterministic", name: "css", unit: "bytes" },
    { kind: "deterministic", name: "lazy-js", unit: "bytes" },
    { kind: "deterministic", name: "package-ui-js", unit: "bytes" },
  ],
  requires: ["bundle"],
  run(context) {
    const bundle = context.session.bundle;

    if (!bundle) {
      throw new Error("This target does not report its bundle");
    }

    const { files } = bundle;
    const sum = (
      filter: (file: BundleFile) => boolean,
      key: "brotliBytes" | "bytes" | "gzipBytes",
    ) => files.filter(filter).reduce((total, file) => total + file[key], 0);
    const initialJs = (file: BundleFile) => file.kind === "js" && file.initial;

    return Promise.resolve({
      "": sum(initialJs, "bytes"),
      brotli: sum(initialJs, "brotliBytes"),
      css: sum((file) => file.kind === "css", "bytes"),
      gzip: sum(initialJs, "gzipBytes"),
      "lazy-js": sum((file) => file.kind === "js" && !file.initial, "bytes"),
      "package-ui-js": bundle.packageUiBytes,
    });
  },
  runs: { measured: 1, warmup: 0 },
  title: "Initial JavaScript the browser downloads (minified; gzip and brotli)",
};

const scriptStart: Scenario = {
  dataset: (datasets) => datasets.wide.dataset,
  id: "load.script",
  metrics: [{ kind: "timing", name: "", unit: "ms" }],
  async run(context: ScenarioContext) {
    return await withPage(context, async (page) => {
      await context.browser.startTracing(page, {
        categories: SCRIPT_START_TRACE_CATEGORIES,
      });
      let trace: Buffer;

      try {
        await context.driver.gotoTable(page, context.datasets.wide);
        await context.driver.waitForRows(page);
      } finally {
        trace = await context.browser.stopTracing();
      }

      const scriptMs = scriptStartMsFromTrace(
        JSON.parse(trace.toString("utf8")),
      );

      expectState(scriptMs > 0, "the trace has script evaluation events");

      return { "": scriptMs };
    });
  },
  title:
    "Script start: main-thread compile and evaluate time while the page loads",
};

function typeInCellEditor(rowsPerPage: number): Scenario {
  return {
    dataset: (datasets) => datasets.wide.dataset,
    id: `type.cell-editor.r${rowsPerPage}`,
    metrics: [
      { kind: "timing", name: "", unit: "ms" },
      { kind: "timing", name: "open", unit: "ms" },
      ...WINDOW_METRICS,
    ],
    async run(context) {
      const { driver } = context;

      return await withPage(context, async (page, probe) => {
        await openTable(
          context,
          page,
          probe,
          context.datasets.wide,
          rowsPerPage,
        );
        // The first row's text column.
        const cell = driver.cell(page, 0, 1);
        const value = await cell.textContent();
        await pointAndClick(page, cell);
        // Past the grid's typing-to-edit grace period after a focusing click.
        await page.waitForTimeout(400);
        await probe.settle();

        const editor = driver.cellEditor(page);
        expectState(
          (await editor.count()) === 0,
          "no editor is open before typing",
        );

        // The first key opens the editor with that key in it and is timed
        // apart from the rest; the window's long-task metrics cover both.
        const { keys, result } = await typeText(page, probe);
        const [open, ...typed] = keys;
        const draft = await editor.inputValue();

        // Leave without saving: Escape drops the draft.
        await page.keyboard.press("Escape");
        await editor.waitFor({ state: "detached" });

        expectState(draft === TYPED_TEXT, `the editor holds "${TYPED_TEXT}"`);
        expectState(
          (await driver.stagedCells(page).count()) === 0,
          "Escape left no edit staged",
        );
        expectState(
          (await cell.textContent()) === value,
          "the cell still shows its stored value",
        );

        return { "": typed, open: open!, ...windowValues(result) };
      });
    },
    title: `Type to edit a text cell: ${TYPED_TEXT.length} keys, the first opens the editor (\`open\`), then Escape; ${rowsPerPage} rows per page`,
  };
}

function typeInSearch(rowsPerPage: number): Scenario {
  return {
    dataset: (datasets) => datasets.wide.dataset,
    id: `type.search.r${rowsPerPage}`,
    metrics: [{ kind: "timing", name: "", unit: "ms" }, ...WINDOW_METRICS],
    async run(context) {
      const { driver } = context;

      return await withPage(context, async (page, probe) => {
        await openTable(
          context,
          page,
          probe,
          context.datasets.wide,
          rowsPerPage,
        );
        await pointAndClick(page, driver.searchControl(page));
        const input = driver.searchInput(page);
        await input.waitFor();
        // Past the search box's 200 ms opening transition, which changes
        // layout every frame without making the page busy.
        await page.waitForTimeout(300);
        await probe.settle();
        expectState(
          await input.evaluate((element) => element === document.activeElement),
          "the search box has focus",
        );

        const { keys, result } = await typeText(page, probe);
        const typed = await input.inputValue();

        // Escape drops a query the 350 ms debounce hasn't started; wait for
        // one it has, so the next run starts with the database idle.
        await page.keyboard.press("Escape");
        await input.waitFor({ state: "hidden" });
        await probe.settle();

        expectState(
          typed === TYPED_TEXT,
          `the search box holds "${TYPED_TEXT}"`,
        );

        return { "": keys, ...windowValues(result) };
      });
    },
    title: `Type ${TYPED_TEXT.length} keys into the table's search box, ${rowsPerPage} rows per page`,
  };
}

const typeInSqlEditor: Scenario = {
  dataset: (datasets) => datasets.big.dataset,
  id: `type.sql-editor.rows${SQL_RESULT_ROWS / 1000}k`,
  metrics: [{ kind: "timing", name: "", unit: "ms" }, ...WINDOW_METRICS],
  async run(context) {
    const { driver } = context;
    const { big } = context.datasets;
    const query = `select * from ${big.schema}.${big.table} order by id limit ${SQL_RESULT_ROWS}`;

    return await withPage(context, async (page, probe) => {
      await driver.gotoSql(page, big.database);
      const editor = driver.sqlEditor(page);
      await editor.waitFor({ timeout: 60_000 });
      await pointAndClick(page, editor);
      // Setup, not measured: the query goes in as one insertion.
      await page.keyboard.insertText(query);
      await pointAndClick(page, driver.runSqlControl(page));
      await driver.cell(page, 0, 0).waitFor({ timeout: SLOW_SETTLE.timeoutMs });
      await probe.settle(SLOW_SETTLE);
      expectState(
        (await driver.sqlResultRowCount(page)) === SQL_RESULT_ROWS,
        `the result has ${SQL_RESULT_ROWS} rows`,
      );

      // Type on a new line below the query, with the result showing.
      await pointAndClick(page, editor);
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.press("Enter");
      await probe.settle();

      const { keys, result } = await typeText(page, probe);

      expectState(
        (await editor.innerText()) === `${query}\n${TYPED_TEXT}`,
        `the editor holds the query, then "${TYPED_TEXT}" on its own line`,
      );
      expectState(
        (await driver.sqlResultRowCount(page)) === SQL_RESULT_ROWS,
        "the result is still showing",
      );

      return { "": keys, ...windowValues(result) };
    });
  },
  title: `Type ${TYPED_TEXT.length} keys into the SQL editor with a ${SQL_RESULT_ROWS.toLocaleString("en-US")}-row result showing`,
};

export function createScenarios(): Scenario[] {
  return [
    bundleSizes,
    scriptStart,
    coldOpen,
    ...[25, 500].map(pageTurn),
    ...ROWS_PER_PAGE.map(arrowKeys),
    ...ROWS_PER_PAGE.map(rowClicks),
    scroll("X"),
    scroll("Y"),
    continuousScroll("X"),
    continuousScroll("Y"),
    heldArrowKeys(500),
    openLargeValues,
    ...SIDEBAR_OPEN_TABLES.flatMap((spec) => [
      sidebarOpen(spec, "cold"),
      sidebarOpen(spec, "warm"),
    ]),
    sidebarManyTables,
    schemaManyTables,
    typeInCellEditor(500),
    typeInSearch(500),
    typeInSqlEditor,
  ];
}
