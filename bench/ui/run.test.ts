import { chmod, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Browser } from "playwright";
import { afterEach, describe, expect, it } from "vitest";

import type { BenchResults } from "../core/format";
import type { BenchDatabase as OpenedDatabase } from "../core/postgres";
import { getConnectionSecrets, REDACTED } from "../core/redact";
import { createSampleResults } from "../core/sample-results";
import { validateResults } from "../core/validate";
import type { AppDriver, BenchTarget } from "../targets/types";
import { failedMetric } from "./report";
import {
  createBenchLog,
  failureMessage,
  parseUiBenchArgs,
  prepareResultsDirectory,
  runUiBench,
  selectScenarios,
} from "./run";
import type { RunValues, Scenario } from "./scenario";
import { createScenarios } from "./scenarios";

const folders: string[] = [];

async function tempFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "bench-ui-run-"));
  folders.push(folder);
  return folder;
}

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await chmod(folder, 0o700);
    await rm(folder, { force: true, recursive: true });
  }
});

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
    [["--runs", "1e3"], "--runs must be a whole number of at least 1"],
    [["--runs", "0x10"], "--runs must be a whole number of at least 1"],
    [["--warmup="], "--warmup must be a whole number of at least 0"],
    [["--scale", "0"], "--scale must be a number from 0.01 to 1"],
    [["--scale", "0.001"], "--scale must be a number from 0.01 to 1"],
    [["--scale", "2"], "--scale must be a number from 0.01 to 1"],
    [["--scale", "lots"], "--scale must be a number from 0.01 to 1"],
    [["--scale="], "--scale must be a number from 0.01 to 1"],
    [["--scale", "0x1"], "--scale must be a number from 0.01 to 1"],
    [["--scale", "1e-2"], "--scale must be a number from 0.01 to 1"],
    [["--out="], "--out must name a folder"],
    [["--only="], "--only must not be empty"],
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
      metrics: [failedMetric(scenario!, undefined, message, 1_200)],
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

