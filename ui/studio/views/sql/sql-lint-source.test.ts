import { describe, expect, it, vi } from "vitest";

import type {
  AdapterSqlLintDetails,
  AdapterSqlLintOptions,
  AdapterSqlLintResult,
} from "../../../../data/adapter";
import type { Either } from "../../../../data/type-utils";
import { createSqlLintSource } from "./sql-lint-source";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createView(sql: string) {
  return {
    state: {
      doc: {
        length: sql.length,
        toString() {
          return sql;
        },
      },
    },
  } as const;
}

type LintSqlRunner = (
  details: AdapterSqlLintDetails,
  options: AdapterSqlLintOptions,
) => Promise<Either<Error, AdapterSqlLintResult>>;

describe("sql-lint-source", () => {
  it("skips linting for empty SQL input", async () => {
    const lintSql = vi
      .fn<LintSqlRunner>()
      .mockResolvedValue([null, { diagnostics: [] }]);
    const { source } = createSqlLintSource({ lintSql });

    expect(await source(createView("   ") as never)).toEqual([]);
    expect(lintSql).not.toHaveBeenCalled();
  });

  it("clamps diagnostics to editor bounds", async () => {
    const lintSql = vi.fn<LintSqlRunner>().mockResolvedValue([
      null,
      {
        diagnostics: [
          {
            from: 999,
            message: "oops",
            severity: "error",
            to: 1000,
          },
        ],
      },
    ]);
    const { source } = createSqlLintSource({ lintSql });

    expect(await source(createView("select 1") as never)).toEqual([
      {
        from: 7,
        message: "oops",
        severity: "error",
        to: 8,
      },
    ]);
  });

  it("passes selected schema context to lint requests", async () => {
    const lintSql = vi.fn<LintSqlRunner>().mockResolvedValue([
      null,
      {
        diagnostics: [],
        schemaVersion: "schema-v1",
      },
    ]);
    const { source } = createSqlLintSource({
      lintSql,
      schema: "test_app",
      schemaVersion: "schema-v1",
    });

    await expect(
      source(createView("select * from order_items") as never),
    ).resolves.toEqual([]);

    expect(lintSql).toHaveBeenCalledWith(
      {
        schema: "test_app",
        schemaVersion: "schema-v1",
        sql: "select * from order_items",
      },
      expect.objectContaining({
        abortSignal: expect.any(AbortSignal) as AbortSignal,
      }),
    );
  });

  it("keeps only one active lint request and drops stale responses", async () => {
    const first = createDeferred<[null, { diagnostics: [] }]>();
    const second = createDeferred<[null, { diagnostics: [] }]>();
    const lintSql = vi
      .fn<LintSqlRunner>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { source } = createSqlLintSource({
      lintSql,
      schemaVersion: "schema-v1",
    });

    const firstPromise = source(createView("select * from users") as never);
    const secondPromise = source(
      createView("select * from organizations") as never,
    );

    const firstCall = lintSql.mock.calls[0];
    const secondCall = lintSql.mock.calls[1];

    if (!firstCall?.[1]?.abortSignal || !secondCall?.[1]?.abortSignal) {
      throw new Error("Expected lintSql to receive abort signals");
    }

    const firstCallAbortSignal = firstCall[1].abortSignal;
    const secondCallAbortSignal = secondCall[1].abortSignal;
    expect(firstCallAbortSignal.aborted).toBe(true);
    expect(secondCallAbortSignal.aborted).toBe(false);

    first.resolve([null, { diagnostics: [] }]);
    second.resolve([null, { diagnostics: [] }]);

    await expect(firstPromise).resolves.toEqual([]);
    await expect(secondPromise).resolves.toEqual([]);
  });

  it("converts lint transport errors into warning diagnostics", async () => {
    const lintSql = vi
      .fn<LintSqlRunner>()
      .mockResolvedValue([new Error("lint unavailable")]);
    const { source } = createSqlLintSource({ lintSql });

    await expect(source(createView("select 1") as never)).resolves.toEqual([
      {
        from: 0,
        message: "lint unavailable",
        severity: "warning",
        source: "studio",
        to: 1,
      },
    ]);
  });

  describe("diagnostic ranges", () => {
    async function lintWith(
      sql: string,
      diagnostic: { from: number; to: number },
    ) {
      const lintSql = vi.fn<LintSqlRunner>().mockResolvedValue([
        null,
        {
          diagnostics: [
            { ...diagnostic, message: "oops", severity: "error" as const },
          ],
        },
      ]);
      const { source } = createSqlLintSource({ lintSql });
      const [result] = await source(createView(sql) as never);

      return { from: result!.from, to: result!.to };
    }

    it("keeps a point at the end of the text", async () => {
      await expect(
        lintWith("select * from", { from: 13, to: 13 }),
      ).resolves.toEqual({ from: 13, to: 13 });
    });

    it("keeps a point between two characters", async () => {
      await expect(
        lintWith("select * from; select 1", { from: 13, to: 13 }),
      ).resolves.toEqual({ from: 13, to: 13 });
    });

    it("moves a point past the end back to the end", async () => {
      await expect(lintWith("select", { from: 40, to: 40 })).resolves.toEqual({
        from: 6,
        to: 6,
      });
    });

    it("keeps a range at least one character wide", async () => {
      await expect(lintWith("select", { from: 2, to: 1 })).resolves.toEqual({
        from: 2,
        to: 3,
      });
    });

    it.each([
      ["not numbers", Number.NaN, Number.NaN, { from: 0, to: 0 }],
      ["infinite", -Infinity, Infinity, { from: 0, to: 0 }],
      ["fractional", 1.5, 3.7, { from: 1, to: 3 }],
    ])(
      "keeps offsets that are %s inside the text",
      async (_name, from, to, range) => {
        await expect(lintWith("select", { from, to })).resolves.toEqual(range);
      },
    );
  });
});
