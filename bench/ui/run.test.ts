import { describe, expect, it } from "vitest";

import { getConnectionSecrets, REDACTED } from "../core/redact";
import { createSampleResults } from "../core/sample-results";
import { validateResults } from "../core/validate";
import { failedMetric } from "./report";
import {
  createBenchLog,
  failureMessage,
  parseUiBenchArgs,
  selectScenarios,
} from "./run";
import { createScenarios } from "./scenarios";

describe("parseUiBenchArgs", () => {
  it("defaults to 1 warmup and 5 measured runs at full scale", () => {
    expect(parseUiBenchArgs([])).toEqual({
      headed: false,
      list: false,
      measuredRuns: 5,
      only: [],
      out: "bench-results",
      scale: 1,
      skipBuild: false,
      warmupRuns: 1,
    });
  });

  it("reads every flag", () => {
    expect(
      parseUiBenchArgs([
        "--runs",
        "3",
        "--warmup",
        "0",
        "--only",
        "grid",
        "--only",
        "bundle",
        "--scale",
        "0.01",
        "--skip-build",
        "--headed",
        "--out",
        "tmp/results",
        "--list",
      ]),
    ).toEqual({
      headed: true,
      list: true,
      measuredRuns: 3,
      only: ["grid", "bundle"],
      out: "tmp/results",
      scale: 0.01,
      skipBuild: true,
      warmupRuns: 0,
    });
  });

  it.each([
    [["--runs", "0"], "--runs must be a whole number of at least 1"],
    [["--runs", "2.5"], "--runs must be a whole number of at least 1"],
    [["--warmup=-1"], "--warmup must be a whole number of at least 0"],
    [["--scale", "0"], "--scale must be a number above 0 and at most 1"],
    [["--scale", "2"], "--scale must be a number above 0 and at most 1"],
    [["--scale", "lots"], "--scale must be a number above 0 and at most 1"],
    [["--database-url", "postgres://x"], "Unknown option '--database-url'"],
  ])("refuses %j", (argv, message) => {
    expect(() => parseUiBenchArgs(argv)).toThrow(message);
  });
});

describe("selectScenarios", () => {
  const scenarios = createScenarios();

  it("runs every scenario by default", () => {
    expect(selectScenarios(scenarios, [])).toHaveLength(scenarios.length);
  });

  it("keeps scenarios whose id contains any --only text", () => {
    expect(
      selectScenarios(scenarios, ["row-click", "bundle"]).map(
        (scenario) => scenario.id,
      ),
    ).toEqual([
      "bundle",
      "grid.row-click.r25",
      "grid.row-click.r100",
      "grid.row-click.r500",
    ]);
  });

  it("refuses an --only that matches nothing", () => {
    expect(() => selectScenarios(scenarios, ["nope"])).toThrow(
      'No scenario id contains "nope"',
    );
  });
});

describe("credentials", () => {
  const url = "postgres://bench:s3cr%2Ft@db.example.com:5432/studio_bench";
  const secrets = getConnectionSecrets(url);

  it("never reach the log", () => {
    const lines: string[] = [];
    const log = createBenchLog(secrets, (line) => lines.push(line));

    log(`connecting to ${url}`);
    log("password s3cr/t rejected");

    expect(lines.join("\n")).not.toMatch(/s3cr/);
    expect(lines[0]).toBe(
      `[bench:ui] connecting to postgres://${REDACTED}@db.example.com:5432/studio_bench`,
    );
  });

  it("redacts credentials added after the log was created", () => {
    const known: string[] = [];
    const lines: string[] = [];
    const log = createBenchLog(known, (line) => lines.push(line));

    known.push(...secrets);
    log(url);

    expect(lines[0]).not.toMatch(/s3cr/);
  });

  it("never reach a failed scenario's error in the results", () => {
    const message = failureMessage(
      new Error(`could not connect to ${url}`),
      secrets,
    );
    const scenario = createScenarios().find((item) => item.id === "open.cold");
    const results = createSampleResults({
      metrics: [failedMetric(scenario!, undefined, message)],
      suite: "ui",
    });

    expect(JSON.stringify(results)).not.toMatch(/s3cr/);
    expect(validateResults(results).valid).toBe(true);
  });

  it("redacts errors that are not Error objects", () => {
    expect(failureMessage(`bad password s3cr/t`, secrets)).toBe(
      `bad password ${REDACTED}`,
    );
  });

  it("can only come from the environment, not from a flag", () => {
    const flags = Object.keys(parseUiBenchArgs([]));

    expect(flags.filter((flag) => /url|password|token/i.test(flag))).toEqual(
      [],
    );
  });
});
