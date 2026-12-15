import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { REDACTED } from "./redact";
import { createSampleResults } from "./sample-results";
import { toFileTimestamp, writeResults } from "./write-results";

describe("writeResults", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "studio-bench-test-"));
  });

  afterEach(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  it("writes <suite>-<UTC timestamp>.json that reads back as the same results", async () => {
    const results = createSampleResults();
    const filePath = await writeResults(results, { directory, secrets: [] });

    expect(path.basename(filePath)).toBe("data-20261215T213014Z.json");
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual(results);
  });

  it("redacts credentials that reached labels or details", async () => {
    const sample = createSampleResults();
    const filePath = await writeResults(
      {
        ...sample,
        target: {
          kind: "local",
          label:
            "PostgreSQL at postgres://bench:pa55word@10.0.0.5/studio_bench",
        },
        metrics: [
          {
            ...sample.metrics[0]!,
            details: { error: "auth failed for pa55word", password: "x" },
          },
        ],
      },
      { directory, secrets: ["pa55word"] },
    );
    const written = await readFile(filePath, "utf8");

    expect(written).not.toContain("pa55word");
    expect(JSON.parse(written)).toMatchObject({
      target: {
        label: `PostgreSQL at postgres://${REDACTED}@10.0.0.5/studio_bench`,
      },
      metrics: [
        {
          details: {
            error: `auth failed for ${REDACTED}`,
            password: REDACTED,
          },
        },
      ],
    });
  });

  it("writes nothing when the results do not match the format", async () => {
    await expect(
      writeResults(
        { ...createSampleResults(), metrics: [] as never, suite: "x" as never },
        { directory, secrets: [] },
      ),
    ).rejects.toThrow(/do not match the results format/);
    expect(await readdir(directory)).toEqual([]);
  });

  it("never overwrites an earlier results file", async () => {
    const results = createSampleResults();
    await writeResults(results, { directory, secrets: [] });

    await expect(
      writeResults(results, { directory, secrets: [] }),
    ).rejects.toThrow(/EEXIST/);
  });
});

describe("toFileTimestamp", () => {
  it("drops separators and milliseconds", () => {
    expect(toFileTimestamp("2026-12-15T21:30:14.530Z")).toBe(
      "20261215T213014Z",
    );
    expect(toFileTimestamp("2026-12-15T21:30:14Z")).toBe("20261215T213014Z");
  });
});
