import { describe, expect, it } from "vitest";

import {
  buildTemporalCliStartCommand,
  buildTsReplayTestSnippet,
  buildTsSdkStartSnippet,
  shellQuote,
} from "./snippets";

describe("snippets", () => {
  it("quotes POSIX strings safely including embedded single quotes", () => {
    expect(shellQuote("o'reilly")).toBe("'o'\\''reilly'");
  });

  it("builds CLI start command with memo and timeouts", () => {
    const cmd = buildTemporalCliStartCommand({
      input: [{ amount: 50, note: "it's ok" }],
      memo: { initiator: "studio" },
      namespace: "prod",
      taskQueue: "orders",
      timeouts: { executionTimeoutSeconds: 3600, runTimeoutSeconds: 600 },
      workflowId: "order-1",
      workflowType: "OrderWorkflow",
    });

    expect(cmd).toContain("temporal workflow start");
    expect(cmd).toContain("--namespace 'prod'");
    expect(cmd).toContain("--memo 'initiator=\"studio\"'");
    expect(cmd).toContain("--execution-timeout 3600s");
    expect(cmd).toContain("--run-timeout 600s");
    expect(cmd).toContain("'\\''");
  });

  it("builds TypeScript SDK start and Vitest replay snippets", () => {
    const tsStart = buildTsSdkStartSnippet({
      input: { id: 1 },
      namespace: "prod",
      taskQueue: "orders",
      timeouts: { runTimeoutSeconds: 120, taskTimeoutSeconds: 30 },
      workflowId: "order-1",
      workflowType: "OrderWorkflow",
    });
    expect(tsStart).toContain('client.workflow.start("OrderWorkflow"');
    expect(tsStart).toContain('"workflowRunTimeout": "120s"');
    expect(tsStart).toContain('"workflowTaskTimeout": "30s"');

    const tsStartNoTaskTimeout = buildTsSdkStartSnippet({
      input: { id: 1 },
      namespace: "prod",
      taskQueue: "orders",
      timeouts: { runTimeoutSeconds: 120 },
      workflowId: "order-1",
      workflowType: "OrderWorkflow",
    });
    expect(tsStartNoTaskTimeout).not.toContain("workflowTaskTimeout");

    const replay = buildTsReplayTestSnippet({
      runId: "12345678-aaaa-bbbb-cccc-1234567890ab",
      workflowId: "order-1",
      workflowType: "OrderWorkflow",
    });
    expect(replay).toContain('import { createRequire } from "node:module";');
    expect(replay).toContain(
      'createRequire(import.meta.url).resolve("./workflows")',
    );
    expect(replay).toContain("Worker.runReplayHistory");
    expect(replay).toContain("order-1-12345678.history.json");
  });
});
