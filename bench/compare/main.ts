// `pnpm bench:compare`: compares results files with a baseline and prints a
// Markdown summary. It exits 0 when it flags anything, because the CI job
// only reports; it exits 1 only when it can't read or compare the files.

import {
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
  [--markdown <file>] [--json <file>] [--relative ${DEFAULT_TOLERANCE.relative}] [--absolute ${DEFAULT_TOLERANCE.absolute}]`;

export function loadResults(path: string): ResultsFile[] {
  const files = statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => join(path, name))
    : [path];
  return files.map((file) => {
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new Error(`${file}: not valid JSON (${(error as Error).message})`);
    }
    return parseResultsFile(json, file);
  });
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
        markdown: { type: "string" },
        json: { type: "string" },
        relative: { type: "string" },
        absolute: { type: "string" },
      },
      strict: true,
    });
    if (!values.baseline || !values.current) throw new Error(USAGE);
    const tolerance = {
      relative: parseTolerance(values.relative, DEFAULT_TOLERANCE.relative),
      absolute: parseTolerance(values.absolute, DEFAULT_TOLERANCE.absolute),
    };

    const comparison = compareRuns(
      loadResults(values.baseline),
      loadResults(values.current),
      tolerance,
    );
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
