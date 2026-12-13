import type { ReservedSql, Sql } from "postgres";

import { AbortError, type Executor, getAbortResult } from "../executor";
import { createPostgresSearchPath } from "../postgres-core/search-path";
import {
  createLintDiagnosticsFromPostgresError,
  SQL_LINT_EXPLAIN_PREFIX,
  validateSqlForLint,
} from "../postgres-core/sql-lint";
import { getCancelQuery, getPIDQuery } from "../postgres-core/utility";
import type { Query, QueryResult } from "../query";

export {
  createPostgresJSConnectionConfig,
  type PostgresJSConnectionConfig,
  type PostgresJSConnectionConfigDependencies,
  type PostgresJSSslOptions,
} from "./connection-options";

const SQL_LINT_STATEMENT_TIMEOUT = "1000ms";
const SQL_LINT_LOCK_TIMEOUT = "100ms";
const SQL_LINT_IDLE_IN_TRANSACTION_TIMEOUT = "1000ms";
const POSTGRES_DATE_OID = 1082;
const POSTGRES_DATE_ARRAY_OID = 1182;
const POSTGRES_TIMESTAMP_OID = 1114;
const POSTGRES_TIMESTAMP_ARRAY_OID = 1115;
const POSTGRES_TIMESTAMPTZ_OID = 1184;
const TEMPORAL_TYPE_OIDS = [
  POSTGRES_DATE_OID,
  POSTGRES_TIMESTAMP_OID,
  POSTGRES_TIMESTAMPTZ_OID,
] as const;
const TEXT_PRESERVING_TEMPORAL_HANDLER = Symbol(
  "studio.textPreservingTemporalHandler",
);

type TemporalColumnKind = "date" | "timestamp";

const UNRECOGNIZED_CONFIGURATION_PARAMETER_PATTERN =
  /^unrecognized configuration parameter "(?<parameter>.+)"$/;

/**
 * Rewrites the server's `unrecognized configuration parameter "x"` FATAL
 * error into plain words. postgres.js forwards unknown query parameters of
 * the connection string as runtime configuration parameters, and the server
 * rejects them while establishing the connection — the first query fails
 * even though it is not the query's fault. Only fatal errors are rewritten:
 * the same message surfaces as a regular error when raw SQL executes `SET`
 * on an unknown setting, where the driver message (with its position) is
 * what belongs in the editor.
 */
function explainUnrecognizedConfigurationParameterError(
  error: unknown,
): unknown {
  if (
    !(error instanceof Error) ||
    (error as { severity?: unknown }).severity !== "FATAL"
  ) {
    return error;
  }

  const match = UNRECOGNIZED_CONFIGURATION_PARAMETER_PATTERN.exec(
    error.message,
  );

  if (!match) {
    return error;
  }

  const { parameter } = match.groups as { parameter: string };

  error.message =
    `The PostgreSQL server rejected the connection: unrecognized configuration parameter "${parameter}". ` +
    `"${parameter}" is not a server setting; it most likely comes from the query string of the connection string. ` +
    `Remove it from the connection string.`;

  return error;
}

