import type { TemporalExecutionTimeouts } from "./types";

/** Wraps a string in POSIX single quotes, escaping internal single quotes safely. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function normalizeArgsArray(input: unknown): unknown[] {
  if (input === undefined) return [];
  return Array.isArray(input) ? input : [input];
}

export function buildTemporalCliStartCommand(args: {
  input?: unknown;
  memo?: Record<string, unknown>;
  namespace: string;
  taskQueue: string;
  timeouts?: TemporalExecutionTimeouts;
  workflowId: string;
  workflowType: string;
}): string {
  const parts = [
    "temporal workflow start",
    `--namespace ${shellQuote(args.namespace)}`,
    `--type ${shellQuote(args.workflowType)}`,
    `--task-queue ${shellQuote(args.taskQueue)}`,
    `--workflow-id ${shellQuote(args.workflowId)}`,
  ];

  for (const item of normalizeArgsArray(args.input)) {
    parts.push(`--input ${shellQuote(JSON.stringify(item))}`);
  }

  if (args.memo) {
    for (const [k, v] of Object.entries(args.memo)) {
      parts.push(`--memo ${shellQuote(`${k}=${JSON.stringify(v)}`)}`);
    }
  }

  if (args.timeouts?.executionTimeoutSeconds) {
    parts.push(`--execution-timeout ${args.timeouts.executionTimeoutSeconds}s`);
  }
  if (args.timeouts?.runTimeoutSeconds) {
    parts.push(`--run-timeout ${args.timeouts.runTimeoutSeconds}s`);
  }
  if (args.timeouts?.taskTimeoutSeconds) {
    parts.push(`--task-timeout ${args.timeouts.taskTimeoutSeconds}s`);
  }

  return parts.join(" \\\n  ");
}

export function buildTsSdkStartSnippet(args: {
  input?: unknown;
  memo?: Record<string, unknown>;
  namespace: string;
  taskQueue: string;
  timeouts?: TemporalExecutionTimeouts;
  workflowId: string;
  workflowType: string;
}): string {
  const callArgs = normalizeArgsArray(args.input);
  const options: Record<string, unknown> = {
    args: callArgs,
    taskQueue: args.taskQueue,
    workflowId: args.workflowId,
    ...(args.memo && Object.keys(args.memo).length > 0
      ? { memo: args.memo }
      : {}),
    ...(args.timeouts?.executionTimeoutSeconds
      ? {
          workflowExecutionTimeout: `${args.timeouts.executionTimeoutSeconds}s`,
        }
      : {}),
    ...(args.timeouts?.runTimeoutSeconds
      ? { workflowRunTimeout: `${args.timeouts.runTimeoutSeconds}s` }
      : {}),
    ...(args.timeouts?.taskTimeoutSeconds
      ? { workflowTaskTimeout: `${args.timeouts.taskTimeoutSeconds}s` }
      : {}),
  };

  return [
    `import { Client, Connection } from "@temporalio/client";`,
    ``,
    `const connection = await Connection.connect();`,
    `const client = new Client({ connection, namespace: ${JSON.stringify(args.namespace)} });`,
    ``,
    `const handle = await client.workflow.start(${JSON.stringify(args.workflowType)}, ${JSON.stringify(options, null, 2)});`,
    `console.log("Started workflow", handle.workflowId, handle.firstExecutionRunId);`,
  ].join("\n");
}

export function buildTsReplayTestSnippet(args: {
  runId: string;
  workflowId: string;
  workflowType: string;
}): string {
  const filename = `${args.workflowId}-${args.runId.slice(0, 8)}.history.json`;
  return [
    `import { readFile } from "node:fs/promises";`,
    `import { createRequire } from "node:module";`,
    `import { Worker } from "@temporalio/worker";`,
    `import { describe, it } from "vitest";`,
    ``,
    `describe(${JSON.stringify(`Replay ${args.workflowType}`)}, () => {`,
    `  it(${JSON.stringify(`replays ${args.workflowId} without non-determinism`)}, async () => {`,
    `    const history = JSON.parse(await readFile(${JSON.stringify(`./${filename}`)}, "utf8"));`,
    `    await Worker.runReplayHistory(`,
    `      { workflowsPath: createRequire(import.meta.url).resolve("./workflows") },`,
    `      history,`,
    `    );`,
    `  });`,
    `});`,
  ].join("\n");
}
