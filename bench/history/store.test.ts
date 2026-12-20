import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  type PathOrFileDescriptor,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BenchResults } from "../core/format";
import { redactDeep } from "../core/redact";
import { createSampleResults } from "../core/sample-results";
import {
  HistoryError,
  type HistoryIndex,
  recordRun,
  type RunContext,
  STORE_BUDGET_BYTES,
} from "./store";

// The paths of the files the code under test opened, by descriptor.
const opened = vi.hoisted(() => new Map<number, string>());

// The real file system, with these calls wrapped so that a test can make one
// of them fail (see "recordRun when the file system fails").
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const wrapped = {
    ...actual,
    copyFileSync: vi.fn(actual.copyFileSync),
    mkdirSync: vi.fn(actual.mkdirSync),
    openSync: vi.fn(((...args: Parameters<typeof actual.openSync>) => {
      const fd = actual.openSync(...args);
      opened.set(fd, String(args[0]));
      return fd;
    }) as typeof actual.openSync),
    renameSync: vi.fn(actual.renameSync),
    rmSync: vi.fn(actual.rmSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  };
  return { ...wrapped, default: wrapped };
});

const real = await vi.importActual<typeof import("node:fs")>("node:fs");

const COMMIT = "1582eaabd1e760c1f48be3a2c135d172dda7a092";
const OTHER_COMMIT = "0dc3dd55768d652220d5732bae2d2c8409c11531";

let root: string;
let store: string;
let results: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "studio-bench-history-"));
  store = path.join(root, "store");
  results = path.join(root, "results");
  mkdirSync(store);
  mkdirSync(results);
});

afterEach(() => {
  for (const wrapped of [
    copyFileSync,
    mkdirSync,
    openSync,
    renameSync,
    rmSync,
    writeFileSync,
  ]) {
    vi.mocked(wrapped).mockReset();
  }
  rmSync(root, { force: true, recursive: true });
});

function context(overrides: Partial<RunContext> = {}): RunContext {
  return {
    repository: "prisma/studio",
    runId: "50160215174",
    runAttempt: "1",
    commit: COMMIT,
    committedAt: "2026-12-17T22:00:00+01:00",
    branch: "main",
    event: "schedule",
    result: "success",
    outcomes: {},
    recordedAt: new Date("2026-12-18T03:40:00.000Z"),
    ...overrides,
  };
}

function ciResults(overrides: Partial<BenchResults> = {}): BenchResults {
  const sample = createSampleResults();
  return {
    ...sample,
    studio: { version: "0.39.0", commit: COMMIT },
    target: { kind: "local", label: "PostgreSQL 17.12 (CI service)" },
    environment: {
      ...sample.environment,
      cpuModel: "AMD EPYC 9V45 96-Core Processor",
      cpuCount: 4,
      ci: true,
      runner: "github_actions",
    },
    datasets: [
      { name: "rows5m", rows: 50_000, scale: 0.01 },
      { name: "wide71", rows: 1_000, scale: 0.01 },
    ],
    startedAt: "2026-12-18T03:21:34.188Z",
    ...overrides,
  };
}

