// `pnpm bench:compare`: compares results files with a baseline and prints a
// Markdown summary. It exits 0 when it flags anything, because the CI job
// only reports; it exits 1 only when it can't read or compare the files.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { ATTENTION, compareRuns, DEFAULT_TOLERANCE } from "./compare.ts";
import { describeCounts, renderMarkdown } from "./markdown.ts";
import { parseResultsFile, type ResultsFile } from "./results.ts";

const USAGE = `Usage: pnpm bench:compare --baseline <file|folder> --current <file|folder>
  [--main-run <folder> [--base-commit <sha>]] [--markdown <file>] [--json <file>] [--relative ${DEFAULT_TOLERANCE.relative}] [--absolute ${DEFAULT_TOLERANCE.absolute}]`;

export function loadResults(path: string): ResultsFile[] {
  const files = statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => join(path, name))
    : [path];
  return files.map((file) => parseResultsFile(readJson(file), file));
}

function readJson(file: string): unknown {
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: not valid JSON (${(error as Error).message})`);
  }
}

// The only runs a pull request can't produce: its own are `pull_request` runs,
// and a push to a fork's main is a run of the fork's repository.
const MAIN_RUN = {
  event: "push",
  head_branch: "main",
  conclusion: "success",
  path: ".github/workflows/bench.yml",
  repository: "prisma/studio",
  head_repository: "prisma/studio",
};

/**
 * Reads the browser results of a run on `main`, which the bench workflow
 * downloads for a pull request: `run.json` (the run, from GitHub's API) and
 * `ui.json` (its results), or `reason.txt` when it couldn't. Throws unless
 * they are what they should be.
 */
function loadMainRun(folder: string, baseCommit: string | undefined) {
  const runFile = join(folder, "run.json");
  if (!existsSync(runFile)) {
    const reason = join(folder, "reason.txt");
    throw new Error(
      existsSync(reason)
        ? readFileSync(reason, "utf8").trim()
        : "nothing was downloaded.",
    );
  }
  const run = Object(readJson(runFile)) as Record<string, unknown>;
  for (const [key, expected] of Object.entries(MAIN_RUN)) {
    if (run[key] !== expected) {
      throw new Error(`${runFile}: ${key} must be ${expected}`);
    }
  }
  if (!Number.isSafeInteger(run.id) || Number(run.id) < 1) {
    throw new Error(`${runFile}: id must be a positive whole number`);
  }
  const file = join(folder, "ui.json");
  const results = parseResultsFile(readJson(file), file);
  if (results.suite !== "ui" || !results.environment.ci) {
    throw new Error(`${file}: not the browser benchmark's results from CI`);
  }
  const { commit } = results.studio;
  if (commit !== run.head_sha) {
    throw new Error(`${file}: from ${commit}, not the run's commit`);
  }
  const based =
    baseCommit && baseCommit !== commit
      ? ` (The pull request is based on ${baseCommit.slice(0, 7)}, so differences between the two commits show up here too.)`
      : "";
  return {
    results,
    note: `The ui baseline is main run ${String(run.id)}, commit ${commit.slice(0, 7)}: https://github.com/prisma/studio/actions/runs/${String(run.id)}${based}`,
  };
}

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: Record<string, string | undefined>;
}

export function main(argv: string[], io: Io): number {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        baseline: { type: "string" },
        current: { type: "string" },
        "main-run": { type: "string" },
        "base-commit": { type: "string" },
        markdown: { type: "string" },
        json: { type: "string" },
        relative: { type: "string" },
        absolute: { type: "string" },
      },
      strict: true,
    });
    if (!values.baseline || !values.current) throw new Error(USAGE);
    const { relative, absolute } = values;
    const tolerance = {
      relative: parseTolerance(relative, DEFAULT_TOLERANCE.relative),
      absolute: parseTolerance(absolute, DEFAULT_TOLERANCE.absolute),
    };

    let baselines = loadResults(values.baseline);
    const notes: string[] = [];
    if (values["main-run"]) {
      // The files come from another run, so a missing or damaged one only
      // costs the comparison: the suite is then reported as new.
      baselines = baselines.filter((file) => file.suite !== "ui");
      try {
        const main = loadMainRun(values["main-run"], values["base-commit"]);
        baselines.push(main.results);
        notes.push(main.note);
      } catch (error) {
        notes.push(
          `No main run to compare the ui suite with: ${(error as Error).message}`,
        );
      }
    }
    const comparison = compareRuns(
      baselines,
      loadResults(values.current),
      // Without either option, some metrics have a tolerance of their own.
      (relative ?? absolute) === undefined ? undefined : tolerance,
    );
    comparison.notes.unshift(...notes);
    if (comparison.suites.length === 0) {
      throw new Error(`No results files in ${values.current}.`);
    }
    const markdown = renderMarkdown(comparison);
    if (values.markdown) write(values.markdown, markdown);
    if (values.json)
      write(values.json, `${JSON.stringify(comparison, null, 2)}\n`);

    io.stdout(markdown);
    const { counts } = comparison;
    const flagged = ATTENTION.filter((status) => counts[status] > 0);
    if (io.env.GITHUB_ACTIONS === "true" && flagged.length > 0) {
      io.stdout(
        `::warning title=Benchmark::${describeCounts(counts, flagged)} against the baseline. See the job summary.\n`,
      );
    }
    return 0;
  } catch (error) {
    // One line, so text from a results file can't start a line of its own.
    const message = (error as Error).message.replace(/[\r\n]+/g, " ");
    io.stderr(`bench:compare: ${message}\n`);
    return 1;
  }
}

function parseTolerance(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Tolerance "${value}" must be a number of 0 or more.`);
  }
  return parsed;
}

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