export function createPostgresJSExecutor(postgresjs: Sql): Executor {
  preserveTemporalText(postgresjs);

  return {
    execute: async (query, options) => {
      const { abortSignal, schema } = options || {};
      const searchPath = createPostgresSearchPath(schema);

      if (!abortSignal) {
        try {
          const result = searchPath
            ? await postgresjs.begin(async (tx) => {
                await setPostgresSearchPath(tx, searchPath);
                return await tx.unsafe(query.sql, query.parameters as never);
              })
            : await postgresjs.unsafe(query.sql, query.parameters as never);

          return [null, normalizeTemporalResult(result as never)];
        } catch (error: unknown) {
          return [
            explainUnrecognizedConfigurationParameterError(error) as Error,
          ];
        }
      }

      if (abortSignal.aborted) {
        return getAbortResult();
      }

      let abortListener: (() => void) | undefined;
      let connection: ReservedSql | undefined;
      let transactionStarted = false;

      try {
        let aborted: () => void;
        const abortionPromise = new Promise<void>(
          (resolve) => (aborted = resolve),
        );

        abortSignal.addEventListener(
          "abort",
          (abortListener = () => aborted()),
        );

        const connectionPromise = postgresjs.reserve();

        const connectionResult = await Promise.race([
          connectionPromise,
          abortionPromise,
        ]);

        if (!connectionResult) {
          void connectionPromise.catch(() => {});

          return getAbortResult();
        }

        connection = connectionResult;

        if (abortSignal.aborted) {
          connection.release();

          return getAbortResult();
        }

        const pidPromise = getConnectionPID(connection);

        const pidResult = await Promise.race([pidPromise, abortionPromise]);

        if (pidResult === undefined) {
          void pidPromise.catch(() => {}).finally(() => connection?.release());

          return getAbortResult();
        }

        if (abortSignal.aborted) {
          connection.release();

          return getAbortResult();
        }

        if (searchPath) {
          await connection.unsafe("BEGIN");
          transactionStarted = true;
          await setPostgresSearchPath(connection, searchPath);
        }

        const queryPromise = connection.unsafe(
          query.sql,
          query.parameters as never,
        );

        const queryResult = await Promise.race([queryPromise, abortionPromise]);

        if (!queryResult) {
          void Promise.allSettled([
            cancelQuery(postgresjs, pidResult!),
            queryPromise,
          ])
            .then(async () => {
              if (transactionStarted) {
                await connection?.unsafe("ROLLBACK").catch(() => undefined);
              }
            })
            .finally(() => connection?.release());

          return getAbortResult();
        }

        if (transactionStarted) {
          await connection.unsafe("COMMIT");
          transactionStarted = false;
        }

        connection.release();

        return [null, normalizeTemporalResult(queryResult as never)];
      } catch (error: unknown) {
        if (transactionStarted) {
          await connection?.unsafe("ROLLBACK").catch(() => undefined);
        }
        connection?.release();

        return [explainUnrecognizedConfigurationParameterError(error) as Error];
      } finally {
        if (abortListener) {
          abortSignal?.removeEventListener("abort", abortListener);
        }
      }
    },

    async executeTransaction(queries, options) {
      const { abortSignal } = options || {};

      if (abortSignal?.aborted) {
        return getAbortResult();
      }

      try {
        const results = await postgresjs.begin(async (tx) => {
          const transactionResults: QueryResult<Query<unknown>>[] = [];

          for (const query of queries) {
            if (abortSignal?.aborted) {
              throw new AbortError();
            }

            const result = await tx.unsafe(
              query.sql,
              query.parameters as never,
            );

            transactionResults.push(result as never);
          }

          return transactionResults;
        });

        return [null, results];
      } catch (error: unknown) {
        return [explainUnrecognizedConfigurationParameterError(error) as Error];
      }
    },

    async lintSql(details, options) {
      const searchPath = createPostgresSearchPath(details.schema);
      const validation = validateSqlForLint(details.sql);

      if (!validation.ok) {
        return [
          null,
          {
            diagnostics: [validation.diagnostic],
            schemaVersion: details.schemaVersion,
          },
        ];
      }

      const executeLint = async (statementSql: string) => {
        await postgresjs.begin(async (tx) => {
          await tx.unsafe(
            `set local statement_timeout = '${SQL_LINT_STATEMENT_TIMEOUT}'`,
          );
          await tx.unsafe(
            `set local lock_timeout = '${SQL_LINT_LOCK_TIMEOUT}'`,
          );
          await tx.unsafe(
            `set local idle_in_transaction_session_timeout = '${SQL_LINT_IDLE_IN_TRANSACTION_TIMEOUT}'`,
          );
          if (searchPath) {
            await setPostgresSearchPath(tx, searchPath);
          }
          await tx.unsafe(`${SQL_LINT_EXPLAIN_PREFIX}${statementSql}`);
        });
      };

      const { abortSignal } = options || {};
      const diagnostics: NonNullable<
        Awaited<ReturnType<NonNullable<Executor["lintSql"]>>>[1]
      >["diagnostics"] = [];

      if (!abortSignal) {
        for (const statement of validation.statements) {
          try {
            await executeLint(statement.statement);
          } catch (error: unknown) {
            diagnostics.push(
              ...createLintDiagnosticsFromPostgresError({
                error,
                positionOffset: statement.from,
                queryPrefixLength: SQL_LINT_EXPLAIN_PREFIX.length,
                sql: statement.statement,
              }),
            );
          }
        }

        return [null, { diagnostics, schemaVersion: details.schemaVersion }];
      }

      if (abortSignal.aborted) {
        return getAbortResult();
      }

      let rejectAbort: (reason?: unknown) => void = () => undefined;
      const abortionPromise = new Promise<never>((_, reject) => {
        rejectAbort = reject;
      });
      const onAbort = () => rejectAbort(new AbortError());
      abortSignal.addEventListener("abort", onAbort);

      try {
        for (const statement of validation.statements) {
          try {
            await Promise.race([
              executeLint(statement.statement),
              abortionPromise,
            ]);
          } catch (error: unknown) {
            if (error instanceof AbortError) {
              return [error];
            }

            diagnostics.push(
              ...createLintDiagnosticsFromPostgresError({
                error,
                positionOffset: statement.from,
                queryPrefixLength: SQL_LINT_EXPLAIN_PREFIX.length,
                sql: statement.statement,
              }),
            );
          }
        }

        return [null, { diagnostics, schemaVersion: details.schemaVersion }];
      } catch (error: unknown) {
        if (error instanceof AbortError) {
          return [error];
        }

        return [
          null,
          {
            diagnostics: createLintDiagnosticsFromPostgresError({
              error,
              sql: details.sql,
            }),
            schemaVersion: details.schemaVersion,
          },
        ];
      } finally {
        abortSignal.removeEventListener("abort", onAbort);
      }
    },
  };
}

async function setPostgresSearchPath(
  client: Pick<Sql, "unsafe">,
  searchPath: string,
): Promise<void> {
  await client.unsafe("select set_config('search_path', $1, true)", [
    searchPath,
  ] as never);
}

