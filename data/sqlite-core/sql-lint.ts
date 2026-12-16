import type {
  Adapter,
  AdapterError,
  AdapterSqlLintDetails,
  AdapterSqlLintDiagnostic,
  AdapterSqlLintResult,
} from "../adapter";
import type { Executor } from "../executor";
import {
  findSqlTokenRange,
  getEndOfSqlRange,
  validateSqlForLint,
} from "../postgres-core/sql-lint";
import { asQuery } from "../query";
import type { Either } from "../type-utils";

export function createLintDiagnosticsFromSQLiteError(args: {
  error: unknown;
  positionOffset?: number;
  sql: string;
}): AdapterSqlLintDiagnostic[] {
  const { error, sql } = args;
  const positionOffset = Math.max(0, args.positionOffset ?? 0);
  const fallbackRange = getFallbackRange(sql.length);

  if (!(error instanceof Error)) {
    return [
      {
        from: fallbackRange.from + positionOffset,
        message: "SQL lint failed.",
        severity: "error",
        source: "sqlite",
        to: fallbackRange.to + positionOffset,
      },
    ];
  }

  const code = getSQLiteErrorCode(error);
  const inferredRange =
    inferRangeFromMessage(sql, error.message) ?? fallbackRange;

  return [
    {
      code,
      from: inferredRange.from + positionOffset,
      message: toSQLiteLintMessage(error.message),
      severity: "error",
      source: "sqlite",
      to: inferredRange.to + positionOffset,
    },
  ];
}

export async function lintSQLiteWithExplainFallback(
  executor: Executor,
  details: AdapterSqlLintDetails,
  options: Parameters<NonNullable<Adapter["sqlLint"]>>[1],
): Promise<Either<AdapterError, AdapterSqlLintResult>> {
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

  const diagnostics: AdapterSqlLintResult["diagnostics"] = [];

  for (const statement of validation.statements) {
    try {
      const explainQuery = asQuery<Record<string, unknown>>(
        `EXPLAIN ${statement.statement}`,
      );
      const [error] = await executor.execute(explainQuery, options);

      if (!error) {
        continue;
      }

      diagnostics.push(
        ...createLintDiagnosticsFromSQLiteError({
          error,
          positionOffset: statement.from,
          sql: statement.statement,
        }),
      );
    } catch (error: unknown) {
      diagnostics.push(
        ...createLintDiagnosticsFromSQLiteError({
          error,
          positionOffset: statement.from,
          sql: statement.statement,
        }),
      );
    }
  }

  return [
    null,
    {
      diagnostics,
      schemaVersion: details.schemaVersion,
    },
  ];
}

function getSQLiteErrorCode(error: Error): string | undefined {
  const withCode = error as Error & { code?: unknown };
  return typeof withCode.code === "string" ? withCode.code : undefined;
}

function toSQLiteLintMessage(message: string): string {
  if (message.toLowerCase().includes("interrupted")) {
    return "Lint query timed out. Simplify the statement and try again.";
  }

  return message;
}

function getFallbackRange(sqlLength: number): { from: number; to: number } {
  if (sqlLength <= 0) {
    return { from: 0, to: 0 };
  }

  return { from: 0, to: 1 };
}

function inferRangeFromMessage(
  sql: string,
  message: string,
): { from: number; to: number } | null {
  // An unfinished statement, such as `select * from`. SQLite gives no
  // position, so mark where the statement stops. Match the whole message, so
  // a name that reads "incomplete input" in another error does not count.
  if (/^(?:[A-Z_]+:\s*)?incomplete input$/i.test(message.trim())) {
    return getEndOfSqlRange(sql);
  }

  const nearMatch = /near\s+["'`]([^"'`]+)["'`]/i.exec(message);
  if (nearMatch?.[1]) {
    return findTokenRange(sql, nearMatch[1]);
  }

  const missingTableMatch = /no such table:\s*([^\s]+)/i.exec(message);
  if (missingTableMatch?.[1]) {
    return findTokenRange(sql, missingTableMatch[1]);
  }

  const missingColumnMatch = /no such column:\s*([^\s]+)/i.exec(message);
  if (missingColumnMatch?.[1]) {
    return findTokenRange(sql, missingColumnMatch[1]);
  }

  return null;
}

function findTokenRange(
  sql: string,
  rawToken: string,
): { from: number; to: number } | null {
  const token = rawToken.trim().replace(/^['"`]|['"`]$/g, "");

  if (token.length === 0) {
    return null;
  }

  return (
    findSqlTokenRange(sql, token, { dialect: "sqlite" }) ??
    findSqlTokenRange(sql, token.split(".").at(-1) ?? "", {
      dialect: "sqlite",
      qualified: true,
    })
  );
}
