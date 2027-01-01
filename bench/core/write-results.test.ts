import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REDACTED } from "./redact";
import { SAMPLE_CREDENTIALS } from "./sample-credentials";
import { createSampleResults } from "./sample-results";
import { toFileTimestamp, writeResults } from "./write-results";

describe("writeResults", () => {
  let directory: string;

  beforeEach(async () => {
    // Only the variables a test sets, not this machine's.
    for (const name of Object.keys(process.env)) vi.stubEnv(name, undefined);
    directory = await mkdtemp(path.join(os.tmpdir(), "studio-bench-test-"));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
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

  it("never overwrites an earlier results file from the same second", async () => {
    const results = createSampleResults();
    const first = await writeResults(results, { directory, secrets: [] });
    const second = await writeResults(
      { ...results, startedAt: "2026-12-15T21:30:14.990Z" },
      { directory, secrets: [] },
    );
    const third = await writeResults(results, { directory, secrets: [] });

    expect([first, second, third].map((file) => path.basename(file))).toEqual([
      "data-20261215T213014Z.json",
      "data-20261215T213014Z-2.json",
      "data-20261215T213014Z-3.json",
    ]);
    expect(
      JSON.parse(await readFile(first, "utf8")) as { startedAt: string },
    ).toMatchObject({ startedAt: "2026-12-15T21:30:14.530Z" });
  });

  it("refuses to write when a known secret survives redaction, for example as a key", async () => {
    const secret = "Xq9-long-enough-secret";
    const sample = createSampleResults();

    await expect(
      writeResults(
        {
          ...sample,
          metrics: [{ ...sample.metrics[0]!, details: { [secret]: 1 } }],
        },
        { directory, secrets: [secret] },
      ),
    ).rejects.toThrow(/still contains a credential/);
    expect(await readdir(directory)).toEqual([]);
  });

  describe.each([
    ...Object.entries(SAMPLE_CREDENTIALS),
    ["an environment variable's value", "abc123-long-value"],
  ])("with %s", (_, credential) => {
    beforeEach(() => {
      vi.stubEnv("SERVICE_TOKEN", "abc123-long-value");
    });

    it("redacts it in labels and errors", async () => {
      const sample = createSampleResults();
      const filePath = await writeResults(
        {
          ...sample,
          target: { kind: "local", label: `PostgreSQL ${credential}` },
          metrics: [{ ...sample.metrics[0]!, error: `bad ${credential}` }],
        },
        { directory, secrets: [] },
      );
      const written = await readFile(filePath, "utf8");

      expect(written).not.toContain(credential);
      expect(JSON.parse(written)).toMatchObject({
        target: { label: `PostgreSQL ${REDACTED}` },
        metrics: [{ error: `bad ${REDACTED}` }],
      });
    });

    it("refuses to write it as a key", async () => {
      const sample = createSampleResults();

      await expect(
        writeResults(
          {
            ...sample,
            metrics: [{ ...sample.metrics[0]!, details: { [credential]: 1 } }],
          },
          { directory, secrets: [] },
        ),
      ).rejects.toThrow(/still contains a credential/);
      expect(await readdir(directory)).toEqual([]);
    });
  });

  it("keeps a known secret out of the error when the results do not match the format", async () => {
    const secret = "Xq9-long-enough-secret";
    const sample = createSampleResults();
    const error = await writeResults(
      {
        ...sample,
        environment: { ...sample.environment, [secret]: "1" },
      } as never,
      { directory, secrets: [secret] },
    ).catch((caught: unknown) => caught);

    expect(String(error)).toMatch(/do not match the results format/);
    expect(String(error)).not.toContain(secret);
    expect(await readdir(directory)).toEqual([]);
  });

  it("also finds a known secret that JSON escapes, such as one with a quote", async () => {
    const secret = 'Long-pa"ssword-123';
    const sample = createSampleResults();

    await expect(
      writeResults(
        {
          ...sample,
          metrics: [{ ...sample.metrics[0]!, details: { [secret]: 1 } }],
        },
        { directory, secrets: [secret] },
      ),
    ).rejects.toThrow(/still contains a credential/);
    expect(await readdir(directory)).toEqual([]);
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
