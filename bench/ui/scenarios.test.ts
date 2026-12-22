import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { metricId } from "./report";
import { createScenarios } from "./scenarios";

/**
 * Metric ids, units and kinds are a public contract: the dashboard and the
 * Supabase comparison read them. Renaming one is a breaking change that bumps
 * the results `schemaVersion`; adding one only extends this list.
 */
const METRICS = `
ui.bundle bytes deterministic
ui.bundle.gzip bytes deterministic
ui.bundle.brotli bytes deterministic
ui.bundle.css bytes deterministic
ui.bundle.lazy-js bytes deterministic
ui.bundle.package-ui-js bytes deterministic
ui.load.script ms timing
ui.open.cold ms timing
ui.open.cold.max-long-task ms timing
ui.open.cold.tbt ms timing
ui.open.cold.main-thread ms timing
ui.open.cold.dom-nodes count deterministic
ui.open.cold.data-requests count deterministic
ui.open.cold.data-bytes bytes deterministic
ui.open.cold.asset-bytes bytes deterministic
ui.page.next.r25 ms timing
ui.page.next.r25.back ms timing
ui.page.next.r25.max-long-task ms timing
ui.page.next.r25.tbt ms timing
ui.page.next.r25.main-thread ms timing
ui.page.next.r25.dom-nodes count deterministic
ui.page.next.r25.data-requests count deterministic
ui.page.next.r25.data-bytes bytes deterministic
ui.page.next.r500 ms timing
ui.page.next.r500.back ms timing
ui.page.next.r500.max-long-task ms timing
ui.page.next.r500.tbt ms timing
ui.page.next.r500.main-thread ms timing
ui.page.next.r500.dom-nodes count deterministic
ui.page.next.r500.data-requests count deterministic
ui.page.next.r500.data-bytes bytes deterministic
ui.grid.arrow-keys.r25 ms timing
ui.grid.arrow-keys.r25.max-long-task ms timing
ui.grid.arrow-keys.r25.tbt ms timing
ui.grid.arrow-keys.r25.main-thread ms timing
ui.grid.arrow-keys.r25.dom-nodes count deterministic
ui.grid.arrow-keys.r25.data-requests count deterministic
ui.grid.arrow-keys.r25.data-bytes bytes deterministic
ui.grid.arrow-keys.r100 ms timing
ui.grid.arrow-keys.r100.max-long-task ms timing
ui.grid.arrow-keys.r100.tbt ms timing
ui.grid.arrow-keys.r100.main-thread ms timing
ui.grid.arrow-keys.r100.dom-nodes count deterministic
ui.grid.arrow-keys.r100.data-requests count deterministic
ui.grid.arrow-keys.r100.data-bytes bytes deterministic
ui.grid.arrow-keys.r500 ms timing
ui.grid.arrow-keys.r500.max-long-task ms timing
ui.grid.arrow-keys.r500.tbt ms timing
ui.grid.arrow-keys.r500.main-thread ms timing
ui.grid.arrow-keys.r500.dom-nodes count deterministic
ui.grid.arrow-keys.r500.data-requests count deterministic
ui.grid.arrow-keys.r500.data-bytes bytes deterministic
ui.grid.row-click.r25 ms timing
ui.grid.row-click.r25.max-long-task ms timing
ui.grid.row-click.r25.tbt ms timing
ui.grid.row-click.r25.main-thread ms timing
ui.grid.row-click.r25.dom-nodes count deterministic
ui.grid.row-click.r25.data-requests count deterministic
ui.grid.row-click.r25.data-bytes bytes deterministic
ui.grid.row-click.r100 ms timing
ui.grid.row-click.r100.max-long-task ms timing
ui.grid.row-click.r100.tbt ms timing
ui.grid.row-click.r100.main-thread ms timing
ui.grid.row-click.r100.dom-nodes count deterministic
ui.grid.row-click.r100.data-requests count deterministic
ui.grid.row-click.r100.data-bytes bytes deterministic
ui.grid.row-click.r500 ms timing
ui.grid.row-click.r500.max-long-task ms timing
ui.grid.row-click.r500.tbt ms timing
ui.grid.row-click.r500.main-thread ms timing
ui.grid.row-click.r500.dom-nodes count deterministic
ui.grid.row-click.r500.data-requests count deterministic
ui.grid.row-click.r500.data-bytes bytes deterministic
ui.grid.scroll-x.r500 ms timing
ui.grid.scroll-x.r500.step-latency ms timing
ui.grid.scroll-x.r500.max-long-task ms timing
ui.grid.scroll-x.r500.tbt ms timing
ui.grid.scroll-x.r500.dom-nodes count deterministic
ui.grid.scroll-y.r500 ms timing
ui.grid.scroll-y.r500.step-latency ms timing
ui.grid.scroll-y.r500.max-long-task ms timing
ui.grid.scroll-y.r500.tbt ms timing
ui.grid.scroll-y.r500.dom-nodes count deterministic
ui.grid.scroll-x-continuous.r500 ms timing
ui.grid.scroll-x-continuous.r500.longest-frame ms timing
ui.grid.scroll-x-continuous.r500.slow-frames percent timing
ui.grid.scroll-x-continuous.r500.max-long-task ms timing
ui.grid.scroll-x-continuous.r500.tbt ms timing
ui.grid.scroll-x-continuous.r500.dom-nodes count deterministic
ui.grid.scroll-y-continuous.r500 ms timing
ui.grid.scroll-y-continuous.r500.longest-frame ms timing
ui.grid.scroll-y-continuous.r500.slow-frames percent timing
ui.grid.scroll-y-continuous.r500.max-long-task ms timing
ui.grid.scroll-y-continuous.r500.tbt ms timing
ui.grid.scroll-y-continuous.r500.dom-nodes count deterministic
ui.grid.arrow-keys-held.r500 ms timing
ui.grid.arrow-keys-held.r500.longest-frame ms timing
ui.grid.arrow-keys-held.r500.slow-frames percent timing
ui.grid.arrow-keys-held.r500.max-long-task ms timing
ui.grid.arrow-keys-held.r500.tbt ms timing
ui.grid.arrow-keys-held.r500.dom-nodes count deterministic
ui.open.large-values ms timing
ui.open.large-values.max-long-task ms timing
ui.open.large-values.tbt ms timing
ui.open.large-values.main-thread ms timing
ui.open.large-values.dom-nodes count deterministic
ui.open.large-values.data-requests count deterministic
ui.open.large-values.data-bytes bytes deterministic
ui.open.sidebar.wide71.cold ms timing
ui.open.sidebar.wide71.cold.max-long-task ms timing
ui.open.sidebar.wide71.cold.tbt ms timing
ui.open.sidebar.wide71.cold.main-thread ms timing
ui.open.sidebar.wide71.cold.dom-nodes count deterministic
ui.open.sidebar.wide71.cold.data-requests count deterministic
ui.open.sidebar.wide71.cold.data-bytes bytes deterministic
ui.open.sidebar.wide71.warm ms timing
ui.open.sidebar.wide71.warm.max-long-task ms timing
ui.open.sidebar.wide71.warm.tbt ms timing
ui.open.sidebar.wide71.warm.main-thread ms timing
ui.open.sidebar.wide71.warm.dom-nodes count deterministic
ui.open.sidebar.wide71.warm.data-requests count deterministic
ui.open.sidebar.wide71.warm.data-bytes bytes deterministic
ui.open.sidebar.rows5m.cold ms timing
ui.open.sidebar.rows5m.cold.max-long-task ms timing
ui.open.sidebar.rows5m.cold.tbt ms timing
ui.open.sidebar.rows5m.cold.main-thread ms timing
ui.open.sidebar.rows5m.cold.dom-nodes count deterministic
ui.open.sidebar.rows5m.cold.data-requests count deterministic
ui.open.sidebar.rows5m.cold.data-bytes bytes deterministic
ui.open.sidebar.rows5m.warm ms timing
ui.open.sidebar.rows5m.warm.max-long-task ms timing
ui.open.sidebar.rows5m.warm.tbt ms timing
ui.open.sidebar.rows5m.warm.main-thread ms timing
ui.open.sidebar.rows5m.warm.dom-nodes count deterministic
ui.open.sidebar.rows5m.warm.data-requests count deterministic
ui.open.sidebar.rows5m.warm.data-bytes bytes deterministic
ui.sidebar.many-tables ms timing
ui.sidebar.many-tables.max-long-task ms timing
ui.sidebar.many-tables.tbt ms timing
ui.sidebar.many-tables.main-thread ms timing
ui.sidebar.many-tables.dom-nodes count deterministic
ui.sidebar.many-tables.data-requests count deterministic
ui.sidebar.many-tables.data-bytes bytes deterministic
ui.sidebar.many-tables.table-links count deterministic
ui.schema.many-tables ms timing
ui.schema.many-tables.max-long-task ms timing
ui.schema.many-tables.tbt ms timing
ui.schema.many-tables.main-thread ms timing
ui.schema.many-tables.dom-nodes count deterministic
ui.schema.many-tables.data-requests count deterministic
ui.schema.many-tables.data-bytes bytes deterministic
ui.schema.many-tables.nodes count deterministic
ui.type.cell-editor.r500 ms timing
ui.type.cell-editor.r500.open ms timing
ui.type.cell-editor.r500.max-long-task ms timing
ui.type.cell-editor.r500.tbt ms timing
ui.type.cell-editor.r500.main-thread ms timing
ui.type.cell-editor.r500.dom-nodes count deterministic
ui.type.cell-editor.r500.data-requests count deterministic
ui.type.cell-editor.r500.data-bytes bytes deterministic
ui.type.search.r500 ms timing
ui.type.search.r500.max-long-task ms timing
ui.type.search.r500.tbt ms timing
ui.type.search.r500.main-thread ms timing
ui.type.search.r500.dom-nodes count deterministic
ui.type.search.r500.data-requests count deterministic
ui.type.search.r500.data-bytes bytes deterministic
ui.type.sql-editor.rows1k ms timing
ui.type.sql-editor.rows1k.max-long-task ms timing
ui.type.sql-editor.rows1k.tbt ms timing
ui.type.sql-editor.rows1k.main-thread ms timing
ui.type.sql-editor.rows1k.dom-nodes count deterministic
ui.type.sql-editor.rows1k.data-requests count deterministic
ui.type.sql-editor.rows1k.data-bytes bytes deterministic
`
  .trim()
  .split("\n");

