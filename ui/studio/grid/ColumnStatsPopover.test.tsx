import type { Header } from "@tanstack/react-table";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdapterColumnStatsResult, Column, ColumnStats } from "@/data";

import {
  type ColumnStatsLoader,
  formatShare,
  formatTimeAgo,
} from "./ColumnStatsPopover";
import { DataGridHeader } from "./DataGridHeader";

vi.mock("./DataGridHeaderCell", () => ({
  DataGridHeaderCell: () => <span>header-cell</span>,
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const column = {
  datatype: { name: "text" },
  name: "country",
  schema: "public",
  table: "visits",
} as Column;

const header = {
  column: {
    getCanPin: () => true,
    getCanResize: () => false,
    getCanSort: () => true,
    getIsPinned: () => false,
    getIsSorted: () => false,
    id: "country",
  },
  id: "country",
  isPlaceholder: false,
} as unknown as Header<Record<string, unknown>, unknown>;

const stats: ColumnStats = {
  distinctCount: 1234,
  isEveryValueUnique: false,
  mostCommonValues: [
    { fraction: 0.5, value: "DE" },
    { fraction: 0.2, value: "US" },
  ],
  nullFraction: 0.1,
  otherValuesCount: 1232,
  otherValuesFraction: 0.2,
};

function result(
  overrides: Partial<AdapterColumnStatsResult>,
): AdapterColumnStatsResult {
  return {
    analyzedAt: Date.now() - 2 * 60 * 60 * 1000,
    isView: false,
    query: { parameters: [], sql: "" },
    stats,
    ...overrides,
  };
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function render(loadColumnStats?: ColumnStatsLoader) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  act(() => {
    root!.render(
      <DataGridHeader
        column={column}
        header={header}
        loadColumnStats={loadColumnStats}
      />,
    );
  });
}

function statsButton() {
  return document.querySelector<HTMLButtonElement>(
    'button[aria-label="Column stats"]',
  );
}

async function openStats() {
  await act(async () => {
    statsButton()!.click();
    await Promise.resolve();
  });
}

function popoverText() {
  return (
    document.querySelector('[data-testid="column-stats-popover"]')
      ?.textContent ?? ""
  );
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  document.body.innerHTML = "";
});

describe("column stats button", () => {
  it("does not appear without a stats loader (MySQL, SQLite, SQL view)", () => {
    render();

    expect(statsButton()).toBe(null);
  });

  it("appears in the header controls next to pin and sort", () => {
    render(vi.fn());

    const controls = document.querySelector(
      '[data-testid="column-header-controls"]',
    );
    expect(controls?.contains(statsButton())).toBe(true);
  });

  it("reads the statistics once per open, not on render", async () => {
    const load = vi.fn<ColumnStatsLoader>(() =>
      Promise.resolve([null, result({})]),
    );
    render(load);

    expect(load).not.toHaveBeenCalled();
    await openStats();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]![0]).toEqual({ column });
  });
});

describe("column stats popover", () => {
  it("shows the label, distinct count, common values, other values and NULL", async () => {
    render(() => Promise.resolve([null, result({})]));
    await openStats();

    const text = popoverText();
    expect(text).toContain("country · text");
    expect(text).toContain("estimate");
    expect(
      document.querySelector('[data-testid="column-stats-distinct"]')
        ?.textContent,
    ).toBe("1,234");

    const rows = [
      ...document.querySelectorAll('[data-testid="column-stats-row"]'),
    ].map((row) => row.textContent);
    expect(rows).toEqual([
      "DE50%",
      "US20%",
      "1,232 other values20%",
      "NULL10%",
    ]);
    expect(text).not.toContain("Empty");
    expect(text).toContain(
      "From Postgres statistics, updated 2h ago. Covers the whole table, not the current filter.",
    );
  });

  it("colours value bars with chart-1 and other values and NULL neutral", async () => {
    render(() => Promise.resolve([null, result({})]));
    await openStats();

    const bars = [
      ...document.querySelectorAll('[data-testid="column-stats-row"]'),
    ].map((row) => row.querySelector("div.h-full")?.className ?? "");
    expect(bars[0]).toContain("bg-chart-1");
    expect(bars[1]).toContain("bg-chart-1");
    expect(bars[2]).toContain("bg-muted-foreground");
    expect(bars[3]).toContain("bg-muted-foreground");
  });

  it("says when every value is unique", async () => {
    render(() =>
      Promise.resolve([
        null,
        result({
          stats: {
            ...stats,
            distinctCount: 300,
            isEveryValueUnique: true,
            mostCommonValues: [],
            nullFraction: 0,
            otherValuesCount: 300,
            otherValuesFraction: 1,
          },
        }),
      ]),
    );
    await openStats();

    expect(popoverText()).toContain("every value is unique");
    // With no common values listed, the remaining row is not "other" values.
    const rows = [
      ...document.querySelectorAll('[data-testid="column-stats-row"]'),
    ].map((row) => row.textContent);
    expect(rows).toEqual(["300 values100%", "NULL0%"]);
  });

  it("shows the empty state when there are no statistics", async () => {
    render(() => Promise.resolve([null, result({ stats: null })]));
    await openStats();

    const text = popoverText();
    expect(text).toContain("No statistics yet");
    expect(text).toContain(
      "They appear after Postgres next analyses this table.",
    );
    expect(text).not.toContain("NULL");
    expect(document.querySelector("button:not([aria-label])")).toBe(null);
  });

  it("says a view has no statistics, rather than promising some", async () => {
    render(() =>
      Promise.resolve([null, result({ isView: true, stats: null })]),
    );
    await openStats();

    const text = popoverText();
    expect(text).toContain("No statistics for views");
    expect(text).toContain("Postgres keeps statistics for tables, not views.");
    expect(text).not.toContain("next analyses");
  });

  it("shows a failure in plain words", async () => {
    render(() =>
      Promise.resolve([
        Object.assign(new Error("permission denied for table visits"), {
          adapterSource: "postgresql",
          query: undefined,
        }),
      ]),
    );
    await openStats();

    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Couldn't read the statistics");
    expect(alert?.textContent).toContain("permission denied for table visits");
    expect(alert?.textContent).toContain("Close and reopen to try again.");
  });
});

describe("formatting", () => {
  it("formats shares as whole percentages", () => {
    expect(formatShare(0.5)).toBe("50%");
    expect(formatShare(0.004)).toBe("<1%");
    expect(formatShare(0)).toBe("0%");
  });

  it("formats when the statistics were updated", () => {
    const now = 10 * 24 * 60 * 60 * 1000;
    expect(formatTimeAgo(now - 20_000, now)).toBe("just now");
    expect(formatTimeAgo(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatTimeAgo(now - 2 * 60 * 60_000, now)).toBe("2h ago");
    expect(formatTimeAgo(now - 3 * 24 * 60 * 60_000, now)).toBe("3d ago");
  });
});
