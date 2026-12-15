import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { BenchResults } from "./format";
import { assertNoKnownSecrets, redactDeep } from "./redact";
import { validateResults } from "./validate";

/** Default folder for results files, relative to the repository root. */
export const RESULTS_DIRECTORY = "bench-results";

/**
 * Redacts, validates and writes one results file to
 * `<directory>/<suite>-<UTC timestamp>.json`. Throws, and writes nothing,
 * when the results do not match the schema or still contain a known secret.
 */
export async function writeResults(
  results: BenchResults,
  options: { directory: string; secrets: readonly string[] },
): Promise<string> {
  const redacted = redactDeep(results, options.secrets);
  const validation = validateResults(redacted);

  if (!validation.valid) {
    throw new Error(
      `Results do not match the results format:\n${validation.errors.join("\n")}`,
    );
  }

  const json = `${JSON.stringify(redacted, null, 2)}\n`;
  assertNoKnownSecrets(json, options.secrets);

  const fileName = `${results.suite}-${toFileTimestamp(results.startedAt)}.json`;
  const filePath = path.join(options.directory, fileName);

  await mkdir(options.directory, { recursive: true });
  await writeFile(filePath, json, { flag: "wx" });

  return filePath;
}

/** `2026-12-15T21:30:14.530Z` becomes `20261215T213014Z`. */
export function toFileTimestamp(isoTimestamp: string): string {
  return isoTimestamp.replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
}
