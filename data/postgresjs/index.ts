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
const POSTGRES_TIMESTAMPTZ_ARRAY_OID = 1185;
const TEMPORAL_TYPE_OIDS = [
  POSTGRES_DATE_OID,
  POSTGRES_TIMESTAMP_OID,
  POSTGRES_TIMESTAMPTZ_OID,
] as const;
const TEXT_PRESERVING_TEMPORAL_HANDLER = Symbol(
  "studio.textPreservingTemporalHandler",
);

type TemporalColumnKind = "date" | "timestamp" | "timestamptz";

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

            transactionResults.push(
              normalizeTemporalResult(result as never) as never,
            );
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
 * `new Date(value).toISOString()`. A JS `Date` only keeps milliseconds, so
 * sub-millisecond digits of `timestamp(n)` and `timestamptz(n)` values are
 * lost on read and on write, and Postgres values a JS `Date` cannot represent
 * (`infinity`, `-infinity`, BC dates) become an Invalid Date when read and
 * throw when written.
 *
 * Wrap the client's parsers and serializers so `timestamp`/`timestamptz`
 * values always travel as their exact Postgres text (normalized to a
 * canonical form by `normalizeTemporalResult`), date values keep the old
 * `Date` behavior except for the unrepresentable texts, and string parameters
 * reach Postgres byte-for-byte. postgres.js derives its array parsers and
 * serializers from these element handlers when it first connects, so this
 * must run before the client executes any query.
 */
function preserveTemporalTextOutsideDateRange(postgresjs: Sql): void {
  const { parsers, serializers } = postgresjs.options;

  wrapTemporalHandler(parsers, POSTGRES_DATE_OID, (parse) => (text: string) => {
    const value = parse(text);

    return isInvalidDate(value) ? text : value;
  });

  for (const oid of [POSTGRES_TIMESTAMP_OID, POSTGRES_TIMESTAMPTZ_OID]) {
    wrapTemporalHandler(parsers, oid, () => (text: string) => text);
  }

  for (const oid of TEMPORAL_TYPE_OIDS) {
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

  if (
    type === POSTGRES_TIMESTAMPTZ_OID ||
    type === POSTGRES_TIMESTAMPTZ_ARRAY_OID
  ) {
    return "timestamptz";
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

  if (typeof value === "string") {
    return kind === "date"
      ? value
      : canonicalizeTimestampText(value, kind === "timestamptz");
  }

  if (!(value instanceof Date)) {
    return value;
  }

  if (kind === "date") {
    return formatStoredDateValue(value);
  }

  return kind === "timestamp"
    ? formatStoredTimestampValue(value)
    : value.toISOString();
}

const POSTGRES_TIMESTAMP_TEXT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:(Z)|([+-])(\d{2})(?::(\d{2}))?)?$/;

/**
 * Rewrites Postgres `timestamp`/`timestamptz` text as a canonical
 * `YYYY-MM-DDTHH:mm:ss[.fraction]Z` string, keeping the fractional digits
 * exactly as Postgres emitted them so values finer than a JS `Date` can
 * represent survive the round trip. Text the pattern does not cover
 * (`infinity`, `-infinity`, BC dates) is returned unchanged.
 */
function canonicalizeTimestampText(
  value: string,
  hasTimezone: boolean,
): string {
  const match = POSTGRES_TIMESTAMP_TEXT_PATTERN.exec(value.trim());

  if (!match) {
    return value;
  }

  const [
    ,
    year,
    month,
    day,
    hour,
    minute,
    second,
    fraction,
    zulu,
    offsetSign,
    offsetHours,
    offsetMinutes = "0",
  ] = match;

  const utc = new Date(0);

  utc.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  utc.setUTCHours(Number(hour), Number(minute), Number(second), 0);

  if (hasTimezone && !zulu && offsetSign) {
    const offsetSeconds =
      (Number(offsetHours) * 60 + Number(offsetMinutes)) * 60;

    utc.setUTCSeconds(
      offsetSign === "+"
        ? utc.getUTCSeconds() - offsetSeconds
        : utc.getUTCSeconds() + offsetSeconds,
    );
  }

  return (
    `${padNumber(utc.getUTCFullYear(), 4)}-${padNumber(utc.getUTCMonth() + 1)}-${padNumber(utc.getUTCDate())}` +
    `T${padNumber(utc.getUTCHours())}:${padNumber(utc.getUTCMinutes())}:${padNumber(utc.getUTCSeconds())}` +
    (fraction ? `.${fraction}` : "") +
    "Z"
  );
}

function padNumber(value: number, length = 2): string {
  return String(value).padStart(length, "0");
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
