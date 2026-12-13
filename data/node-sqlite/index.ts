import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type { Executor } from "../executor";
import type { Query } from "../query";

// node:sqlite throws ERR_OUT_OF_RANGE when a returned INTEGER exceeds the
// 64-bit float's safe range, which made any row holding such a value
// unreadable even though the write had already committed. Reading integers
// as bigints and converting them per value keeps the read alive: in-range
// integers become numbers, out-of-range integers become exact strings.
function normalizeInteger(row: Record<string, unknown>) {
  for (const column in row) {
    const value = row[column];

    if (typeof value !== "bigint") {
      continue;
    }

    row[column] =
      value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER
        ? Number(value)
        : value.toString();
  }
}

export function createNodeSQLiteExecutor(database: DatabaseSync): Executor {
  function executeQuery(query: Query<unknown>) {
    const { parameters, sql, transformations } = query;
    const statement = database.prepare(sql);

    statement.setReadBigInts(true);

    const rows = statement.all(...(parameters as SQLInputValue[]));

    for (const row of rows) {
      normalizeInteger(row);
    }

    if (!transformations || Object.keys(transformations).length === 0) {
      return rows;
    }

    const typedTransformations = transformations as Record<
      string,
      "json-parse" | undefined
    >;

    for (const row of rows) {
      for (const column in typedTransformations) {
        const transformation = typedTransformations[column];
        const value = row[column];

        if (transformation === "json-parse") {
          if (typeof value === "string") {
            try {
              row[column] = JSON.parse(value) as never;
            } catch (error) {
              console.error(
                `Failed to JSON.parse column "${column}" with value: ${value}`,
                error,
              );
            }
          }

          continue;
        }

        transformation satisfies undefined;
      }
    }

    return rows;
  }

  return {
    execute: (query) => {
      try {
        return Promise.resolve([null, executeQuery(query)]) as never;
      } catch (error: unknown) {
        return Promise.resolve([error as Error]);
      }
    },

    executeTransaction: (queries) => {
      try {
        database.exec("BEGIN");
        const results = queries.map((query) => executeQuery(query));
        database.exec("COMMIT");

        return Promise.resolve([null, results]) as never;
      } catch (error: unknown) {
        try {
          database.exec("ROLLBACK");
        } catch {
          // no-op
        }

        return Promise.resolve([error as Error]);
      }
    },
  };
}
