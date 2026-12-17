// Records one CI run in the benchmark history. The record job in
// .github/workflows/bench.yml runs it with plain Node and no dependencies;
// see "Benchmark history" in Architecture/benchmark.md.

import { parseArgs } from "node:util";

import { HistoryError, recordRun, STORE_BUDGET_BYTES } from "./store.ts";

const FLAGS = [
  "store",
  "results",
  "repository",
  "run-id",
  "run-attempt",
  "commit",
  "committed-at",
  "branch",
  "event",
  "result",
] as const;

function main(): void {
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(FLAGS.map((flag) => [flag, { type: "string" }])),
      outcome: { type: "string", multiple: true },
    } as Record<string, { type: "string"; multiple?: boolean }>,
  });
  const flag = (name: (typeof FLAGS)[number]): string => {
    const value = values[name];
    if (typeof value !== "string" || value === "") {
      throw new HistoryError(`--${name} is required.`);
    }
    return value;
  };
  const outcomes = Object.fromEntries(
    ((values.outcome as string[] | undefined) ?? []).map((pair) => {
      const [step = "", ...rest] = pair.split("=");
      return [step, rest.join("=")];
    }),
  );

  const summary = recordRun({
    store: flag("store"),
    results: values.results as string | undefined,
    context: {
      repository: flag("repository"),
      runId: flag("run-id"),
      runAttempt: flag("run-attempt"),
      commit: flag("commit"),
      committedAt: flag("committed-at"),
      branch: flag("branch"),
      event: flag("event"),
      result: flag("result"),
      outcomes,
      recordedAt: new Date(),
    },
  });
  const { run } = summary;
  const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(2)} MB`;
  const runBytes = run.files.reduce((total, file) => total + file.bytes, 0);

  console.log(
    summary.status === "already-recorded"
      ? `Run ${run.id} is already in the history; nothing changed.`
      : `Recorded run ${run.id} (commit ${run.commit.slice(0, 7)}, ${run.event}, ${run.result}) with ${run.files.length} results files, ${mb(runBytes)}.`,
  );
  console.log(
    `The history lists ${summary.runCount} runs and ${mb(summary.storeBytes)} of results files (budget ${mb(STORE_BUDGET_BYTES)}).`,
  );

  if (summary.overBudget) {
    console.log(
      `::warning::The benchmark history is over its size budget. Prune it as "Benchmark history" in Architecture/benchmark.md describes.`,
    );
  }
}

try {
  main();
} catch (error) {
  // One line after a fixed prefix, so nothing can start a workflow command.
  // Other errors could quote a file, so only their code is printed.
  const code = String((error as { code?: unknown }).code ?? "");
  const message =
    error instanceof HistoryError
      ? error.message
      : code.startsWith("ERR_PARSE_ARGS")
        ? `${(error as Error).message.split("\n")[0]}.`
        : `Recording failed (${/^[A-Z0-9_]+$/.test(code) ? code : "unexpected error"}); the store may be partly written, so don't commit it.`;
  process.stderr.write(`bench-history: ${message.replace(/\s+/g, " ")}\n`);
  process.exitCode = 1;
}
