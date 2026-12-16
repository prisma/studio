import { describe, expect, it } from "vitest";

import type { Adapter } from "../../data/adapter";
import type { Executor } from "../../data/executor";
import type { Query } from "../../data/query";
import { createInProcessBff } from "./bff-transport";
import { measureScenario } from "./measure";
import type { QueryScenario } from "./scenarios";

const query = { sql: "select 1", parameters: [] } as unknown as Query<unknown>;

describe("measureScenario", () => {
  it("times only Studio's wait when it gives up, and never overlaps the server's leftover work with the next run", async () => {
    const server = { running: 0, mostAtOnce: 0 };
    const executor: Executor = {
      execute: async () => {
        server.running += 1;
        server.mostAtOnce = Math.max(server.mostAtOnce, server.running);
        await new Promise((resolve) => setTimeout(resolve, 150));
        server.running -= 1;
        return [null, []] as never;
      },
    };
    const bff = createInProcessBff(executor);
    // Like Studio's search, which stops waiting after a fixed time.
    const scenario: QueryScenario = {
      id: "data.search.rows5m",
      scenario: "search",
      dataset: "rows5m",
      database: "main",
      description: "Search that Studio gives up on",
      request: {},
      run: async () => {
        const [error] = await bff.executor.execute(query, {
          abortSignal: AbortSignal.timeout(20),
        });
        return error ? error.name : null;
      },
    };

    const metrics = await measureScenario(
      scenario,
      {
        adapter: {} as Adapter,
        bff,
        connectionString: "postgres://127.0.0.1:1/unused",
        close: () => Promise.resolve(),
      },
      { warmupRuns: 1, measuredRuns: 3 },
    );
    const [timing] = metrics;

    expect(server.mostAtOnce).toBe(1);
    expect(timing!.error).toBe("TimeoutError");
    expect(Math.max(...timing!.samples)).toBeLessThan(120);
    // The server's own time stays measurable after Studio gives up, so a
    // slower query still shows up.
    const serverTime = metrics.find(
      (metric) => metric.id === "data.search.rows5m.server",
    );
    expect(serverTime).toMatchObject({ kind: "timing", unit: "ms" });
    expect(Math.min(...serverTime!.samples)).toBeGreaterThanOrEqual(140);
  });
});