const metrics = createScenarios().flatMap((scenario) =>
  scenario.metrics.map((spec) => ({
    id: metricId(scenario, spec.name),
    kind: spec.kind,
    unit: spec.unit,
  })),
);

describe("UI scenarios", () => {
  it("keep their metric ids, units and kinds", () => {
    expect(
      metrics.map((metric) => `${metric.id} ${metric.unit} ${metric.kind}`),
    ).toEqual(METRICS);
  });

  it("use ids the results format accepts, each once", () => {
    const pattern = /^(data|ui)(\.[a-z0-9]+(-[a-z0-9]+)*)+$/;
    const ids = metrics.map((metric) => metric.id);

    expect(ids.filter((id) => !pattern.test(id))).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("attach each other metric to its scenario's main metric", () => {
    const mainIds = new Set(
      createScenarios().map((scenario) => metricId(scenario, "")),
    );

    expect(
      metrics
        .filter((metric) => !mainIds.has(metric.id))
        .filter((metric) => !mainIds.has(metric.id.replace(/\.[^.]+$/, ""))),
    ).toEqual([]);
  });

  it("do not depend on the local target, so other targets can run them", () => {
    const files = ["scenarios.ts", "scenario.ts", "probe.ts", "report.ts"];
    const importsLocalTarget = (file: string) =>
      /targets\/local/.test(
        readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8"),
      );

    expect(files.filter(importsLocalTarget)).toEqual([]);
  });
});