/**
 * postgres.js parses `date`, `timestamp` and `timestamptz` text with
 * `new Date(text)` and serializes parameters of those types with
 * `new Date(value).toISOString()`.
 *
 * Writing: text is sent to Postgres exactly as given. A JS `Date` round trip
 * rolls impossible dates over (`2026-02-30` becomes 2 March) and reads text
 * without an offset in this process's timezone, so a saved value would depend
 * on where Studio's server runs (PRS-1212). Postgres then applies its own
 * rules: it rejects impossible dates and reads a `timestamptz` without an
 * offset in the database session's zone. Real `Date` objects are still
 * serialized by postgres.js.
 *
 * Reading: Postgres values a JS `Date` cannot represent (`infinity`,
 * `-infinity`, BC dates) become an Invalid Date, so they are kept as their
 * exact Postgres text, while every representable value is parsed as before.
 *
 * postgres.js derives its array parsers and serializers from these element
 * handlers when it first connects, so this must run before the client
 * executes any query.
 */
function preserveTemporalText(postgresjs: Sql): void {
  const { parsers, serializers } = postgresjs.options;

  for (const oid of TEMPORAL_TYPE_OIDS) {
    wrapTemporalHandler(parsers, oid, (parse) => (text: string) => {
      const value = parse(text);

      return isInvalidDate(value) ? text : value;
    });

    wrapTemporalHandler(serializers, oid, (serialize) => (value: unknown) => {
      return typeof value === "string" ? value : serialize(value);
    });
  }
}

type TemporalHandler = ((value: never) => unknown) & {
  [TEXT_PRESERVING_TEMPORAL_HANDLER]?: true;
};

function wrapTemporalHandler<Handler extends (value: never) => unknown>(
  handlers: Record<number, Handler>,
  oid: number,
  wrap: (handler: Handler) => Handler,
): void {
  const handler = handlers[oid] as (Handler & TemporalHandler) | undefined;

  if (!handler || handler[TEXT_PRESERVING_TEMPORAL_HANDLER]) {
    return;
  }

  handlers[oid] = Object.assign(wrap(handler), {
    [TEXT_PRESERVING_TEMPORAL_HANDLER]: true as const,
  });
}

function isInvalidDate(value: unknown): boolean {
  return value instanceof Date && Number.isNaN(value.getTime());
}

function normalizeTemporalResult<T>(
  result: QueryResult<Query<T>>,
): QueryResult<Query<T>> {
  const columns = (
    result as QueryResult<Query<T>> & {
      columns?: Array<{ name?: string; type?: number }>;
    }
  ).columns;

  if (!Array.isArray(columns) || columns.length === 0) {
    return result;
  }

  const temporalColumns = columns.flatMap((column) => {
    const name = column?.name;
    const kind = getTemporalColumnKind(column?.type);

    if (!name || !kind) {
      return [];
    }

    return [{ kind, name }];
  });

  if (temporalColumns.length === 0) {
    return result;
  }

  for (const row of result as Array<Record<string, unknown>>) {
    for (const { kind, name } of temporalColumns) {
      row[name] = normalizeTemporalValue(row[name], kind);
    }
  }

  return result;
}

function getTemporalColumnKind(
  type: number | undefined,
): TemporalColumnKind | null {
  if (type === POSTGRES_DATE_OID || type === POSTGRES_DATE_ARRAY_OID) {
    return "date";
  }

  if (
    type === POSTGRES_TIMESTAMP_OID ||
    type === POSTGRES_TIMESTAMP_ARRAY_OID
  ) {
    return "timestamp";
  }

  return null;
}

function normalizeTemporalValue(
  value: unknown,
  kind: TemporalColumnKind,
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeTemporalValue(entry, kind));
  }

  if (!(value instanceof Date)) {
    return value;
  }

  return kind === "date"
    ? formatStoredDateValue(value)
    : formatStoredTimestampValue(value);
}

function formatStoredDateValue(value: Date): string {
  return [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, "0"),
    String(value.getDate()).padStart(2, "0"),
  ].join("-");
}

function formatStoredTimestampValue(value: Date): string {
  return new Date(
    Date.UTC(
      value.getFullYear(),
      value.getMonth(),
      value.getDate(),
      value.getHours(),
      value.getMinutes(),
      value.getSeconds(),
      value.getMilliseconds(),
    ),
  ).toISOString();
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
async function cancelQuery(postgresjs: Sql, pid: {}): Promise<void> {
  const query = getCancelQuery(pid);

  try {
    await postgresjs.unsafe(query.sql, query.parameters as never);
  } catch (error) {
    console.error("Failed to cancel query:", error);
  }
}

async function getConnectionPID(connection: ReservedSql): Promise<unknown> {
  const query = getPIDQuery();

  try {
    const [result] = await connection.unsafe<QueryResult<typeof query>>(
      query.sql,
      query.parameters as never,
    );

    return result?.pid;
  } catch (error) {
    console.error("Failed to get connection PID:", error);

    return undefined;
  }
}