/** Writes a results file as the harness does: indented JSON and a newline. */
function writeResults(name: string, value: unknown): Buffer {
  const text =
    typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`;
  writeFileSync(path.join(results, name), text);
  return Buffer.from(text);
}

function readIndex(): HistoryIndex {
  return JSON.parse(
    readFileSync(path.join(store, "index.json"), "utf8"),
  ) as HistoryIndex;
}

function listStore(): string[] {
  return readdirSync(store, { recursive: true }).map(String).sort();
}

describe("recordRun", () => {
  it("creates the store and lists the run with its commit, date and files", () => {
    const data = writeResults("data-20261218T032134Z.json", ciResults());
    const ui = writeResults(
      "ui-20261218T032150Z.json",
      ciResults({ suite: "ui", startedAt: "2026-12-18T03:21:50.720Z" }),
    );

    expect(recordRun({ store, results, context: context() }).status).toBe(
      "recorded",
    );

    const file = {
      schemaVersion: 1,
      target: { kind: "local", label: "PostgreSQL 17.12 (CI service)" },
      scale: 0.01,
      environment: {
        cpuModel: "AMD EPYC 9V45 96-Core Processor",
        cpuCount: 4,
        runner: "github_actions",
      },
    };
    expect(readIndex()).toEqual({
      schemaVersion: 1,
      runs: [
        {
          id: "50160215174-1",
          commit: COMMIT,
          committedAt: "2026-12-17T21:00:00.000Z",
          branch: "main",
          event: "schedule",
          result: "success",
          recordedAt: "2026-12-18T03:40:00.000Z",
          ciRun:
            "https://github.com/prisma/studio/actions/runs/50160215174/attempts/1",
          files: [
            {
              suite: "data",
              path: "runs/2026/12/50160215174-1/data.json",
              bytes: data.length,
              startedAt: "2026-12-18T03:21:34.188Z",
              ...file,
            },
            {
              suite: "ui",
              path: "runs/2026/12/50160215174-1/ui.json",
              bytes: ui.length,
              startedAt: "2026-12-18T03:21:50.720Z",
              ...file,
            },
          ],
        },
      ],
    });
    const run = path.join(store, "runs/2026/12/50160215174-1");
    expect(readFileSync(path.join(run, "data.json"))).toEqual(data);
    expect(readFileSync(path.join(run, "ui.json"))).toEqual(ui);
    expect(readFileSync(path.join(store, "README.md"), "utf8")).toContain(
      "Architecture/benchmark.md",
    );
  });

  it("appends later runs after earlier ones and leaves those unchanged", () => {
    writeResults("data-1.json", ciResults());
    recordRun({ store, results, context: context() });
    const first = readIndex().runs[0];

    writeResults(
      "data-1.json",
      ciResults({ studio: { version: "0.39.0", commit: OTHER_COMMIT } }),
    );
    recordRun({
      store,
      results,
      context: context({
        runId: "50170000001",
        commit: OTHER_COMMIT,
        event: "push",
        recordedAt: new Date("2027-01-02T10:00:00.000Z"),
      }),
    });

    const index = readIndex();
    expect(index.runs[0]).toEqual(first);
    expect(index.runs[1]).toMatchObject({
      id: "50170000001-1",
      commit: OTHER_COMMIT,
      files: [{ path: "runs/2027/01/50170000001-1/data.json" }],
    });
  });

  it("changes nothing when the same run attempt is recorded again", () => {
    writeResults("data-1.json", ciResults());
    recordRun({ store, results, context: context() });
    const before = readFileSync(path.join(store, "index.json"));
    const files = listStore();

    expect(recordRun({ store, results, context: context() }).status).toBe(
      "already-recorded",
    );
    expect(readFileSync(path.join(store, "index.json"))).toEqual(before);
    expect(listStore()).toEqual(files);
  });

  it("keeps the results of a failed run and says which benchmark failed", () => {
    writeResults("data-1.json", ciResults());
    writeResults("ui-1.json", ciResults({ suite: "ui" }));
    const outcomes = { tests: "success", data: "success", ui: "failure" };

    recordRun({
      store,
      results,
      context: context({ result: "failure", outcomes }),
    });

    expect(readIndex().runs[0]).toMatchObject({
      result: "failure",
      reason: "The browser benchmark failed.",
      files: [{ suite: "data" }, { suite: "ui" }],
    });
  });

  it.each([
    [
      { outcomes: { tests: "failure", data: "success", ui: "success" } },
      "The benchmark's own tests failed.",
    ],
    [
      { outcomes: { tests: "failure", data: "failure", ui: "success" } },
      "The benchmark's own tests failed. The data benchmark failed.",
    ],
    [
      { outcomes: { credentials: "failure" } },
      "The check of the results for credentials and links failed, so no results were kept.",
    ],
    [
      { outcomes: { data: "failure", ui: "failure" } },
      "Both benchmarks failed.",
    ],
    [{ outcomes: { data: "failure" } }, "The data benchmark failed."],
    [{ outcomes: {} }, "The benchmark job failed."],
    [{ result: "cancelled" }, "The run was cancelled."],
  ])(
    "records a run without results, with the reason, for %o",
    (overrides, reason) => {
      recordRun({
        store,
        context: context({ result: "failure", ...overrides }),
      });

      expect(readIndex().runs[0]).toMatchObject({ reason, files: [] });
    },
  );

  it("refuses a successful run that left no results", () => {
    expect(() => recordRun({ store, results, context: context() })).toThrow(
      "The benchmark job succeeded but left no results files, so nothing was recorded.",
    );
    expect(listStore()).toEqual([]);
  });

  const metric = createSampleResults().metrics[0]!;

  it.each([
    [
      "is from another commit",
      ciResults({ studio: { version: "1", commit: OTHER_COMMIT } }),
      "was measured on a different commit than this run's",
    ],
    [
      "has local changes",
      ciResults({ studio: { version: "1", commit: `${COMMIT}-dirty` } }),
      "was measured on a different commit than this run's",
    ],
    [
      "was not written on CI",
      ciResults({ environment: { ...ciResults().environment, ci: false } }),
      "was not written on CI",
    ],
    [
      "is another results format",
      { ...ciResults(), schemaVersion: 2 },
      "is not results format v1",
    ],
    [
      "has a suite name that leaves its folder",
      { ...ciResults(), suite: "../../index" },
      "has an invalid suite name",
    ],
    [
      "has a start time that is not UTC",
      ciResults({ startedAt: "2026-12-18T04:21:34+01:00" }),
      "has an invalid startedAt",
    ],
    [
      "is over 1 MB",
      ciResults({
        metrics: [{ ...metric, details: { x: "x".repeat(1_000_001) } }],
      }),
      "is larger than 1 MB",
    ],
    ["is not JSON", "::error::not json", "is not valid JSON"],
    [
      "holds a connection string with a password",
      ciResults({
        target: {
          kind: "local",
          label: "postgres://bench:hunter2hunter2@db:5432/bench",
        },
      }),
      "looks like it contains a credential",
    ],
    [
      "holds a password assignment",
      ciResults({
        metrics: [{ ...metric, details: { note: "password=hunter2hunter2" } }],
      }),
      "looks like it contains a credential",
    ],
    [
      "holds a value under a secret-named key",
      ciResults({
        metrics: [{ ...metric, details: { apiToken: "abcdefabcdef" } }],
      }),
      "looks like it contains a credential",
    ],
    [
      "has a connection string with a password as a key",
      ciResults({
        metrics: [
          {
            ...metric,
            details: { "postgres://bench:hunter2hunter2@db/bench": 1 },
          },
        ],
      }),
      "looks like it contains a credential",
    ],
    [
      "repeats a key",
      `${JSON.stringify(ciResults(), null, 2)}\n`.replace(
        '  "target": {',
        '  "target": {"kind": "local", "label": "first"},\n  "target": {',
      ),
      "is not formatted the way the benchmark writes results files",
    ],
    [
      "is not indented the way the benchmark writes it",
      JSON.stringify(ciResults()),
      "is not formatted the way the benchmark writes results files",
    ],
    [
      "has a negative CPU count",
      ciResults({ environment: { ...ciResults().environment, cpuCount: -3 } }),
      "has an invalid environment",
    ],
    [
      "has a runner that is not text",
      {
        ...ciResults(),
        environment: { ...ciResults().environment, runner: 5 },
      },
      "has an invalid environment",
    ],
    [
      "has a CPU model over 200 characters",
      ciResults({
        environment: { ...ciResults().environment, cpuModel: "x".repeat(201) },
      }),
      "has an invalid environment",
    ],
    [
      "has a start time on a day that doesn't exist",
      ciResults({ startedAt: "2026-02-31T00:00:00Z" }),
      "has an invalid startedAt",
    ],
    [
      "has a CPU count that is not a whole number",
      ciResults({ environment: { ...ciResults().environment, cpuCount: 4.5 } }),
      "has an invalid environment",
    ],
    [
      "has no CPU model",
      ciResults({ environment: { ...ciResults().environment, cpuModel: "" } }),
      "has an invalid environment",
    ],
    [
      "has a target without a label",
      { ...ciResults(), target: { kind: "local" } },
      "has an invalid target",
    ],
    [
      "has no metrics",
      { ...ciResults(), metrics: undefined },
      "lacks a field results format v1 requires",
    ],
    [
      "has no config",
      { ...ciResults(), config: undefined },
      "lacks a field results format v1 requires",
    ],
    [
      "has datasets that are not a list",
      { ...ciResults(), datasets: {} },
      "lacks a field results format v1 requires",
    ],
    [
      "has a dataset scale of 0",
      ciResults({ datasets: [{ name: "rows5m", rows: 1, scale: 0 }] }),
      "has an invalid dataset scale",
    ],
  ])(
    "refuses a results file that %s, writes nothing and doesn't quote it",
    (_name, file, problem) => {
      writeResults("data-1.json", file);

      expect(() => recordRun({ store, results, context: context() })).toThrow(
        new HistoryError(`data-1.json ${problem}, so nothing was recorded.`),
      );
      expect(listStore()).toEqual([]);
    },
  );

  // The harness redacts each string before it writes the file, so the check
  // must not refuse what that leaves behind once JSON has escaped it.
  it.each([
    ["an unterminated quote after a secret name", 'connect failed: secret: "x'],
    ["a secret name before a line break", "token:\nabc"],
  ])(
    "accepts a file the harness redacted with %s in an error",
    (_name, error) => {
      writeResults(
        "data-1.json",
        redactDeep(ciResults({ metrics: [{ ...metric, error }] })),
      );

      expect(recordRun({ store, results, context: context() }).status).toBe(
        "recorded",
      );
    },
  );

  it("leaves the scale out when the datasets were generated at different scales", () => {
    writeResults(
      "data-1.json",
      ciResults({
        datasets: [
          { name: "rows5m", rows: 50_000, scale: 0.01 },
          { name: "wide71", rows: 100_000, scale: 1 },
        ],
      }),
    );

    recordRun({ store, results, context: context() });

    expect(readIndex().runs[0]!.files[0]).not.toHaveProperty("scale");
  });

  it("records a cancelled run whose steps never ran", () => {
    const outcomes = { tests: "", data: "", ui: "", credentials: "" };

    recordRun({
      store,
      context: context({ result: "cancelled", outcomes }),
    });

    expect(readIndex().runs[0]).toMatchObject({
      result: "cancelled",
      reason: "The run was cancelled.",
      files: [],
    });
  });

  it("keeps a README the store already has", () => {
    writeFileSync(path.join(store, "README.md"), "kept");
    writeResults("data-1.json", ciResults());

    recordRun({ store, results, context: context() });

    expect(readFileSync(path.join(store, "README.md"), "utf8")).toBe("kept");
  });

  it("never overwrites a file the store already holds", () => {
    const folder = path.join(store, "runs/2026/12/50160215174-1");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "data.json"), "earlier");
    writeResults("data-1.json", ciResults());

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /EEXIST/,
    );
    expect(readFileSync(path.join(folder, "data.json"), "utf8")).toBe(
      "earlier",
    );
    expect(listStore()).not.toContain("index.json");
  });

  it("never copies through a link the store already holds", () => {
    const outside = path.join(root, "outside.json");
    const folder = path.join(store, "runs/2026/12/50160215174-1");
    writeFileSync(outside, "outside");
    mkdirSync(folder, { recursive: true });
    symlinkSync(outside, path.join(folder, "data.json"));
    writeResults("data-1.json", ciResults());

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /EEXIST/,
    );
    expect(readFileSync(outside, "utf8")).toBe("outside");
  });

  it("removes what it copied when a later copy fails", () => {
    const folder = path.join(store, "runs/2026/12/50160215174-1");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "ui.json"), "earlier");
    writeResults("data-1.json", ciResults());
    writeResults("ui-1.json", ciResults({ suite: "ui" }));

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /EEXIST/,
    );
    expect(listStore()).toEqual([
      "runs",
      "runs/2026",
      "runs/2026/12",
      "runs/2026/12/50160215174-1",
      "runs/2026/12/50160215174-1/ui.json",
    ]);
    expect(readFileSync(path.join(folder, "ui.json"), "utf8")).toBe("earlier");
  });

  it("refuses results files from a run whose credentials check failed", () => {
    writeResults("data-1.json", ciResults());

    expect(() =>
      recordRun({
        store,
        results,
        context: context({
          result: "failure",
          outcomes: { credentials: "failure" },
        }),
      }),
    ).toThrow(
      new HistoryError(
        "The run's credentials check failed but it has results files, so nothing was recorded.",
      ),
    );
    expect(listStore()).toEqual([]);
  });

  it("refuses two files for the same suite", () => {
    writeResults("data-1.json", ciResults());
    writeResults("data-2.json", ciResults());

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      "Two results files are for the data suite",
    );
    expect(listStore()).toEqual([]);
  });

  it.each([
    [
      "a symbolic link",
      () => symlinkSync("/etc/hosts", path.join(results, "data-1.json")),
    ],
    ["a folder", () => mkdirSync(path.join(results, "nested.json"))],
    ["a file that is not JSON", () => writeResults("notes.txt", "x")],
    ["a name with unexpected characters", () => writeResults("a b.json", "{}")],
  ])("refuses %s among the results", (_name, create) => {
    writeResults("ui-1.json", ciResults({ suite: "ui" }));
    create();

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /^The results folder holds something other than results files/,
    );
    expect(listStore()).toEqual([]);
  });

  it.each<[string, Partial<RunContext>]>([
    ["a short commit", { commit: "1582eaa" }],
    ["a pull request", { event: "pull_request" }],
    ["an unknown result", { result: "neutral" }],
    ["a run id that is not a number", { runId: "1;rm" }],
    ["an attempt that is not a number", { runAttempt: "x1" }],
    ["an attempt of 0", { runAttempt: "0" }],
    ["an invalid repository", { repository: "prisma/../x" }],
    ["an invalid commit date", { committedAt: "2026-13-45T99:00:00Z" }],
    ["an invalid branch", { branch: "main\nx" }],
    ["a branch name with other characters", { branch: "bench+history" }],
    ["an unknown step outcome", { outcomes: { data: "maybe" } }],
  ])("refuses a run with %s", (_name, overrides) => {
    expect(() =>
      recordRun({
        store,
        context: context({ result: "failure", ...overrides }),
      }),
    ).toThrow(HistoryError);
    expect(listStore()).toEqual([]);
  });

  it.each([
    ["is not JSON", "{"],
    ["has another version", JSON.stringify({ schemaVersion: 2, runs: [] })],
    ["has no runs", JSON.stringify({ schemaVersion: 1 })],
    [
      "lists a run without an id",
      JSON.stringify({ schemaVersion: 1, runs: [{ files: [] }] }),
    ],
    [
      "lists a file without its size",
      JSON.stringify({ schemaVersion: 1, runs: [{ id: "1-1", files: [{}] }] }),
    ],
  ])("leaves an index alone that %s", (_name, content) => {
    writeFileSync(path.join(store, "index.json"), content);
    writeResults("data-1.json", ciResults());

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      "The store's index.json is not a history index v1, so nothing was recorded.",
    );
    expect(listStore()).toEqual(["index.json"]);
    expect(readFileSync(path.join(store, "index.json"), "utf8")).toBe(content);
  });

  it("reports the store's size and whether it is over the budget", () => {
    const bytes = writeResults("data-1.json", ciResults()).length;

    expect(recordRun({ store, results, context: context() })).toMatchObject({
      runCount: 1,
      storeBytes: bytes,
      overBudget: false,
    });

    const index = readIndex();
    index.runs[0]!.files[0]!.bytes = STORE_BUDGET_BYTES;
    writeFileSync(path.join(store, "index.json"), JSON.stringify(index));

    expect(
      recordRun({ store, results, context: context({ runId: "50160215175" }) }),
    ).toMatchObject({
      runCount: 2,
      storeBytes: STORE_BUDGET_BYTES + bytes,
      overBudget: true,
    });
  });
});

describe("recordRun when the file system fails", () => {
  const RUN_FOLDER = [
    "runs",
    "runs/2026",
    "runs/2026/12",
    "runs/2026/12/50160215174-1",
  ];

  function failure(code: string): Error {
    return Object.assign(new Error(`${code}: simulated`), { code });
  }

  /** The name of the file a write is for, also when it goes by descriptor. */
  function nameOf(file: PathOrFileDescriptor): string {
    return path.basename(
      typeof file === "number" ? (opened.get(file) ?? "") : String(file),
    );
  }

  /** Makes every write of the store's index (or a copy of it) fail. */
  function failIndexWrites(code: string, partial?: string): void {
    vi.mocked(writeFileSync).mockImplementation((file, data, options) => {
      if (nameOf(file).includes("index.json")) {
        if (partial !== undefined) real.writeFileSync(file, partial);
        throw failure(code);
      }
      real.writeFileSync(file, data, options);
    });
  }

  it("keeps index.json as it was and removes what it copied when writing the index fails partway", () => {
    writeResults("data-1.json", ciResults());
    recordRun({ store, results, context: context() });
    const before = listStore();
    const index = readFileSync(path.join(store, "index.json"));
    failIndexWrites("ENOSPC", '{\n  "schemaVersion": 1,\n  "ru');

    expect(() =>
      recordRun({ store, results, context: context({ runId: "50160215175" }) }),
    ).toThrow(/ENOSPC/);
    expect(listStore()).toEqual(before);
    expect(readFileSync(path.join(store, "index.json"))).toEqual(index);
  });

  it("leaves a new store empty when putting the new index in place fails", () => {
    writeResults("data-1.json", ciResults());
    writeResults("ui-1.json", ciResults({ suite: "ui" }));
    vi.mocked(renameSync).mockImplementation(() => {
      throw failure("EXDEV");
    });

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /EXDEV/,
    );
    expect(listStore()).toEqual([]);
  });

  it("removes a README it wrote only partly", () => {
    writeResults("data-1.json", ciResults());
    vi.mocked(writeFileSync).mockImplementation((file, data, options) => {
      if (nameOf(file) === "README.md") {
        real.writeFileSync(file, "# Studio bench");
        throw failure("ENOSPC");
      }
      real.writeFileSync(file, data, options);
    });

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /ENOSPC/,
    );
    expect(listStore()).toEqual([]);
  });

  it("removes the parent folders it created when creating the run's folder fails", () => {
    writeResults("data-1.json", ciResults());
    vi.mocked(mkdirSync).mockImplementation(((dir, options) => {
      if (String(dir).endsWith("50160215174-1")) {
        // A recursive call creates the parent folders before it fails.
        if (typeof options === "object" && options?.recursive === true) {
          real.mkdirSync(path.dirname(String(dir)), { recursive: true });
        }
        throw failure("EACCES");
      }
      return real.mkdirSync(dir, options);
    }) as typeof mkdirSync);

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /EACCES/,
    );
    expect(listStore()).toEqual([]);
  });

  it("refuses to write its new index through a file or link already in its place", () => {
    writeResults("data-1.json", ciResults());
    recordRun({ store, results, context: context() });
    const before = listStore();
    const index = readFileSync(path.join(store, "index.json"));
    symlinkSync("index.json", path.join(store, ".index.json.tmp"));

    expect(() =>
      recordRun({ store, results, context: context({ runId: "50160215175" }) }),
    ).toThrow(/EEXIST/);
    expect(listStore()).toEqual([...before, ".index.json.tmp"].sort());
    expect(readFileSync(path.join(store, "index.json"))).toEqual(index);
  });

  it("keeps a file already in the new index's place when opening it fails for another reason", () => {
    writeResults("data-1.json", ciResults());
    const existing = path.join(store, ".index.json.tmp");
    writeFileSync(existing, "not this call's");
    const isNewIndex = (file: PathOrFileDescriptor) =>
      typeof file !== "number" && nameOf(file) === ".index.json.tmp";
    vi.mocked(openSync).mockImplementation(((file, flags, mode) => {
      if (isNewIndex(file)) throw failure("EMFILE");
      return real.openSync(file, flags, mode);
    }) as typeof openSync);
    vi.mocked(writeFileSync).mockImplementation((file, data, options) => {
      if (isNewIndex(file)) throw failure("EMFILE");
      real.writeFileSync(file, data, options);
    });

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /EMFILE/,
    );
    expect(readFileSync(existing, "utf8")).toBe("not this call's");
  });

  it("rethrows the copy's error when removing an earlier copy fails", () => {
    writeResults("data-1.json", ciResults());
    writeResults("ui-1.json", ciResults({ suite: "ui" }));
    vi.mocked(copyFileSync).mockImplementation((source, target, mode) => {
      if (String(target).endsWith(`${path.sep}ui.json`)) throw failure("EIO");
      real.copyFileSync(source, target, mode);
    });
    vi.mocked(rmSync).mockImplementation((target, options) => {
      if (String(target).endsWith(`${path.sep}data.json`)) {
        throw failure("EBUSY");
      }
      real.rmSync(target, options);
    });

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /EIO/,
    );
    expect(listStore()).toEqual([
      ...RUN_FOLDER,
      "runs/2026/12/50160215174-1/data.json",
    ]);
  });

  it("keeps removing what it wrote when one removal fails, and rethrows the first error", () => {
    writeResults("data-1.json", ciResults());
    writeResults("ui-1.json", ciResults({ suite: "ui" }));
    failIndexWrites("ENOSPC");
    vi.mocked(rmSync).mockImplementation((target, options) => {
      if (String(target).endsWith(`${path.sep}ui.json`)) throw failure("EBUSY");
      real.rmSync(target, options);
    });

    expect(() => recordRun({ store, results, context: context() })).toThrow(
      /ENOSPC/,
    );
    expect(listStore()).toEqual([
      ...RUN_FOLDER,
      "runs/2026/12/50160215174-1/ui.json",
    ]);
  });
});

describe("bench/history/cli.ts", () => {
  // Plain Node with no flags, as the record job runs it: no dependencies.
  function cli(...extra: string[]) {
    return spawnSync(
      process.execPath,
      [
        path.join(import.meta.dirname, "cli.ts"),
        ...["--store", store, "--repository", "prisma/studio"],
        ...["--run-id", "50160215174", "--run-attempt", "2"],
        ...["--commit", COMMIT, "--committed-at", "2026-12-17T21:00:00Z"],
        ...["--branch", "main", "--event", "workflow_dispatch"],
        ...extra,
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } },
    );
  }

  it("records a run and prints what it recorded", () => {
    writeResults("data-1.json", ciResults());

    const run = cli(
      "--results",
      results,
      "--result",
      "success",
      "--outcome",
      "data=success",
    );

    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      "Recorded run 50160215174-2 (commit 1582eaa, workflow_dispatch, success) with 1 results files",
    );
    expect(readIndex().runs.map((entry) => entry.id)).toEqual([
      "50160215174-2",
    ]);
  });

  it.each([
    [
      ["--result", "success", "--results", "<results>"],
      "bench-history: data-1.json looks like it contains a credential, so nothing was recorded.\n",
    ],
    [
      ["--result", "success", "--nope"],
      "bench-history: An option is unknown, so nothing was recorded.\n",
    ],
    [
      ["--result", "success", "postgres://bench:hunter2hunter2@db/bench"],
      "bench-history: There is an argument without an option, so nothing was recorded.\n",
    ],
    [
      ["--result", "success", "--store"],
      "bench-history: An option has no value or the wrong kind of value, so nothing was recorded.\n",
    ],
    [
      ["--result", "failure", "--outcome", "data=maybe"],
      "bench-history: A step outcome is invalid, so nothing was recorded.\n",
    ],
  ])(
    "fails with one line on stderr and writes nothing: %j",
    (extra, stderr) => {
      writeResults(
        "data-1.json",
        ciResults({ target: { kind: "local", label: "token=abcdefghijkl" } }),
      );

      const run = cli(
        ...extra.map((arg) => (arg === "<results>" ? results : arg)),
      );

      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe(stderr);
      expect(listStore()).toEqual([]);
    },
  );
});
