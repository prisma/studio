import { describe, expect, it } from "vitest";

import { type ExplainOutput, summarizePlans } from "./explain";

const pageQueryPlan: ExplainOutput = {
  "Planning Time": 0.4,
  "Execution Time": 812.5,
  Plan: {
    "Node Type": "Limit",
    "Shared Hit Blocks": 30_000,
    "Shared Read Blocks": 12_000,
    "Temp Read Blocks": 5,
    "Temp Written Blocks": 7,
    Plans: [
      {
        // PostgreSQL reports each node's buffers including its children's,
        // so these are already part of the top node's counts.
        "Node Type": "Nested Loop",
        "Shared Hit Blocks": 30_000,
        "Shared Read Blocks": 12_000,
        Plans: [
          {
            "Node Type": "Aggregate",
            "Shared Hit Blocks": 20_000,
            "Shared Read Blocks": 6_000,
            Plans: [
              {
                "Node Type": "Seq Scan",
                "Shared Hit Blocks": 20_000,
                "Shared Read Blocks": 6_000,
              },
            ],
          },
          {
            "Node Type": "Sort",
            "Shared Hit Blocks": 10_000,
            "Shared Read Blocks": 6_000,
            "Temp Read Blocks": 5,
            "Temp Written Blocks": 7,
            Plans: [
              {
                "Node Type": "Gather",
                "Shared Hit Blocks": 10_000,
                "Shared Read Blocks": 6_000,
                Plans: [
                  {
                    "Node Type": "Seq Scan",
                    "Shared Hit Blocks": 10_000,
                    "Shared Read Blocks": 6_000,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  Serialization: {
    "Output Volume": 3_710,
    "Shared Hit Blocks": 552,
    "Shared Read Blocks": 8,
  },
};

describe("summarizePlans", () => {
  it("collects node types from the whole tree, sorted and unique", () => {
    expect(summarizePlans([pageQueryPlan]).planNodeTypes).toEqual([
      "Aggregate",
      "Gather",
      "Limit",
      "Nested Loop",
      "Seq Scan",
      "Sort",
    ]);
  });

  it("counts buffers at the top node plus serialization, never children twice", () => {
    expect(summarizePlans([pageQueryPlan])).toMatchObject({
      sharedHitBlocks: 30_552,
      sharedReadBlocks: 12_008,
      sharedBlocks: 42_560,
      tempReadBlocks: 5,
      tempWrittenBlocks: 7,
      planningTimeMs: 0.4,
      executionTimeMs: 812.5,
      serializedKb: 3_710,
    });
  });

  it("adds up every query of a scenario", () => {
    const timezonePlan: ExplainOutput = {
      "Planning Time": 0.1,
      "Execution Time": 0.2,
      Plan: { "Node Type": "Result", "Shared Hit Blocks": 3 },
    };
    const summary = summarizePlans([pageQueryPlan, timezonePlan]);

    expect(summary.sharedBlocks).toBe(42_563);
    expect(summary.planNodeTypes).toContain("Result");
    expect(summary.executionTimeMs).toBeCloseTo(812.7);
  });

  it("leaves out the serialized size when the server did not report it", () => {
    expect(
      summarizePlans([{ Plan: { "Node Type": "Result" } }]).serializedKb,
    ).toBeUndefined();
  });
});
