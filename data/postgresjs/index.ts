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
const POSTGRES_TIMESTAMPTZ_OID = 1184;
const TEMPORAL_TYPE_OIDS = [
  POSTGRES_DATE_OID,
  POSTGRES_TIMESTAMP_OID,
  POSTGRES_TIMESTAMPTZ_OID,
] as const;
const TEXT_PRESERVING_TEMPORAL_HANDLER = Symbol(
  "studio.textPreservingTemporalHandler",
);

type TemporalColumnKind = "date";

export function createPostgresJSExecutor(postgresjs: Sql): Executor {
  preserveTemporalTextOutsideDateRange(postgresjs);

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
          return [error as Error];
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

        return [error as Error];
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
        return [error as Error];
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
 * `new Date(value).toISOString()`. A JS `Date` only keeps millisecond
 * precision, so reading a Postgres value that carries microseconds silently
 * truncates them, and writing the truncated value back changes what is stored.
 *
 * Wrap the client's parsers and serializers:
 *
 * - `date` values still become `Date` instances, except for values a JS `Date`
 *   cannot represent (`infinity`, `-infinity`, BC dates), which travel as
 *   their exact Postgres text.
 * - `timestamp` and `timestamptz` values never become `Date` instances. Their
 *   Postgres text is rewritten into an equivalent UTC string that keeps every
 *   fractional digit (`2026-03-29 01:59:59.999999+01` becomes
 *   `2026-03-29T00:59:59.999999Z`). Text that does not match Postgres's ISO
 *   output (infinity, BC dates, exotic date styles) is passed through as is,
 *   and strings bound as parameters are never routed through `new Date`, so a
 *   displayed value round-trips byte-for-byte.
 *
 * postgres.js derives its array parsers and serializers from these element
 * handlers when it first connects, so this must run before the client
 * executes any query.
 */
function preserveTemporalTextOutsideDateRange(postgresjs: Sql): void {
  const { parsers, serializers } = postgresjs.options;

  for (const oid of TEMPORAL_TYPE_OIDS) {
    wrapTemporalHandler(parsers, oid, (parse) => (text: string) => {
      if (oid === POSTGRES_TIMESTAMP_OID) {
        return formatStoredTimestampText(text) ?? text;
      }

      if (oid === POSTGRES_TIMESTAMPTZ_OID) {
        return formatStoredTimestamptzText(text) ?? text;
      }

      const value = parse(text);

      return isInvalidDate(value) ? text : value;
    });

    // postgres.js asks the server for the parameter types of every query
    // before binding, so a string change for a `timestamp`/`timestamptz`
    // column is bound with that column's OID and would be serialized with
    // `new Date(value).toISOString()`, silently dropping everything beyond
    // milliseconds. Bound strings are sent as is instead: Postgres accepts
    // the canonical strings the parsers produce, so a displayed value
    // round-trips byte-for-byte.
    wrapTemporalHandler(serializers, oid, (serialize) => (value: unknown) => {
      if (oid !== POSTGRES_DATE_OID && typeof value === "string") {
        return value;
      }

      return typeof value === "string" && isInvalidDate(new Date(value))
        ? value
        : serialize(value);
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

  const temporalColumnNames = columns.flatMap((column) => {
    const name = column?.name;

    return name && getTemporalColumnKind(column?.type) ? [name] : [];
  });

  if (temporalColumnNames.length === 0) {
    return result;
  }

  for (const row of result as Array<Record<string, unknown>>) {
    for (const name of temporalColumnNames) {
      row[name] = normalizeTemporalValue(row[name]);
    }
  }

  return result;
}

function getTemporalColumnKind(
  type: number | undefined,
): TemporalColumnKind | null {
  return type === POSTGRES_DATE_OID || type === POSTGRES_DATE_ARRAY_OID
    ? "date"
    : null;
}

function normalizeTemporalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeTemporalValue);
  }

  return value instanceof Date ? formatStoredDateValue(value) : value;
}

function formatStoredDateValue(value: Date): string {
  return [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, "0"),
    String(value.getDate()).padStart(2, "0"),
  ].join("-");
}

const POSTGRES_TIMESTAMP_TEXT =
  /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d+)?$/;
const POSTGRES_TIMESTAMPTZ_TEXT =
  /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}(?::\d{2})?)$/;

/**
 * Rewrites a `timestamp` value's Postgres text (`2026-12-07 09:15:30.123456`)
 * into the UTC-shaped string Studio displays (`2026-12-07T09:15:30.123456Z`),
 * keeping every fractional digit. The wall-clock fields are not converted: the
 * trailing `Z` matches how these values were displayed before and Postgres
 * ignores a time zone in `timestamp` input, so the string round-trips
 * unchanged. Returns null for text outside this shape.
 */
function formatStoredTimestampText(text: string): string | null {
  const match = POSTGRES_TIMESTAMP_TEXT.exec(text);

  if (!match) {
    return null;
  }

  return `${match[1]}T${match[2]}${match[3] ?? ""}Z`;
}

/**
 * Rewrites a `timestamptz` value's Postgres text
 * (`2026-03-29 01:59:59.999999+01`) into the exact UTC instant it represents
 * (`2026-03-29T00:59:59.999999Z`), keeping every fractional digit. Returns
 * null for values a JS `Date` cannot represent, such as infinity or BC dates,
 * and for text outside Postgres's ISO output shape.
 */
function formatStoredTimestamptzText(text: string): string | null {
  const match = POSTGRES_TIMESTAMPTZ_TEXT.exec(text);

  if (!match) {
    return null;
  }

  const [, date = "", time = "", fraction = "", zone = "Z"] = match;
  const instant = new Date(0);

  instant.setUTCFullYear(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
  );
  instant.setUTCHours(
    Number(time.slice(0, 2)),
    Number(time.slice(3, 5)),
    Number(time.slice(6, 8)),
    0,
  );

  const utcMs = instant.getTime() - getZoneOffsetMinutes(zone) * 60_000;

  if (!Number.isSafeInteger(utcMs)) {
    return null;
  }

  const utc = new Date(utcMs);

  // toISOString() expands years beyond four digits to "+010000-…", which the
  // fixed-width slicing below would mangle. Pass such values through as text.
  if (utc.getUTCFullYear() < 0 || utc.getUTCFullYear() > 9999) {
    return null;
  }

  return `${utc.toISOString().slice(0, 19)}${fraction}Z`;
}

function getZoneOffsetMinutes(zone: string): number {
  if (zone === "Z") {
    return 0;
  }

  const sign = zone[0] === "-" ? -1 : 1;
  const [hours, minutes = "0"] = zone.slice(1).split(":");

  return sign * (Number(hours) * 60 + Number(minutes));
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
