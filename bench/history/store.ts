// The benchmark history on the `bench-history` branch: see "Benchmark
// history" in Architecture/benchmark.md. This runs in the only job that can
// write to the repository, so it uses only Node's built-ins and two
// dependency-free files from bench/core, and treats results files as
// untrusted: it checks them, copies their bytes, builds paths only from
// checked values and never prints what a file contains.

import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { RESULTS_SCHEMA_VERSION } from "../core/format.ts";
import { redactDeep, redactSecrets } from "../core/redact.ts";

export const MAX_RESULTS_FILE_BYTES = 1_000_000;
/** Above this many bytes of results files, prune the store. */
export const STORE_BUDGET_BYTES = 1_500_000_000;

export interface HistoryFile {
  suite: string;
  schemaVersion: number;
  path: string;
  bytes: number;
  startedAt: string;
  target: { kind: string; label: string };
  scale?: number;
  environment: { cpuModel: string; cpuCount: number; runner?: string };
}

export interface HistoryRun {
  id: string;
  commit: string;
  committedAt: string;
  branch: string;
  event: string;
  result: string;
  reason?: string;
  recordedAt: string;
  ciRun: string;
  files: HistoryFile[];
}

export interface HistoryIndex {
  schemaVersion: 1;
  runs: HistoryRun[];
}

export interface RunContext {
  repository: string;
  runId: string;
  runAttempt: string;
  commit: string;
  committedAt: string;
  branch: string;
  event: string;
  /** The benchmark job's result. */
  result: string;
  /** Outcomes of the benchmark job's steps: tests, data, ui, credentials. */
  outcomes: Record<string, string>;
  recordedAt: Date;
}

export interface RecordSummary {
  status: "recorded" | "already-recorded";
  run: HistoryRun;
  runCount: number;
  storeBytes: number;
  overBudget: boolean;
}

/** A refusal. Its message is one line and never quotes a file. */
export class HistoryError extends Error {
  name = "HistoryError";
}

const README = `# Studio benchmark history

Results files from benchmark runs on \`main\` of prisma/studio, kept because
CI artifacts expire after 90 days. \`index.json\` lists every run.
\`bench/history/cli.ts\` writes this branch; see "Benchmark history" in
\`Architecture/benchmark.md\` on \`main\`.
`;

const CONTEXT_RULES: [keyof RunContext, RegExp][] = [
  ["repository", /^[A-Za-z0-9-]+\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/],
  ["runId", /^[1-9][0-9]{0,19}$/],
  ["runAttempt", /^[1-9][0-9]{0,4}$/],
  ["commit", /^[0-9a-f]{40}$/],
  ["branch", /^[A-Za-z0-9._/-]{1,200}$/],
  ["event", /^(push|schedule|workflow_dispatch)$/],
  ["result", /^(success|failure|cancelled)$/],
  ["committedAt", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/],
];
const OUTCOME =
  /^(tests|data|ui|credentials)=(success|failure|cancelled|skipped|)$/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;
const SUITE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

/**
 * Copies a CI run's results files to `runs/<YYYY>/<MM>/<run>-<attempt>/` in
 * the store and appends the run to `index.json`. Checks everything before it
 * writes anything. A run attempt the index already lists changes nothing.
 */
export function recordRun(options: {
  store: string;
  results?: string;
  context: RunContext;
}): RecordSummary {
  const { context, store } = options;
  const refuse = (problem: string): never => {
    throw new HistoryError(`${problem}, so nothing was recorded.`);
  };

  for (const [key, rule] of CONTEXT_RULES) {
    if (!rule.test(String(context[key]))) refuse(`The run's ${key} is invalid`);
  }

  for (const [step, outcome] of Object.entries(context.outcomes)) {
    if (!OUTCOME.test(`${step}=${outcome}`))
      refuse("A step outcome is invalid");
  }

  const committedAt = new Date(context.committedAt);

  if (Number.isNaN(committedAt.getTime() + context.recordedAt.getTime())) {
    refuse("The run's dates are invalid");
  }

  const index = readIndex(store);
  const id = `${context.runId}-${context.runAttempt}`;
  const existing = index.runs.find((run) => run.id === id);

  if (existing) return summarize("already-recorded", existing, index);

  const files = options.results
    ? readResultsFiles(options.results, context.commit)
    : [];

  if (context.result === "success" && files.length === 0) {
    refuse("The benchmark job succeeded but left no results files");
  }
  if (context.outcomes.credentials === "failure" && files.length > 0) {
    refuse("The run's credentials check failed but it has results files");
  }

  const recordedAt = context.recordedAt.toISOString();
  const folder = `runs/${recordedAt.slice(0, 4)}/${recordedAt.slice(5, 7)}/${id}`;
  const reason = describeFailure(context.result, context.outcomes);
  const run: HistoryRun = {
    id,
    commit: context.commit,
    committedAt: committedAt.toISOString(),
    branch: context.branch,
    event: context.event,
    result: context.result,
    ...(reason ? { reason } : {}),
    recordedAt,
    ciRun: `https://github.com/${context.repository}/actions/runs/${context.runId}/attempts/${context.runAttempt}`,
    files: files.map(({ entry }) => ({
      ...entry,
      path: `${folder}/${entry.suite}.json`,
    })),
  };

  const updated: HistoryIndex = {
    schemaVersion: 1,
    runs: [...index.runs, run],
  };
  const runFolder = path.join(store, folder);
  const readme = path.join(store, "README.md");
  const newIndex = path.join(store, ".index.json.tmp");
  const created = { files: [] as string[], folders: [] as string[] };

  try {
    if (files.length > 0) makeFolders(runFolder, created.folders);
    for (const { source, entry } of files) {
      const target = path.join(runFolder, `${entry.suite}.json`);
      // COPYFILE_EXCL: never overwrite a file the store already holds. The
      // record job's sparse clone has no `runs/` files on disk, so it also
      // refuses to commit a change to a file the branch already holds.
      copyFileSync(source, target, constants.COPYFILE_EXCL);
      created.files.push(target);
    }
    if (!existsSync(readme)) writeNewFile(readme, README, created.files);
    // The new index goes beside the old one and then replaces it, so
    // index.json is always a whole index, the old one or the new one.
    writeNewFile(
      newIndex,
      `${JSON.stringify(updated, null, 2)}\n`,
      created.files,
    );
    renameSync(newIndex, path.join(store, "index.json"));
  } catch (error) {
    undoWrites(created);
    throw error;
  }

  return summarize("recorded", run, updated);
}