describe("prepareResultsDirectory", () => {
  it("creates the results folder before the run starts", async () => {
    const folder = join(await tempFolder(), "results");

    await prepareResultsDirectory(folder);

    expect(await readdir(folder)).toEqual([]);
  });

  it("refuses a results folder it can't create, before the run starts", async () => {
    const parent = await tempFolder();
    await chmod(parent, 0o500);

    await expect(
      prepareResultsDirectory(join(parent, "results")),
    ).rejects.toThrow(/can't write results/);
  });

  it("refuses an existing results folder it can write to but not create files in, before the run starts", async () => {
    // Write permission without search (x) permission: access(W_OK) passes,
    // but creating the results file fails.
    const folder = await tempFolder();
    await chmod(folder, 0o200);

    await expect(prepareResultsDirectory(folder)).rejects.toThrow(
      /can't write results/,
    );
  });

  it("refuses an existing results folder it can't write to, before the run starts", async () => {
    const folder = await tempFolder();
    await chmod(folder, 0o500);

    await expect(prepareResultsDirectory(folder)).rejects.toThrow(
      /can't write results/,
    );
  });
});

describe("runUiBench", () => {
  it("keeps the database's credentials out of a whole run's log and results", async () => {
    const password = "pw-7f3a9c41";
    const url = `postgres://bench:${password}@127.0.0.1:5432/studio_bench`;
    const out = await tempFolder();
    const lines: string[] = [];
    const database: OpenedDatabase = {
      close: () => Promise.resolve(),
      connectionString: url,
      createdByHarness: false,
      label: "PostgreSQL 17 (stand-in)",
      postgresVersion: "17.0",
      secrets: [password],
    };
    const target: BenchTarget = {
      capabilities: new Set(),
      kind: "local",
      label: "stand-in target",
      start: () =>
        Promise.resolve({
          driver: {} as AppDriver,
          newContext: () => Promise.reject(new Error("not used")),
          stop: () => Promise.resolve(),
        }),
    };
    // Logs and fails with the bare password, which no URL pattern catches.
    const leaky: Scenario = {
      dataset: () => undefined,
      id: "check.credentials",
      metrics: [{ kind: "timing", name: "", unit: "ms" }],
      run(context) {
        context.log(`signing in with ${password}`);
        return Promise.reject(new Error(`password ${password} was rejected`));
      },
      title: "Fails with the password in its error",
    };

    const code = await runUiBench(
      parseUiBenchArgs(["--out", out, "--runs", "1", "--warmup", "0"]),
      {
        createTarget: () => target,
        launchBrowser: () =>
          Promise.resolve({
            close: () => Promise.resolve(),
            version: () => "0.0 (stand-in)",
          } as unknown as Browser),
        // No real SIGINT listener in the test process.
        onInterrupt: () => () => undefined,
        openDatabase: () => Promise.resolve(database),
        scenarios: [leaky],
        seed: () =>
          Promise.resolve({
            connectionStrings: { main: url, manyTables: url },
            info: [],
          }),
        write: (line) => lines.push(line),
      },
    );
    const [file] = await readdir(out);
    const results = await readFile(join(out, file!), "utf8");

    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("signing in with");
    expect(lines.join("\n")).not.toContain(password);
    expect(results).not.toContain(password);
    expect((JSON.parse(results) as BenchResults).metrics[0]!.error).toBe(
      `password ${REDACTED} was rejected`,
    );
  });

  it("fails a scenario run that doesn't finish in time, closes its pages, and goes on", async () => {
    const out = await tempFolder();
    const closed: string[] = [];
    const hangs: Scenario = {
      dataset: () => undefined,
      id: "check.hangs",
      metrics: [{ kind: "timing", name: "", unit: "ms" }],
      run: () => new Promise<RunValues>(() => undefined),
      title: "Never finishes, like a page whose main thread never yields",
    };
    const quick: Scenario = {
      dataset: () => undefined,
      id: "check.quick",
      metrics: [{ kind: "timing", name: "", unit: "ms" }],
      run: () => Promise.resolve({ "": 12 }),
      title: "Finishes at once",
    };
    const url = "postgres://bench:pw@127.0.0.1:5432/studio_bench";

    const code = await runUiBench(
      parseUiBenchArgs(["--out", out, "--runs", "1", "--warmup", "0"]),
      {
        createTarget: () => ({
          capabilities: new Set(),
          kind: "local",
          label: "stand-in target",
          start: () =>
            Promise.resolve({
              driver: {} as AppDriver,
              newContext: () => Promise.reject(new Error("not used")),
              stop: () => Promise.resolve(),
            }),
        }),
        launchBrowser: () =>
          Promise.resolve({
            close: () => Promise.resolve(),
            contexts: () => [
              {
                close: () => {
                  closed.push("context");
                  return Promise.resolve();
                },
              },
            ],
            version: () => "0.0 (stand-in)",
          } as unknown as Browser),
        onInterrupt: () => () => undefined,
        openDatabase: () =>
          Promise.resolve({
            close: () => Promise.resolve(),
            connectionString: url,
            createdByHarness: false,
            label: "PostgreSQL 17 (stand-in)",
            postgresVersion: "17.0",
            secrets: ["pw"],
          }),
        runTimeoutMs: 200,
        scenarios: [hangs, quick],
        seed: () =>
          Promise.resolve({
            connectionStrings: { main: url, manyTables: url },
            info: [],
          }),
        write: () => undefined,
      },
    );
    const [file] = await readdir(out);
    const { metrics } = JSON.parse(
      await readFile(join(out, file!), "utf8"),
    ) as BenchResults;

    expect(code).toBe(1);
    expect(metrics.map(({ error, id }) => ({ error, id }))).toEqual([
      {
        error: "check.hangs did not finish a run within 0.2 s",
        id: "ui.check.hangs",
      },
      { error: undefined, id: "ui.check.quick" },
    ]);
    expect(closed).toEqual(["context"]);
  });

  describe("on Ctrl-C during a scenario", () => {
    const url = "postgres://bench:pw@127.0.0.1:5432/studio_bench";

    /** Stands in for SIGINT: `press()` calls the runner's listener. */
    function createCtrlC() {
      let listener: (() => void) | undefined;

      return {
        get listening() {
          return listener !== undefined;
        },
        onInterrupt(next: () => void) {
          listener = next;
          return () => {
            listener = undefined;
          };
        },
        press: () => listener?.(),
      };
    }

    function scenario(id: string, run: Scenario["run"]): Scenario {
      return {
        dataset: () => undefined,
        id,
        metrics: [{ kind: "timing", name: "", unit: "ms" }],
        run,
        title: id,
      };
    }

    async function runScenarios(
      scenarios: Scenario[],
      ctrlC: ReturnType<typeof createCtrlC>,
      { runs = 1, runTimeoutMs = 200, seed = () => undefined as void } = {},
    ) {
      const out = await tempFolder();
      const lines: string[] = [];
      const cleanedUp: string[] = [];

      const code = await runUiBench(
        parseUiBenchArgs([
          "--out",
          out,
          "--runs",
          String(runs),
          "--warmup",
          "0",
        ]),
        {
          createTarget: () => ({
            capabilities: new Set(),
            kind: "local",
            label: "stand-in target",
            start: () =>
              Promise.resolve({
                driver: {} as AppDriver,
                newContext: () => Promise.reject(new Error("not used")),
                stop: () => {
                  cleanedUp.push("target");
                  return Promise.resolve();
                },
              }),
          }),
          launchBrowser: () =>
            Promise.resolve({
              close: () => {
                cleanedUp.push("browser");
                return Promise.resolve();
              },
              contexts: () => [],
              version: () => "0.0 (stand-in)",
            } as unknown as Browser),
          onInterrupt: (listener) => ctrlC.onInterrupt(listener),
          openDatabase: () =>
            Promise.resolve({
              close: () => {
                cleanedUp.push("database");
                return Promise.resolve();
              },
              connectionString: url,
              createdByHarness: false,
              label: "PostgreSQL 17 (stand-in)",
              postgresVersion: "17.0",
              secrets: ["pw"],
            }),
          runTimeoutMs,
          scenarios,
          seed: () => {
            seed();
            return Promise.resolve({
              connectionStrings: { main: url, manyTables: url },
              info: [],
            });
          },
          write: (line) => lines.push(line),
        },
      );

      return {
        cleanedUp,
        code,
        files: await readdir(out),
        log: lines.join("\n"),
      };
    }

    it("starts no other scenario, writes no results file, cleans up and returns 130", async () => {
      const ctrlC = createCtrlC();
      const started: string[] = [];
      const run = await runScenarios(
        [
          // As with Chromium: Playwright closes the browser on Ctrl-C, so
          // the run fails.
          scenario("check.interrupted", () => {
            started.push("check.interrupted");
            ctrlC.press();
            return Promise.reject(
              new Error(
                "browserContext.newPage: Target page, context or browser has been closed",
              ),
            );
          }),
          scenario("check.next", () => {
            started.push("check.next");
            return Promise.resolve({ "": 12 });
          }),
        ],
        ctrlC,
      );

      expect(started).toEqual(["check.interrupted"]);
      expect(run.files).toEqual([]);
      expect(run.log).not.toContain("failed");
      expect(run.log).toContain("interrupted");
      expect(run.code).toBe(130);
      expect(run.cleanedUp).toEqual(["target", "browser", "database"]);
      expect(ctrlC.listening).toBe(false);
    });

    it("stops waiting for the scenario's run at once", async () => {
      const ctrlC = createCtrlC();
      const started: string[] = [];
      const run = await runScenarios(
        [
          scenario("check.interrupted", () => {
            started.push("check.interrupted");
            ctrlC.press();
            return new Promise<RunValues>(() => undefined);
          }),
          scenario("check.next", () => {
            started.push("check.next");
            return Promise.resolve({ "": 12 });
          }),
        ],
        ctrlC,
        // Longer than the test may take: waiting for the run times it out.
        { runTimeoutMs: 60_000 },
      );

      expect(started).toEqual(["check.interrupted"]);
      expect(run.files).toEqual([]);
      expect(run.code).toBe(130);
    });

    it("starts no further run of the same scenario", async () => {
      const ctrlC = createCtrlC();
      let runs = 0;
      const run = await runScenarios(
        [
          scenario("check.interrupted", () => {
            runs++;
            ctrlC.press();
            // This run finishes, but the two after it must not start.
            return Promise.resolve({ "": 12 });
          }),
        ],
        ctrlC,
        { runs: 3 },
      );

      expect(runs).toBe(1);
      expect(run.files).toEqual([]);
      expect(run.code).toBe(130);
    });

    it("starts no scenario after Ctrl-C before the first one", async () => {
      const ctrlC = createCtrlC();
      const started: string[] = [];
      const run = await runScenarios(
        [
          scenario("check.first", () => {
            started.push("check.first");
            return Promise.resolve({ "": 12 });
          }),
        ],
        ctrlC,
        // Pressed while the datasets are seeded.
        { seed: () => ctrlC.press() },
      );

      expect(started).toEqual([]);
      expect(run.log).not.toContain("running");
      expect(run.files).toEqual([]);
      expect(run.code).toBe(130);
    });

    it("stops listening for Ctrl-C when a run ends normally", async () => {
      const ctrlC = createCtrlC();
      const run = await runScenarios(
        [scenario("check.quick", () => Promise.resolve({ "": 12 }))],
        ctrlC,
      );

      expect(run.code).toBe(0);
      expect(run.files).toHaveLength(1);
      expect(ctrlC.listening).toBe(false);
    });
  });
});
