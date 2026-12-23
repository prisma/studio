import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { BenchResults } from "./format";
import { assertNoKnownSecrets, redactDeep, redactSecrets } from "./redact";
import { validateResults } from "./validate";

/** Default folder for results files, relative to the repository root. */
export const RESULTS_DIRECTORY = "bench-results";

/**
 * Redacts, validates and writes one results file to
 * `<directory>/<suite>-<UTC timestamp>.json`, or `...-2.json` and so on when
 * a run of the same second already wrote that name: it never overwrites a
 * file. Throws, and writes nothing, when the results do not match the schema
 * or still contain a credential that `assertNoKnownSecrets` finds.
 */
export async function writeResults(
  results: BenchResults,
  options: { directory: string; secrets: readonly string[] },
): Promise<string> {
  const redacted = redactDeep(results, options.secrets);
  const validation = validateResults(redacted);

  if (!validation.valid) {
    throw new Error(
      `Results do not match the results format:\n${redactSecrets(validation.errors.join("\n"), options.secrets)}`,
    );
  }

  const json = `${JSON.stringify(redacted, null, 2)}\n`;
  assertNoKnownSecrets(json, options.secrets);

  const baseName = `${results.suite}-${toFileTimestamp(results.startedAt)}`;

  await mkdir(options.directory, { recursive: true });

  for (let attempt = 1; attempt <= MAX_SAME_SECOND_FILES; attempt += 1) {
    const filePath = path.join(
      options.directory,
      attempt === 1 ? `${baseName}.json` : `${baseName}-${attempt}.json`,
    );

    try {
      await writeFile(filePath, json, { flag: "wx" });
      return filePath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
    }
  }

  throw new Error(
    `${options.directory} already holds ${MAX_SAME_SECOND_FILES} results files named ${baseName}`,
  );
}

const MAX_SAME_SECOND_FILES = 100;

/** `2026-12-15T21:30:14.530Z` becomes `20261215T213014Z`. */
export function toFileTimestamp(isoTimestamp: string): string {
  return isoTimestamp.replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
}