/** Creates a folder and its missing parents one at a time, noting each. */
function makeFolders(folder: string, created: string[]): void {
  const missing: string[] = [];

  for (let dir = folder; !existsSync(dir); dir = path.dirname(dir)) {
    missing.unshift(dir);
  }
  for (const dir of missing) {
    mkdirSync(dir);
    created.push(dir);
  }
}

/**
 * Writes a file that must not exist yet: it never writes through a file or
 * link already there. A failed write is noted too, since it may have left a
 * partial file, unless the file was already there.
 */
function writeNewFile(file: string, content: string, created: string[]): void {
  try {
    writeFileSync(file, content, { flag: "wx" });
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EEXIST") created.push(file);
    throw error;
  }
  created.push(file);
}

/**
 * Tries to undo a failed recording: removes the files this call wrote, then
 * the folders it created, deepest first (a folder only goes if it is empty).
 * Each removal is tried even when another fails, and none of their errors
 * replaces the one that stopped the recording. A file that can't be removed
 * stays, with its folders.
 */
function undoWrites(created: { files: string[]; folders: string[] }): void {
  for (const file of [...created.files].reverse()) {
    try {
      rmSync(file, { force: true });
    } catch {
      // Keep going: the other files can still be removed.
    }
  }
  for (const folder of [...created.folders].reverse()) {
    try {
      rmdirSync(folder);
    } catch {
      // Not empty: a file in it couldn't be removed.
    }
  }
}

/**
 * Why a run did not succeed, from its steps' outcomes. The benchmarks also
 * run when the benchmark's own tests failed, so both can be named.
 */
export function describeFailure(
  result: string,
  outcomes: Record<string, string>,
): string | undefined {
  const data = outcomes.data === "failure";
  const ui = outcomes.ui === "failure";
  const reasons: string[] = [];

  if (result === "success") return undefined;
  if (result === "cancelled") return "The run was cancelled.";
  if (outcomes.credentials === "failure") {
    return "The check of the results for credentials and links failed, so no results were kept.";
  }
  if (outcomes.tests === "failure") {
    reasons.push("The benchmark's own tests failed.");
  }
  if (data && ui) reasons.push("Both benchmarks failed.");
  else if (data) reasons.push("The data benchmark failed.");
  else if (ui) reasons.push("The browser benchmark failed.");

  return reasons.length > 0 ? reasons.join(" ") : "The benchmark job failed.";
}

function readIndex(store: string): HistoryIndex {
  const file = path.join(store, "index.json");
  let index: unknown = { schemaVersion: 1, runs: [] };

  try {
    if (existsSync(file)) index = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    index = undefined;
  }

  const valid =
    isRecord(index) &&
    index.schemaVersion === 1 &&
    Array.isArray(index.runs) &&
    index.runs.every(
      (run) =>
        isRecord(run) &&
        typeof run.id === "string" &&
        Array.isArray(run.files) &&
        run.files.every((f) => isRecord(f) && Number.isSafeInteger(f.bytes)),
    );

  if (!valid) {
    throw new HistoryError(
      "The store's index.json is not a history index v1, so nothing was recorded.",
    );
  }

  return index as HistoryIndex;
}

