import { describe, expect, it } from "vitest";

import { createSampleResults } from "./sample-results";
import { formatSummary, formatValue } from "./summary";

describe("formatSummary", () => {
  it("prints one row per timing metric with its deterministic metrics as columns", () => {
    expect(formatSummary(createSampleResults())).toBe(
      [
        "Studio data benchmark: PostgreSQL 17.12 (embedded)",
        "Studio 0.38.0 at 0dc3dd55768d652220d5732bae2d2c8409c11531",
        "Apple M1, 8 CPUs, 17.2 GB memory, Darwin 27.2.0 arm64",
        "Datasets: rows5m (5,000,000 rows, scale 1)",
        "3 measured runs after 2 warmup runs. Median and p95 (nearest rank) of the measured runs.",
        "",
        "Metric                   Median      p95      Min      Max   Bytes",
        "----------------------  -------  -------  -------  -------  ------",
        "data.page.first.rows5m  3003 ms  3010 ms  2990 ms  3010 ms  8.4 kB",
      ].join("\n"),
    );
  });

  it("shows a failed scenario's error instead of its timings", () => {
    const sample = createSampleResults();
    const summary = formatSummary({
      ...sample,
      metrics: [{ ...sample.metrics[0]!, error: "search timed out" }],
    });

    expect(summary).toContain(
      "data.page.first.rows5m  error: search timed out",
    );
  });

  it("shows an attached metric's error instead of its value", () => {
    const sample = createSampleResults();
    const summary = formatSummary({
      ...sample,
      metrics: [
        sample.metrics[0]!,
        { ...sample.metrics[1]!, error: "collection failed" },
      ],
    });

    expect(summary).toContain("error: collection failed");
    expect(summary).not.toContain("8.4 kB");
  });

  it("attaches a metric only to a timing row, whatever the order", () => {
    const deterministic = createSampleResults().metrics[1]!;
    const orphan = { ...deterministic, id: "data.orphan" };
    const orphanBytes = { ...deterministic, id: "data.orphan.bytes" };
    const rowIds = (metrics: (typeof deterministic)[]) =>
      formatSummary(createSampleResults({ metrics }))
        .split("\n")
        .slice(8)
        .map((line) => line.split(" ")[0]);

    expect(rowIds([orphan, orphanBytes])).toEqual([
      "data.orphan",
      "data.orphan.bytes",
    ]);
    expect(rowIds([orphanBytes, orphan])).toEqual([
      "data.orphan.bytes",
      "data.orphan",
    ]);
  });

  it("lists each dataset with its table count, singular for one table", () => {
    const summary = formatSummary(
      createSampleResults({
        datasets: [
          { name: "rows5m", rows: 5_000_000, tables: 1 },
          { name: "tables1500", tables: 1_500, source: "1,500 tables" },
        ],
        metrics: [],
      }),
    );

    expect(summary).toContain(
      "Datasets: rows5m (5,000,000 rows, 1 table); tables1500 (1,500 tables, 1,500 tables)",
    );
  });
});

describe("formatValue", () => {
  it("formats ms, bytes and counts in metric units", () => {
    expect(formatValue(0.4567, "ms")).toBe("0.5 ms");
    expect(formatValue(1234.5, "ms")).toBe("1235 ms");
    expect(formatValue(999, "bytes")).toBe("999 B");
    expect(formatValue(3_812_345, "bytes")).toBe("3.8 MB");
    expect(formatValue(17_179_869_184, "bytes")).toBe("17.2 GB");
    expect(formatValue(1_500, "count")).toBe("1,500");
  });

  it("formats a percent with one decimal", () => {
    expect(formatValue(42.857, "percent")).toBe("42.9 %");
    expect(formatValue(0, "percent")).toBe("0.0 %");
    expect(formatValue(100, "percent")).toBe("100.0 %");
  });
});
