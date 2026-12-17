/**
 * The UI benchmark scenarios. Metric ids are `ui.<scenario id>` for a
 * scenario's main metric and `ui.<scenario id>.<name>` for the others. They
 * are a public contract (see Architecture/benchmark.md): renaming one is a
 * breaking change.
 */
import type { BundleFile } from "../targets/types";
import type { WindowResult } from "./probe";
import {
  type MetricSpec,
  openTable,
  pointAndClick,
  pointAt,
  type RunValues,
  type Scenario,
  type ScenarioContext,
  withPage,
} from "./scenario";
import { SCRIPT_START_TRACE_CATEGORIES, scriptStartMsFromTrace } from "./trace";

const ROWS_PER_PAGE = [25, 100, 500] as const;
const KEY_PRESSES_PER_DIRECTION = 8;
const ROW_CLICKS = 6;
const SCROLL_STEPS = 20;
const SCROLL_STEP_PX = 300;
/** Large data sets can keep the page busy far longer than the default. */
const SLOW_SETTLE = { timeoutMs: 180_000 };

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
        await pointAndClick(page, driver.cell(page, 0, 1));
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

        expectState(
          (await driver.focusedRowIndex(page)) === KEY_PRESSES_PER_DIRECTION,
          `focus moved down ${KEY_PRESSES_PER_DIRECTION} rows`,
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

const openLargeValues: Scenario = {
  dataset: (datasets) => datasets.largeValues.dataset,
  id: "open.large-values",
  metrics: [{ kind: "timing", name: "", unit: "ms" }, ...WINDOW_METRICS],
  async run(context) {
    const { driver } = context;
    const { largeValues, wide } = context.datasets;

    return await withPage(context, async (page, probe) => {
      await openTable(context, page, probe, wide, 25);

      await probe.begin();
      await pointAndClick(page, driver.sidebarTable(page, largeValues));
      const shownAt = await probe.waitForSelector(
        driver.firstRowOf(largeValues),
        SLOW_SETTLE.timeoutMs,
      );
      await probe.settle(SLOW_SETTLE);
      const result = await probe.end();
      const [click] = clicks(result);

      expectState(click !== undefined, "the sidebar link was clicked");

      return { "": shownAt - click!.start, ...windowValues(result) };
    });
  },
  title: "Open a page of large text and JSON values from the sidebar",
};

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
    openLargeValues,
    sidebarManyTables,
    schemaManyTables,
  ];
}