function readResultsFiles(folder: string, commit: string) {
  const names = readdirSync(folder).sort();
  const suites = new Set<string>();

  // Plain top-level JSON files only: a link could point anywhere
  // (`/proc/self/environ`), and names are printed in errors.
  for (const name of names) {
    if (!FILE_NAME.test(name) || !lstatSync(path.join(folder, name)).isFile()) {
      throw new HistoryError(
        "The results folder holds something other than results files (a folder, a link or another kind of file), so nothing was recorded.",
      );
    }
  }

  return names.map((name) => {
    const source = path.join(folder, name);
    const refuse = (problem: string): never => {
      throw new HistoryError(`${name} ${problem}, so nothing was recorded.`);
    };

    if (lstatSync(source).size > MAX_RESULTS_FILE_BYTES) {
      refuse("is larger than 1 MB");
    }

    const bytes = readFileSync(source);
    let parsed: unknown;

    try {
      parsed = JSON.parse(bytes.toString("utf8"));
    } catch {
      refuse("is not valid JSON");
    }

    // The harness writes indented JSON and a newline, and nothing else. The
    // checks below assume the file is exactly that.
    if (!bytes.equals(Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`))) {
      refuse("is not formatted the way the benchmark writes results files");
    }

    // The harness redacts every string, and the value of every secret-named
    // key, before it writes a file (`redactDeep`), so redacting again leaves
    // a file it wrote unchanged. Keys are checked as well.
    if (
      JSON.stringify(redactDeep(parsed)) !== JSON.stringify(parsed) ||
      hasCredentialInKeys(parsed)
    ) {
      refuse("looks like it contains a credential");
    }

    if (!isRecord(parsed) || parsed.schemaVersion !== RESULTS_SCHEMA_VERSION) {
      return refuse("is not results format v1");
    }

    const { suite, studio, environment: env, startedAt, target } = parsed;

    if (typeof suite !== "string" || !SUITE_NAME.test(suite)) {
      return refuse("has an invalid suite name");
    }
    if (suites.has(suite)) {
      throw new HistoryError(
        `Two results files are for the ${suite} suite, so nothing was recorded.`,
      );
    }
    suites.add(suite);
    if (!isRecord(studio) || studio.commit !== commit) {
      refuse("was measured on a different commit than this run's");
    }
    if (!isRecord(env) || env.ci !== true) {
      return refuse("was not written on CI");
    }
    if (
      !isText(env.cpuModel) ||
      !(
        typeof env.cpuCount === "number" &&
        Number.isSafeInteger(env.cpuCount) &&
        env.cpuCount > 0
      ) ||
      !(env.runner === undefined || isText(env.runner))
    ) {
      return refuse("has an invalid environment");
    }
    if (
      typeof startedAt !== "string" ||
      !UTC_TIME.test(startedAt) ||
      Number.isNaN(Date.parse(startedAt)) ||
      // Date.parse turns 2026-02-31 into March 3.
      new Date(startedAt).toISOString().slice(0, 19) !== startedAt.slice(0, 19)
    ) {
      return refuse("has an invalid startedAt");
    }
    if (!isRecord(target) || !isText(target.kind) || !isText(target.label)) {
      return refuse("has an invalid target");
    }

    if (
      !Array.isArray(parsed.datasets) ||
      !isRecord(parsed.config) ||
      !Array.isArray(parsed.metrics)
    ) {
      return refuse("lacks a field results format v1 requires");
    }

    const datasets: unknown[] = parsed.datasets;
    const scales = new Set(
      datasets.map((d) => (isRecord(d) ? d.scale : undefined)),
    );

    if (
      [...scales].some(
        (s) =>
          s !== undefined && !(typeof s === "number" && s > 0 && s < Infinity),
      )
    ) {
      refuse("has an invalid dataset scale");
    }

    const [scale] = scales;
    const entry: Omit<HistoryFile, "path"> = {
      suite,
      schemaVersion: RESULTS_SCHEMA_VERSION,
      bytes: bytes.length,
      startedAt,
      target: { kind: target.kind, label: target.label },
      ...(scales.size === 1 && typeof scale === "number" ? { scale } : {}),
      environment: {
        cpuModel: env.cpuModel,
        cpuCount: env.cpuCount,
        ...(env.runner === undefined ? {} : { runner: env.runner }),
      },
    };

    return { source, entry };
  });
}

function summarize(
  status: RecordSummary["status"],
  run: HistoryRun,
  index: HistoryIndex,
): RecordSummary {
  const storeBytes = index.runs
    .flatMap((entry) => entry.files)
    .reduce((total, file) => total + file.bytes, 0);

  return {
    status,
    run,
    runCount: index.runs.length,
    storeBytes,
    overBudget: storeBytes > STORE_BUDGET_BYTES,
  };
}

function hasCredentialInKeys(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasCredentialInKeys);
  if (!isRecord(value)) return false;

  return Object.entries(value).some(
    ([key, item]) => redactSecrets(key) !== key || hasCredentialInKeys(item),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}
