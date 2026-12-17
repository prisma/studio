import { describe, expect, it } from "vitest";

import type { Executor } from "../../data/executor";
import type { Query } from "../../data/query";
import { createInProcessBff } from "./bff-transport";

const query = {
  sql: 'select "id", "body" from "public"."large_values" limit $1',
  parameters: [25],
} as unknown as Query<unknown>;

describe("createInProcessBff", () => {
  it("sends the query through Studio's BFF client and records what the browser would receive", async () => {
    const rows = [
      { id: 1, body: "é".repeat(10) },
      { id: 2, body: null },
    ];
    const seen: Array<{ schema: string | undefined }> = [];
    const server: Executor = {
      execute: (_query, options) => {
        seen.push({ schema: options?.schema });
        return Promise.resolve([null, rows] as never);
      },
    };
    const bff = createInProcessBff(server);

    const [error, result] = await bff.executor.execute(query, {
      schema: "public",
    });

    expect(error).toBeNull();
    expect(result).toEqual(rows);
    expect(seen).toEqual([{ schema: "public" }]);

    const [request] = bff.takeRequests();
    expect(request).toMatchObject({
      sql: query.sql,
      parameters: [25],
      rows: 2,
      // UTF-8 bytes of [null,rows]: "é" takes two bytes.
      responseBytes: Buffer.byteLength(JSON.stringify([null, rows]), "utf8"),
    });
    expect(request?.responseBytes).toBe(
      JSON.stringify([null, rows]).length + 10,
    );
    expect(bff.takeRequests()).toEqual([]);
  });

  it("returns the server's error to Studio and records it", async () => {
    const server: Executor = {
      execute: () =>
        Promise.resolve([
          new Error("canceling statement due to statement timeout"),
        ]),
    };
    const bff = createInProcessBff(server);

    const [error] = await bff.executor.execute(query);

    expect(error?.message).toBe("canceling statement due to statement timeout");
    expect(bff.takeRequests()).toEqual([
      expect.objectContaining({
        rows: 0,
        error: "canceling statement due to statement timeout",
      }),
    ]);
  });

  it("keeps one entry per request, in order", async () => {
    const server: Executor = {
      execute: () => Promise.resolve([null, [{ n: 1 }]] as never),
    };
    const bff = createInProcessBff(server);

    await bff.executor.execute(query);
    await bff.executor.execute({ ...query, sql: "select 1" } as Query<unknown>);

    expect(bff.takeRequests().map((request) => request.sql)).toEqual([
      query.sql,
      "select 1",
    ]);
  });

  it("stops waiting when Studio aborts, as a browser fetch does, while the server finishes its query", async () => {
    let finishServer = () => {};
    const server: Executor = {
      execute: () =>
        new Promise((resolve) => {
          finishServer = () => resolve([null, [{ id: 1 }]] as never);
        }),
    };
    const bff = createInProcessBff(server);
    const controller = new AbortController();
    const pending = bff.executor.execute(query, {
      abortSignal: controller.signal,
    });

    controller.abort();
    const [error] = await pending;
    expect(error?.name).toBe("AbortError");

    let idle = false;
    const whenIdle = bff.whenIdle().then(() => {
      idle = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(idle).toBe(false);

    finishServer();
    await whenIdle;
    // What the server returned, as for any request, so the deterministic
    // metrics don't depend on whether Studio was still waiting.
    expect(bff.takeRequests()).toMatchObject([
      { sql: query.sql, abandoned: true, rows: 1, responseBytes: 17 },
    ]);
  });
});
